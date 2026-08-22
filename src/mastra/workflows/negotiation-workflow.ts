import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

import { isSafeGeneratedEmailProse } from "../../lib/email/generated-prose";
import {
  constructBayesianAudit,
  deriveMarketPrior,
} from "../../lib/negotiation/bayesian";
import { deriveCommercialContext } from "../../lib/negotiation/limits";
import { estimateExpectedDelayDays } from "../../lib/negotiation/learning";
import { resolveMarketEstimate } from "../../lib/negotiation/market-estimate";
import {
  buildCandidateRates,
  calculateDisagreementValue,
  selectAction,
} from "../../lib/negotiation/solver";
import type {
  GameParams,
  MarketEstimate,
  TypeConditionedAcceptanceProbabilities,
} from "../../lib/negotiation/types";

// ---------------------------------------------------------------------------
// Negotiation workflow — the decision engine (diagram boxes 2-4: Game
// Construction -> Negotiation Decision -> Carrier Response draft). It is pure on
// its inputs: the caller (the inbound-reply webhook) gathers the carrier's memory,
// structured history and competing quotes from the DB, runs this workflow, then
// persists the returned decision + draft prose. Keeping DB/side-effects out of the
// workflow means it also runs standalone in Studio for demos and replay.
// ---------------------------------------------------------------------------

const marketSchema = z.object({
  low: z.number(),
  mid: z.number(),
  high: z.number(),
  currency: z.string(),
  evidenceType: z.enum(["manual_portal", "demo_heuristic"]),
  source: z.string(),
  observedAt: z.string().nullable(),
  basis: z.string(),
});

const commercialSchema = z.object({
  customerRevenue: z.number(),
  targetRate: z.number(),
  maxRate: z.number(),
  deadline: z.string(),
});

const negotiationConfigSchema = z.object({
  shipperMarginPct: z.number(),
  ceilingBufferPct: z.number(),
  minMarginPct: z.number(),
  rateRounding: z.number().positive(),
  lambdaCancel: z.number().nonnegative(),
  lambdaDelay: z.number().nonnegative(),
  roundCost: z.number().nonnegative(),
  maxRounds: z.number().int().positive(),
  candidateCount: z.number().int().positive(),
  deadlineUrgencyDays: z.number().nonnegative(),
  deadlineUrgencyMultiplier: z.number().positive(),
});

const probabilitySchema = z.number().min(0).max(1);

const beliefSchema = z.object({
  flexible: probabilitySchema,
  marketAligned: probabilitySchema,
  capacityConstrained: probabilitySchema,
});

const currentRoundEvidenceSchema = z.object({
  intent: z.enum(["quote", "decline", "question", "other"]),
  currentQuote: z.number().positive(),
  previousQuote: z.number().positive().nullable(),
  concessionFromPreviousQuote: z.number().nullable(),
  concessionPctFromPreviousQuote: z.number().nullable(),
  notes: z.string().nullable(),
  transitDays: z.number().int().positive().nullable(),
  responseLatencyMinutes: z.number().nonnegative().nullable(),
  priorTurns: z
    .array(
      z.object({
        round: z.number().int().positive(),
        carrierQuote: z.number().positive(),
        systemAction: z
          .enum(["accept", "counteroffer", "reject", "escalate"])
          .nullable(),
        systemRate: z.number().positive().nullable(),
      }),
    )
    .default([]),
});

const typeConditionedAcceptanceSchema = z.record(
  z.string(),
  beliefSchema,
);

const bayesianAuditSchema = z.object({
  evidence: currentRoundEvidenceSchema,
  carrierPrior: beliefSchema,
  marketPrior: beliefSchema,
  memoryConfidenceWeight: probabilitySchema,
  pooledInitialBelief: beliefSchema,
  previousPosterior: beliefSchema.nullable(),
  observationLikelihoods: beliefSchema,
  currentPosterior: beliefSchema,
  typeConditionedAcceptanceProbabilities: typeConditionedAcceptanceSchema,
  marginalizedAcceptanceProbabilities: z.record(
    z.string(),
    probabilitySchema,
  ),
});

