import { NEGOTIATION_CONFIG, type NegotiationConfig } from "./config";
import type {
  CompetingQuote,
  EuTableRow,
  GameParams,
  NegotiationAction,
  NegotiationDecision,
} from "./types";

// ---------------------------------------------------------------------------
// Deterministic bargaining solver. This is the "coded math" half of the hybrid:
// given the carrier-specific game parameters G(i,t) estimated by the LLM game
// agent, it computes the shipper payoff U_S and expected utility EU for every
// candidate move, applies the hard commercial guardrails, and selects the
// argmax. No LLM arithmetic — every number here is reproducible and auditable.
// ---------------------------------------------------------------------------

// Shipper payoff if the carrier accepts rate q this round (spec §3.2):
//   U_S(q,i) = R - q - lambda_C*P(C) - lambda_D*E[D] - lambda_N*k
export function payoffUS(args: {
  revenue: number;
  rate: number;
  operationalRisk: number; // lambda_C*P(C) + lambda_D*E[D], already combined
  roundCost: number; // effective lambda_N (may be scaled for deadline pressure)
  round: number; // k
}): number {
  return (
    args.revenue - args.rate - args.operationalRisk - args.roundCost * args.round
  );
}

// Expected utility of proposing rate q (spec §3.2):
//   EU(q) = P(accept|q)*U_S(q) + [1 - P(accept|q)]*V(k+1)
export function expectedUtility(args: {
  acceptProb: number;
  uS: number;
  continuationValue: number;
}): number {
  return (
    args.acceptProb * args.uS + (1 - args.acceptProb) * args.continuationValue
  );
}

// Combined operational-risk cost for the payoff, from memory-conditioned service
// risk and expected operational delay.
export function operationalRiskCost(
  serviceRisk: number,
  expectedDelayDays: number,
  config: NegotiationConfig = NEGOTIATION_CONFIG,
): number {
  return serviceRisk * config.lambdaCancel + expectedDelayDays * config.lambdaDelay;
}

// The terminal fallback uses only real, comparable and commercially feasible
// competing quotes. Missing reliability data adds no unobserved risk estimate.
export function calculateDisagreementValue(args: {
  revenue: number;
  maxRate: number;
  currency: string;
  competingQuotes: CompetingQuote[];
  requiredMaxTransitDays?: number | null;
  config?: NegotiationConfig;
}): number {
  const config = args.config ?? NEGOTIATION_CONFIG;
  const currency = args.currency.toUpperCase();
  let best = 0;

  for (const quote of args.competingQuotes) {
    if (
      quote.currency.toUpperCase() !== currency ||
      quote.rate > args.maxRate ||
      quote.rate <= 0 ||
      (args.requiredMaxTransitDays != null &&
        (quote.transitDays == null ||
          quote.transitDays > args.requiredMaxTransitDays))
    ) {
      continue;
    }
    const serviceRisk =
      quote.reliability == null ? 0 : clamp(1 - quote.reliability, 0, 1);
    best = Math.max(
      best,
      args.revenue -
        quote.rate -
        operationalRiskCost(serviceRisk, 0, config),
    );
  }

  return Math.max(0, best);
}

// Candidate counteroffer rates: `candidateCount` points spread between the target
// rate and the lower of (carrier quote, ceiling), rounded. The game agent estimates
// type-conditioned acceptance at these exact rates; deterministic construction
// marginalizes those estimates before this solver receives them. `accept` (the
// carrier's current quote) and `reject` are handled separately.
export function buildCandidateRates(
  carrierQuote: number,
  targetRate: number,
  maxRate: number,
  config: NegotiationConfig = NEGOTIATION_CONFIG,
): number[] {
  const top = floorToIncrement(
    Math.min(maxRate, carrierQuote - config.rateRounding),
    config,
  );
  if (top <= 0) return [];
  if (top <= targetRate) {
    return [top];
  }
  const n = Math.max(1, config.candidateCount);
  const rates: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1);
    const rate = Math.min(
      top,
      round(targetRate + t * (top - targetRate), config),
    );
    if (!rates.includes(rate)) rates.push(rate);
  }
  return rates;
}