// Context/stored shape of the game parameters (acceptance probs keyed by rate).
const gameParamsSchema = z.object({
  evaluatedAt: z.string().optional(),
  typeBelief: beliefSchema,
  reservationRate: z.object({ mean: z.number(), sd: z.number().positive() }),
  concessionTendency: probabilitySchema,
  serviceRisk: probabilitySchema,
  expectedDelayDays: z.number().nonnegative().optional(),
  memoryConfidence: probabilitySchema,
  continuationValue: z.number(),
  disagreementValue: z.number(),
  acceptanceProbabilities: z.record(z.string(), probabilitySchema),
  bayesian: bayesianAuditSchema.optional(),
  strategyHint: z.string().optional(),
  disclosureHint: z.string().optional(),
});

// The game agent's structured-output shape. Uses an ARRAY (not a record) for
// acceptance probabilities and nullable (not optional) hints, because OpenAI's
// strict response_format rejects `propertyNames`/optional properties. Converted to
// gameParamsSchema after the call.
const gameAgentSchema = z.object({
  carrierPrior: beliefSchema,
  reservationRate: z.object({ mean: z.number(), sd: z.number().positive() }),
  concessionTendency: probabilitySchema,
  serviceRisk: probabilitySchema,
  memoryConfidence: probabilitySchema,
  continuationValue: z.number(),
  observationLikelihoods: beliefSchema,
  typeConditionedAcceptanceProbabilities: z.array(
    z.object({
      rate: z.number().positive(),
      acceptance: beliefSchema,
    }),
  ),
  strategyHint: z.string().nullable(),
  disclosureHint: z.string().nullable(),
});

const decisionSchema = z.object({
  action: z.enum(["accept", "counteroffer", "reject", "escalate"]),
  proposedRate: z.number().nullable(),
  maxRate: z.number(),
  strategy: z.string(),
  marketDisclosure: z.string(),
  relationshipSignal: z.string(),
  urgencyDisclosure: z.string(),
  confidence: probabilitySchema,
  reason: z.string(),
});

const euRowSchema = z.object({
  candidate: z.string(),
  rate: z.number().nullable(),
  acceptProb: probabilitySchema,
  uS: z.number(),
  eu: z.number(),
  revenue: z.number(),
  carrierRate: z.number().nullable(),
  serviceRiskPenalty: z.number(),
  delayPenalty: z.number(),
  roundPenalty: z.number(),
  acceptedPayoff: z.number(),
  continuationOrDisagreementValue: z.number(),
  futureValueKind: z.enum(["continuation", "disagreement"]),
  finalExpectedUtility: z.number(),
});

const historyItemSchema = z.object({
  observedAt: z.string().optional(),
  lane: z.string(),
  currency: z.string().nullable().optional(),
  openingRate: z.number().nullable(),
  finalRate: z.number().nullable().optional(),
  acceptedRate: z.number().nullable(),
  totalConcession: z.number().nullable().optional(),
  concessionPct: z.number().nullable(),
  rounds: z.number(),
  terminalOutcome: z.enum(["agreed", "rejected", "expired"]).optional(),
  responseTimeSummary: z
    .object({
      sampleCount: z.number(),
      averageMinutes: z.number().nullable(),
      minimumMinutes: z.number().nullable(),
      maximumMinutes: z.number().nullable(),
      nonResponseCount: z.number(),
    })
    .optional(),
  marketEvidenceUsed: z.boolean(),
  deliveryDurationDays: z.number().nullable().optional(),
  requiredMaxTransitDays: z.number().int().positive().nullable().optional(),
  deliveryOnTime: z.boolean().nullable().optional(),
  serviceCancelled: z.boolean().nullable().optional(),
  claimOrServiceFailure: z.boolean().nullable().optional(),
  unexpectedSurchargeAmount: z.number().nullable().optional(),
});

const competingQuoteSchema = z.object({
  carrierName: z.string(),
  rate: z.number(),
  currency: z.string(),
  reliability: z.number().nullable(),
  transitDays: z.number().int().positive().nullable().optional(),
});

// One schema threaded through every step: the seed is provided by the caller;
// computed fields are filled in as the workflow progresses.
const contextSchema = z.object({
  // --- seed (from the caller) ---
  carrier: z.object({
    id: z.string(),
    name: z.string(),
    contactName: z.string().nullable(),
  }),
  shipment: z.object({
    origin: z.string(),
    destination: z.string(),
    weightKg: z.number(),
    pickupDate: z.string(),
    requiredMaxTransitDays: z.number().int().positive().nullable(),
  }),
  condition: z.enum(["bayesian_no_memory", "full_memory"]),
  evidenceReferenceAt: z.string(),
  communicationProfile: z.string(),
  profile: z.string(),
  history: z.array(historyItemSchema),
  competingQuotes: z.array(competingQuoteSchema),
  carrierQuote: z.number(),
  currentRoundEvidence: currentRoundEvidenceSchema,
  previousBayesianAudit: bayesianAuditSchema.optional(),
  round: z.number(),
  writingStyle: z.string(),
  signOffName: z.string(),
  hasAlternative: z.boolean(),
  memoryConfidenceOverride: probabilitySchema.nullable(),
  negotiationConfig: negotiationConfigSchema,
  marketSnapshot: marketSchema.optional(),
  commercialSnapshot: commercialSchema.optional(),
  // --- computed ---
  marketEstimate: marketSchema.optional(),
  commercial: commercialSchema.optional(),
  candidateRates: z.array(z.number()).optional(),
  gameParams: gameParamsSchema.optional(),
  decision: decisionSchema.optional(),
  euTable: z.array(euRowSchema).optional(),
  draftOpening: z.string().optional(),
  draftClosing: z.string().optional(),
});

type Context = z.infer<typeof contextSchema>;

// Box 2 — Game Construction with market information. Builds the market picture,
// auto-derives the commercial limits and candidate rates, then asks the game agent
// to estimate the carrier-specific parameters G(i,t).
const constructGame = createStep({
  id: "construct-game",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
  execute: async ({ inputData, mastra }) => {
    const input = inputData as Context;
    const ctx: Context =
      input.condition === "bayesian_no_memory"
        ? {
            ...input,
            profile: "",
            history: [],
            memoryConfidenceOverride: 0,
          }
        : input;
    const marketEstimate = resolveMarketEstimate(
      ctx.shipment,
      ctx.marketSnapshot,
    );
    const commercial =
      ctx.commercialSnapshot ??
      deriveCommercialContext(
        marketEstimate,
        ctx.shipment.pickupDate,
        ctx.negotiationConfig,
      );
    const candidateRates = buildCandidateRates(
      ctx.carrierQuote,
      commercial.targetRate,
      commercial.maxRate,
      ctx.negotiationConfig,
    );

    const raw = await mastra
      .getAgent("negotiationGameAgent")
      .generate(buildGamePrompt(ctx, marketEstimate, commercial, candidateRates), {
        structuredOutput: { schema: gameAgentSchema },
      })
      .then((r) => r.object);

    const typeConditionedAcceptanceProbabilities: TypeConditionedAcceptanceProbabilities =
      {};
    if (
      raw.typeConditionedAcceptanceProbabilities.length !== candidateRates.length
    ) {
      throw new Error(
        "game agent must return exactly one type-conditioned estimate per candidate rate",
      );
    }
    for (const rate of candidateRates) {
      const estimates = raw.typeConditionedAcceptanceProbabilities.filter(
        (item) => item.rate === rate,
      );
      if (estimates.length !== 1) {
        throw new Error(
          `game agent must return exactly one type-conditioned acceptance estimate for rate ${rate}`,
        );
      }
      typeConditionedAcceptanceProbabilities[String(rate)] =
        estimates[0].acceptance;
    }
    assertMonotoneAcceptance(typeConditionedAcceptanceProbabilities);

    // Priors describe the game at the start of this outreach. Freeze them after
    // round 1 so earlier same-shipment replies cannot leak into cross-shipment
    // memory and alter the nominal initial belief on later rounds.
    const previousAudit = ctx.previousBayesianAudit;
    const marketPrior =
      previousAudit?.marketPrior ??
      deriveMarketPrior();
    const carrierPrior =
      ctx.condition === "bayesian_no_memory"
        ? marketPrior
        : (previousAudit?.carrierPrior ?? raw.carrierPrior);
    const memoryConfidenceWeight =
      ctx.memoryConfidenceOverride ??
      previousAudit?.memoryConfidenceWeight ??
      raw.memoryConfidence;
    const { audit, marginalizedAcceptanceProbabilities } =
      constructBayesianAudit({
        evidence: ctx.currentRoundEvidence,
        carrierPrior,
        marketPrior,
        memoryConfidenceWeight,
        previousPosterior: previousAudit?.currentPosterior,
        observationLikelihoods: raw.observationLikelihoods,
        typeConditionedAcceptanceProbabilities,
      });

    const gameParams: GameParams = {
      // Use the frozen evidence instant so historical matched cases replay with
      // the same deadline pressure instead of inheriting the current wall clock.
      evaluatedAt: ctx.evidenceReferenceAt,
      typeBelief: audit.currentPosterior,
      reservationRate: raw.reservationRate,
      concessionTendency: raw.concessionTendency,
      serviceRisk: raw.serviceRisk,
      expectedDelayDays: estimateExpectedDelayDays(
        ctx.history,
      ),
      memoryConfidence: audit.memoryConfidenceWeight,
      continuationValue: raw.continuationValue,
      disagreementValue: calculateDisagreementValue({
        revenue: commercial.customerRevenue,
        maxRate: commercial.maxRate,
        currency: marketEstimate.currency,
        competingQuotes: ctx.competingQuotes,
        requiredMaxTransitDays: ctx.shipment.requiredMaxTransitDays,
        config: ctx.negotiationConfig,
      }),
      acceptanceProbabilities: marginalizedAcceptanceProbabilities,
      bayesian: audit,
      strategyHint: raw.strategyHint ?? undefined,
      disclosureHint: raw.disclosureHint ?? undefined,
    };

    return { ...ctx, marketEstimate, commercial, candidateRates, gameParams };
  },
});