export type SelectActionInput = {
  carrierQuote: number;
  candidateRates: number[];
  revenue: number;
  targetRate: number; // bounds the continuation value (best achievable margin)
  maxRate: number;
  round: number; // k (1 for the first quote)
  params: GameParams;
  pickupDate: string; // ISO — deadline pressure
  hasAlternative: boolean; // real competing quotes exist
  carrierTransitDays?: number | null;
  requiredMaxTransitDays?: number | null;
  evaluatedAt?: string | Date;
  config?: NegotiationConfig;
};

// Selects the best move and returns the structured decision plus the full EU table.
export function selectAction(input: SelectActionInput): {
  decision: NegotiationDecision;
  euTable: EuTableRow[];
} {
  const config = input.config ?? NEGOTIATION_CONFIG;
  const { params, revenue, maxRate, round: k, carrierQuote } = input;
  const roundsExhausted = k >= config.maxRounds;
  const hardConstraintReason =
    k > config.maxRounds
      ? "the authorised bargaining horizon has been exhausted"
      : hardConstraintViolation(input);
  // Continuation value can never be worth more than the best achievable margin
  // (revenue - target rate); clamp as a safety net against a mis-estimated V.
  // At the terminal horizon, Chapter 3 defines V(K+1) as disagreement value.
  const futureValueKind = roundsExhausted || hardConstraintReason
    ? "disagreement"
    : "continuation";
  const V = roundsExhausted || hardConstraintReason
    ? params.disagreementValue
    : Math.max(
        params.disagreementValue,
        clamp(
          params.continuationValue,
          0,
          Math.max(0, revenue - input.targetRate),
        ),
      );

  const expectedDelayDays = Math.max(0, params.expectedDelayDays ?? 0);
  const operationalRisk = operationalRiskCost(
    params.serviceRisk,
    expectedDelayDays,
    config,
  );
  const serviceRiskPenalty = params.serviceRisk * config.lambdaCancel;
  const delayPenalty = expectedDelayDays * config.lambdaDelay;
  const roundCost = effectiveRoundCost(
    input.pickupDate,
    config,
    input.evaluatedAt ?? params.evaluatedAt,
  );
  const roundPenalty = roundCost * k;

  const rows: EuTableRow[] = [];

  // A counteroffer remains a valid action at k=K. Its rejection branch uses the
  // terminal disagreement value V(K+1), and no further bargaining decision follows.
  if (!hardConstraintReason) {
    for (const rate of input.candidateRates) {
      if (rate > maxRate) continue; // hard ceiling: never propose above maxRate
      const acceptProb = acceptanceProbability(rate, params);
      const uS = payoffUS({ revenue, rate, operationalRisk, roundCost, round: k });
      const eu = expectedUtility({ acceptProb, uS, continuationValue: V });
      rows.push({
        candidate: `counter ${rate}`,
        rate,
        acceptProb,
        uS,
        eu,
        revenue,
        carrierRate: rate,
        serviceRiskPenalty,
        delayPenalty,
        roundPenalty,
        acceptedPayoff: uS,
        continuationOrDisagreementValue: V,
        futureValueKind,
        finalExpectedUtility: eu,
      });
    }
  }

  // Accept the carrier's current quote — feasible only within the ceiling.
  if (!hardConstraintReason && carrierQuote <= maxRate) {
    const uS = payoffUS({
      revenue,
      rate: carrierQuote,
      operationalRisk,
      roundCost,
      round: k,
    });
    rows.push({
      candidate: `accept ${carrierQuote}`,
      rate: carrierQuote,
      acceptProb: 1,
      uS,
      eu: uS,
      revenue,
      carrierRate: carrierQuote,
      serviceRiskPenalty,
      delayPenalty,
      roundPenalty,
      acceptedPayoff: uS,
      continuationOrDisagreementValue: V,
      futureValueKind,
      finalExpectedUtility: uS,
    });
  }

  // Walk away — worth the continuation value V (switch to alternative / escalate).
  rows.push({
    candidate: "reject",
    rate: null,
    acceptProb: 0,
    uS: 0,
    eu: V,
    revenue,
    carrierRate: null,
    serviceRiskPenalty: 0,
    delayPenalty: 0,
    roundPenalty: 0,
    acceptedPayoff: 0,
    continuationOrDisagreementValue: V,
    futureValueKind,
    finalExpectedUtility: V,
  });

  // Argmax over expected utility.
  const best = rows.reduce((a, b) => (b.eu > a.eu ? b : a));
  const decision = toDecision(best, input, {
    operationalRisk,
    roundCost,
    roundsExhausted,
    hardConstraintReason,
    continuationValue: V,
    rows,
    config,
  });

  return { decision, euTable: rows };
}