// Box 3 — Negotiation Decision. Deterministic solver over the estimated parameters.
const decide = createStep({
  id: "decide",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
  execute: async ({ inputData }) => {
    const ctx = inputData as Context;
    if (!ctx.gameParams || !ctx.commercial || !ctx.candidateRates) {
      throw new Error("decide step reached without a constructed game");
    }
    const { decision, euTable } = selectAction({
      carrierQuote: ctx.carrierQuote,
      candidateRates: ctx.candidateRates,
      revenue: ctx.commercial.customerRevenue,
      targetRate: ctx.commercial.targetRate,
      maxRate: ctx.commercial.maxRate,
      round: ctx.round,
      params: ctx.gameParams,
      pickupDate: ctx.shipment.pickupDate,
      hasAlternative: ctx.gameParams.disagreementValue > 0,
      carrierTransitDays: ctx.currentRoundEvidence.transitDays,
      requiredMaxTransitDays: ctx.shipment.requiredMaxTransitDays,
      evaluatedAt: ctx.gameParams.evaluatedAt,
      config: ctx.negotiationConfig,
    });
    return { ...ctx, decision, euTable };
  },
});

// Box 4 — Carrier Response. Drafts the accept/counter prose (opening + closing)
// via the communication agent. The exact rate line + greeting + sign-off are
// rendered deterministically by the caller, so the agent never touches the number.
// No draft is produced for reject/escalate (a human handles those).
const draftResponse = createStep({
  id: "draft-response",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
  execute: async ({ inputData, mastra }) => {
    const ctx = inputData as Context;
    const decision = ctx.decision;
    if (!decision || (decision.action !== "accept" && decision.action !== "counteroffer")) {
      return ctx;
    }
    try {
      const prose = await mastra
        .getAgent("carrierCommunicationAgent")
        .generate(buildDraftPrompt(ctx, decision), {
          structuredOutput: {
            schema: z.object({ opening: z.string(), closing: z.string() }),
          },
        })
        .then((r) => r.object);
      const opening = prose.opening?.trim() ?? "";
      const closing = prose.closing?.trim() ?? "";
      if (!isSafeGeneratedEmailProse(opening, closing)) return ctx;
      return {
        ...ctx,
        draftOpening: opening,
        draftClosing: closing,
      };
    } catch {
      // Fall back to the renderer's default prose if drafting fails.
      return ctx;
    }
  },
});

export const negotiationWorkflow = createWorkflow({
  id: "negotiationWorkflow",
  inputSchema: contextSchema,
  outputSchema: contextSchema,
})
  .then(constructGame)
  .then(decide)
  .then(draftResponse)
  .commit();

// --- prompt builders --------------------------------------------------------

function buildGamePrompt(
  ctx: Context,
  market: MarketEstimate,
  commercial: { customerRevenue: number; targetRate: number; maxRate: number },
  candidateRates: number[],
): string {
  const historyText = ctx.history.length
    ? ctx.history
        .map(
          (h) => {
            const result = h.terminalOutcome ?? "agreed";
            const response = h.responseTimeSummary;
            return `- ${h.lane}${h.observedAt ? ` (completed ${h.observedAt})` : ""}: ${result}, rates in ${h.currency ?? "unknown currency"}, opened ${fmt(h.openingRate)}, final ${fmt(
              h.finalRate ?? h.acceptedRate,
            )}${h.totalConcession == null ? "" : ` (total concession ${h.totalConcession}${h.concessionPct == null ? "" : `, ${(h.concessionPct * 100).toFixed(1)}%`})`}, ${h.rounds} round(s)${response == null ? "" : `, responses ${response.sampleCount}${response.averageMinutes == null ? "" : ` averaging ${response.averageMinutes.toFixed(1)} min`}${response.minimumMinutes == null || response.maximumMinutes == null ? "" : ` (range ${response.minimumMinutes.toFixed(1)}-${response.maximumMinutes.toFixed(1)} min)`}`}${response?.nonResponseCount ? `, ${response.nonResponseCount} non-response(s)` : ""}${h.marketEvidenceUsed ? ", market evidence used" : ""}${h.deliveryDurationDays == null ? "" : `, delivered in ${h.deliveryDurationDays} day(s)`}${h.requiredMaxTransitDays == null ? "" : ` against a ${h.requiredMaxTransitDays}-day maximum`}${h.deliveryOnTime == null ? "" : h.deliveryOnTime ? ", on-time" : ", late"}${h.serviceCancelled ? ", service cancelled" : ""}${h.claimOrServiceFailure ? ", claim/service failure" : ""}${h.unexpectedSurchargeAmount == null ? "" : `, unexpected surcharge ${h.unexpectedSurchargeAmount}`}`;
          },
        )
        .join("\n")
    : "(no prior completed negotiations on record)";

  const competingText = ctx.competingQuotes.length
    ? ctx.competingQuotes
        .map(
          (q) =>
            `- ${q.carrierName}: ${q.currency} ${q.rate}${q.reliability != null ? ` (reliability ${(q.reliability * 100).toFixed(0)}%)` : ""}`,
        )
        .join("\n")
    : "(no competing quotes on this shipment)";

  return `CARRIER: ${ctx.carrier.name}
Round: ${ctx.round}
Evidence reference time: ${ctx.evidenceReferenceAt}

CARRIER PROFILE (working memory):
${ctx.profile?.trim() || "(no profile yet)"}

STRUCTURED NEGOTIATION HISTORY (prior shipments with this carrier):
${historyText}

SHIPMENT:
- Lane: ${ctx.shipment.origin} → ${ctx.shipment.destination}
- Weight: ${ctx.shipment.weightKg} kg
- Pickup: ${ctx.shipment.pickupDate}
- Required maximum transit: ${ctx.shipment.requiredMaxTransitDays == null ? "not specified" : `${ctx.shipment.requiredMaxTransitDays} day(s)`}

MARKET PICTURE Z(t):
- Market range: ${market.currency} ${market.low}–${market.high} (mid ${market.mid})
- Evidence: ${market.basis}
- Competing quotes (real, from other carriers on this shipment):
${competingText}

COMMERCIAL LIMITS (for context — do not disclose to the carrier):
- Customer revenue R: ${commercial.customerRevenue}
- Target rate: ${commercial.targetRate}
- Maximum authorised rate: ${commercial.maxRate}

THE CARRIER'S CURRENT QUOTE: ${ctx.carrierQuote}

CURRENT ROUND EVIDENCE (observation only; do not include it in carrierPrior):
- Intent: ${ctx.currentRoundEvidence.intent}
- Current quote: ${ctx.currentRoundEvidence.currentQuote}
- Previous quote: ${fmt(ctx.currentRoundEvidence.previousQuote)}
- Concession from previous quote: ${fmt(ctx.currentRoundEvidence.concessionFromPreviousQuote)}${ctx.currentRoundEvidence.concessionPctFromPreviousQuote == null ? "" : ` (${(ctx.currentRoundEvidence.concessionPctFromPreviousQuote * 100).toFixed(2)}%)`}
- Notes: ${ctx.currentRoundEvidence.notes ?? "n/a"}
- Transit time: ${ctx.currentRoundEvidence.transitDays == null ? "n/a" : `${ctx.currentRoundEvidence.transitDays} day(s)`}
- Response latency: ${ctx.currentRoundEvidence.responseLatencyMinutes == null ? "n/a" : `${ctx.currentRoundEvidence.responseLatencyMinutes.toFixed(1)} minutes`}

PRIOR TURNS IN THIS NEGOTIATION h(k):
${
    ctx.currentRoundEvidence.priorTurns.length
      ? ctx.currentRoundEvidence.priorTurns
          .map(
            (turn) =>
              `- Round ${turn.round}: carrier quote ${turn.carrierQuote}; approved shipper action ${turn.systemAction ?? "none"}${turn.systemRate == null ? "" : ` at ${turn.systemRate}`}`,
          )
          .join("\n")
      : "(first round)"
  }

CANDIDATE COUNTEROFFER RATES (estimate P(accept | rate, type) for EACH exact rate and EACH carrier type): ${candidateRates.join(", ")}

Estimate the game parameters G(i,t) for this carrier this round.`;
}