// P(accept|q): the deterministic marginal over carrier types for this rate. The
// reservation-rate fallback only supports legacy persisted games that predate the
// Bayesian audit.
function acceptanceProbability(rate: number, params: GameParams): number {
  const provided = params.acceptanceProbabilities?.[String(rate)];
  if (typeof provided === "number" && provided >= 0 && provided <= 1) {
    return provided;
  }
  const { mean, sd } = params.reservationRate;
  if (!sd || sd <= 0) return rate >= mean ? 0.9 : 0.1;
  return clamp(normalCdf((rate - mean) / sd), 0.01, 0.99);
}

function toDecision(
  best: EuTableRow,
  input: SelectActionInput,
  ctx: {
    operationalRisk: number;
    roundCost: number;
    roundsExhausted: boolean;
    hardConstraintReason: string | null;
    continuationValue: number;
    rows: EuTableRow[];
    config: NegotiationConfig;
  },
): NegotiationDecision {
  const { params, maxRate } = input;
  const beliefConcentration = Math.max(...Object.values(params.typeBelief));
  const confidence = clamp(
    round2(0.7 * params.memoryConfidence + 0.3 * beliefConcentration),
    0,
    0.97,
  );

  let action: NegotiationAction;
  let proposedRate: number | null;

  if (best.candidate.startsWith("counter") && best.rate != null) {
    action = "counteroffer";
    proposedRate = Math.min(best.rate, maxRate); // belt-and-braces ceiling clamp
  } else if (best.candidate.startsWith("accept") && best.rate != null) {
    action = "accept";
    proposedRate = best.rate;
  } else {
    // Walk away: escalate to a human when there is no alternative to fall back on.
    action = input.hasAlternative ? "reject" : "escalate";
    proposedRate = null;
  }

  return {
    action,
    proposedRate,
    maxRate,
    strategy:
      params.strategyHint ??
      (action === "counteroffer" ? "evidence_based_counteroffer" : action),
    // Safety: we always have a market estimate, and never name a competitor.
    marketDisclosure:
      action === "counteroffer"
        ? "mention_market_range_without_naming_carriers"
        : "none",
    relationshipSignal: "mention_future_lane_opportunities",
    urgencyDisclosure: isNearDeadline(
      input.pickupDate,
      ctx.config,
      input.evaluatedAt ?? input.params.evaluatedAt,
    )
      ? "signal_moderate_urgency"
      : "do_not_reveal_full_urgency",
    confidence,
    reason: buildReason(action, best, ctx.rows, input, ctx.hardConstraintReason),
  };
}