function buildDraftPrompt(
  ctx: Context,
  decision: z.infer<typeof decisionSchema>,
): string {
  return `EMAIL TYPE: NEGOTIATION REPLY

WRITING STYLE:
${ctx.writingStyle}

Carrier: ${ctx.carrier.name}${ctx.carrier.contactName ? ` (contact: ${ctx.carrier.contactName})` : ""}
Carrier profile:
${ctx.communicationProfile?.trim() || "(no profile yet)"}

Lane (high level only): ${ctx.shipment.origin} → ${ctx.shipment.destination}

DECISION: ${decision.action}
DISCLOSURE POLICY:
- Market: ${decision.marketDisclosure}
- Relationship: ${decision.relationshipSignal}
- Urgency: ${decision.urgencyDisclosure}

Write the opening and closing prose for the reply. The exact rate is added automatically on its own line — do NOT mention any number.`;
}

function fmt(n: number | null): string {
  return n == null ? "n/a" : String(n);
}

function assertMonotoneAcceptance(
  estimates: TypeConditionedAcceptanceProbabilities,
): void {
  const ordered = Object.entries(estimates).sort(
    ([rateA], [rateB]) => Number(rateA) - Number(rateB),
  );
  for (let index = 1; index < ordered.length; index++) {
    const previous = ordered[index - 1][1];
    const current = ordered[index][1];
    for (const type of [
      "flexible",
      "marketAligned",
      "capacityConstrained",
    ] as const) {
      if (current[type] < previous[type]) {
        throw new Error(
          `game agent returned decreasing ${type} acceptance probabilities`,
        );
      }
    }
  }
}