function buildReason(
  action: NegotiationAction,
  best: EuTableRow,
  rows: EuTableRow[],
  input: SelectActionInput,
  hardConstraintReason: string | null,
): string {
  const money = (n: number) => `£${Math.round(n).toLocaleString()}`;
  const runnerUp = rows
    .filter((r) => r !== best)
    .reduce<EuTableRow | null>((a, b) => (!a || b.eu > a.eu ? b : a), null);
  const cmp = runnerUp
    ? ` (EU ${money(best.eu)} vs next-best ${runnerUp.candidate} ${money(runnerUp.eu)})`
    : "";
  const hint = input.params.strategyHint ? ` ${input.params.strategyHint}.` : "";

  if (hardConstraintReason) {
    return `${action === "reject" ? "Reject" : "Escalate"}: ${hardConstraintReason}; no rate action is feasible.`;
  }

  switch (action) {
    case "counteroffer":
      return `Counter at ${money(best.rate ?? 0)}: highest expected utility${cmp}; the quote sits above the market-adjusted target.${hint}`;
    case "accept":
      return `Accept ${money(best.rate ?? 0)}: within the authorised ceiling and beats countering or switching on expected utility${cmp}.`;
    case "reject":
      return `Reject and switch: an alternative carrier is worth more than any feasible move here${cmp}.`;
    default:
      return `Escalate: no feasible move stays within the authorised ceiling and no alternative carrier is available${cmp}.`;
  }
}

function hardConstraintViolation(input: SelectActionInput): string | null {
  if (isPastDeadline(input.pickupDate, input.evaluatedAt ?? input.params.evaluatedAt)) {
    return "the shipment pickup deadline has passed";
  }
  if (
    input.requiredMaxTransitDays != null &&
    (input.carrierTransitDays == null ||
      !Number.isFinite(input.carrierTransitDays))
  ) {
    return "the required transit time has not been confirmed";
  }
  if (
    input.requiredMaxTransitDays != null &&
    input.carrierTransitDays != null &&
    Number.isFinite(input.requiredMaxTransitDays) &&
    input.carrierTransitDays > input.requiredMaxTransitDays
  ) {
    return `the quoted ${input.carrierTransitDays}-day transit exceeds the authorised ${input.requiredMaxTransitDays}-day maximum`;
  }
  return null;
}

function isPastDeadline(
  pickupDate: string,
  evaluatedAt?: string | Date,
): boolean {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(pickupDate);
  const deadline = new Date(
    dateOnly ? `${pickupDate}T23:59:59.999Z` : pickupDate,
  ).getTime();
  const evaluatedTime =
    evaluatedAt == null ? Date.now() : new Date(evaluatedAt).getTime();
  return (
    !Number.isNaN(deadline) &&
    !Number.isNaN(evaluatedTime) &&
    evaluatedTime > deadline
  );
}

function effectiveRoundCost(
  pickupDate: string,
  config: NegotiationConfig,
  evaluatedAt?: string | Date,
): number {
  return isNearDeadline(pickupDate, config, evaluatedAt)
    ? config.roundCost * config.deadlineUrgencyMultiplier
    : config.roundCost;
}

function isNearDeadline(
  pickupDate: string,
  config: NegotiationConfig,
  evaluatedAt?: string | Date,
): boolean {
  const deadline = new Date(pickupDate).getTime();
  if (Number.isNaN(deadline)) return false;
  const evaluatedTime =
    evaluatedAt == null ? Date.now() : new Date(evaluatedAt).getTime();
  if (Number.isNaN(evaluatedTime)) return false;
  const days = (deadline - evaluatedTime) / (1000 * 60 * 60 * 24);
  return days <= config.deadlineUrgencyDays;
}

function round(n: number, config: NegotiationConfig): number {
  return Math.round(n / config.rateRounding) * config.rateRounding;
}

function floorToIncrement(n: number, config: NegotiationConfig): number {
  return Math.floor(n / config.rateRounding) * config.rateRounding;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// Standard normal CDF via the Abramowitz-Stegun erf approximation.
function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

function erf(x: number): number {
  const sign = Math.sign(x);
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}
