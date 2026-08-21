// Solver acceptance test — reproduces the spec's worked example end to end using
// the pure solver (no LLM, no DB). Run with: node scripts/negotiation-smoke.ts
//
// Round 1: carrier opens £1,420 -> must counter at £1,240 (EU £326.75, beating
//          £1,200 £311.25, £1,280 £315.10, and reject £280).
// Round 2: carrier replies £1,300 -> must accept (EU £300 > counters and reject).

import {
  buildCandidateRates,
  calculateDisagreementValue,
  selectAction,
} from "../src/lib/negotiation/solver";
import {
  executionModeMatches,
  prepareBayesianCondition,
} from "../src/lib/negotiation/experiment";
import {
  completedOutcomeForHistory,
  estimateExpectedDelayDays,
  historyForNextGame,
  summarizeResponseTimes,
} from "../src/lib/negotiation/learning";
import {
  buildEvaluationReport,
  calculateOpeningConcession,
  calculateSavingMetrics,
} from "../src/lib/evaluation";
import {
  applyHumanRateEdit,
  buildManualRoundEvidence,
  lastApprovedSystemOffer,
  terminalOutcomeForApprovedDecision,
  terminalOutcomeForCarrierResponse,
} from "../src/lib/negotiation/manual-experiment";
import {
  isLiveDecisionActionable,
  lastSentCounteroffer,
} from "../src/lib/negotiation/lifecycle-rules";
import {
  bayesUpdate,
  constructBayesianAudit,
  deriveMarketPrior,
  linearPool,
  normalizeBelief,
} from "../src/lib/negotiation/bayesian";
import {
  estimateDemoMarketRate,
  manualMarketEstimateFromShipment,
  resolveMarketEstimate,
} from "../src/lib/negotiation/market-estimate";
import { deriveCommercialContext } from "../src/lib/negotiation/limits";
import { isSafeGeneratedEmailProse } from "../src/lib/email/generated-prose";
import type { GameParams } from "../src/lib/negotiation/types";
import { shipmentSchema } from "../src/lib/validations/shipment";

// A pickup date far enough out that deadline pressure does not scale round cost,
// matching the worked example's arithmetic (round cost = £5 * k).
const farPickup = new Date(Date.now() + 30 * 86_400_000)
  .toISOString()
  .slice(0, 10);

let failures = 0;
function check(label: string, got: unknown, want: unknown, tol = 0.5) {
  const ok =
    typeof got === "number" && typeof want === "number"
      ? Math.abs(got - want) <= tol
      : got === want;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: got ${JSON.stringify(got)}${ok ? "" : `, want ${JSON.stringify(want)}`}`);
  if (!ok) failures++;
}

function printEu(rows: { candidate: string; acceptProb: number; uS: number; eu: number }[]) {
  for (const r of rows) {
    console.log(
      `    ${r.candidate.padEnd(14)} P(accept)=${r.acceptProb.toFixed(2)}  U_S=${r.uS.toFixed(2)}  EU=${r.eu.toFixed(2)}`,
    );
  }
}

// ---- Round 1 --------------------------------------------------------------
console.log("Round 1 — carrier opens £1,420:");
const round1Params: GameParams = {
  typeBelief: { flexible: 0.6, marketAligned: 0.3, capacityConstrained: 0.1 },
  reservationRate: { mean: 1260, sd: 45 },
  concessionTendency: 0.051,
  serviceRisk: 0.04, // on-time 96% -> operational risk 0.04 * 1000 = £40
  memoryConfidence: 0.78,
  continuationValue: 280,
  disagreementValue: 0,
  acceptanceProbabilities: { "1200": 0.25, "1240": 0.55, "1280": 0.78 },
  strategyHint: "carrier concedes ~5% once shown market evidence",
};

const r1 = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200, 1240, 1280, 1400],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: true,
});
printEu(r1.euTable);
check("action", r1.decision.action, "counteroffer");
check("proposed rate", r1.decision.proposedRate, 1240);
check("EU £1,200", r1.euTable.find((r) => r.rate === 1200)?.eu, 311.25);
check("EU £1,240", r1.euTable.find((r) => r.rate === 1240)?.eu, 326.75);
check("EU £1,280", r1.euTable.find((r) => r.rate === 1280)?.eu, 315.1);
check("accept £1,420 excluded (above ceiling)", r1.euTable.some((r) => r.candidate.startsWith("accept")), false);
check("offer above ceiling never selected", r1.euTable.some((r) => (r.rate ?? 0) > 1350), false);
check(
  "counter candidates stay below a low carrier quote",
  buildCandidateRates(1190, 1200, 1350).every((rate) => rate < 1190),
  true,
);
check(
  "service-risk penalty is retained",
  r1.euTable.find((r) => r.rate === 1240)?.serviceRiskPenalty,
  40,
  0,
);

// ---- Round 2 --------------------------------------------------------------
console.log("\nRound 2 — carrier replies £1,300:");
const round2Params: GameParams = {
  typeBelief: { flexible: 0.3, marketAligned: 0.6, capacityConstrained: 0.1 },
  reservationRate: { mean: 1295, sd: 30 },
  concessionTendency: 0.02,
  serviceRisk: 0.04,
  memoryConfidence: 0.84,
  continuationValue: 270,
  disagreementValue: 0,
  acceptanceProbabilities: { "1240": 0.2, "1280": 0.4 },
};

const r2 = selectAction({
  carrierQuote: 1300,
  candidateRates: [1240, 1280],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 2,
  params: round2Params,
  pickupDate: farPickup,
  hasAlternative: true,
});
printEu(r2.euTable);
check("action", r2.decision.action, "accept");
check("accepted rate", r2.decision.proposedRate, 1300);
check("U_S accept £1,300", r2.euTable.find((r) => r.rate === 1300)?.uS, 300);

// ---- Chapter 3 payoff components ------------------------------------------
console.log("\nFinite-horizon payoff components:");
const terminal = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 5,
  params: {
    ...round1Params,
    continuationValue: 400,
    disagreementValue: 175,
  },
  pickupDate: farPickup,
  hasAlternative: true,
});
const terminalReject = terminal.euTable.find((row) => row.candidate === "reject");
check("terminal uses disagreement value", terminalReject?.eu, 175, 0);
check("terminal future value is labelled disagreement", terminalReject?.futureValueKind, "disagreement");
check(
  "terminal counteroffer is evaluated against disagreement",
  terminal.euTable.find((row) => row.rate === 1200)
    ?.continuationOrDisagreementValue,
  175,
  0,
);
check("terminal may select a final counteroffer", terminal.decision.action, "counteroffer");

const beyondTerminal = selectAction({
  carrierQuote: 1300,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 6,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: false,
});
check("no rate action exists beyond the horizon", beyondTerminal.euTable.length, 1, 0);

const delayed = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: {
    ...round1Params,
    expectedDelayDays: 3,
    acceptanceProbabilities: { "1200": 1 },
  },
  pickupDate: farPickup,
  hasAlternative: true,
  carrierTransitDays: 2,
  requiredMaxTransitDays: 5,
});
const delayedOffer = delayed.euTable.find((row) => row.rate === 1200);
check("memory-conditioned delay penalty", delayedOffer?.delayPenalty, 180, 0);
check("round penalty uses lambda_N * k", delayedOffer?.roundPenalty, 5, 0);
check("accepted payoff persists all penalties", delayedOffer?.acceptedPayoff, 225, 0);

const transitInfeasible = selectAction({
  carrierQuote: 1300,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: true,
  carrierTransitDays: 5,
  requiredMaxTransitDays: 2,
});
check("transit breach permits no rate action", transitInfeasible.euTable.length, 1, 0);
check("transit breach rejects the carrier", transitInfeasible.decision.action, "reject");

const transitUnconfirmed = selectAction({
  carrierQuote: 1300,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: false,
  carrierTransitDays: null,
  requiredMaxTransitDays: 2,
});
check("missing required transit permits no rate action", transitUnconfirmed.euTable.length, 1, 0);

const expiredPickup = selectAction({
  carrierQuote: 1300,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: round1Params,
  pickupDate: "2026-08-20",
  evaluatedAt: "2026-08-21T00:00:00.000Z",
  hasAlternative: false,
});
check("past pickup permits no rate action", expiredPickup.euTable.length, 1, 0);
check("past pickup escalates without fallback", expiredPickup.decision.action, "escalate");

const noDelayData = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: true,
  carrierTransitDays: 5,
  requiredMaxTransitDays: null,
});
check(
  "delay penalty is zero without historical delay evidence",
  noDelayData.euTable.find((row) => row.rate === 1200)?.delayPenalty,
  0,
  0,
);

const thirdRound = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 3,
  params: round1Params,
  pickupDate: farPickup,
  hasAlternative: true,
});
check(
  "round 3 penalty",
  thirdRound.euTable.find((row) => row.rate === 1200)?.roundPenalty,
  15,
  0,
);

const replayedNearDeadline = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: {
    ...round1Params,
    evaluatedAt: "2026-08-20T12:00:00.000Z",
  },
  pickupDate: "2026-08-21",
  hasAlternative: true,
});
check(
  "persisted evaluation time makes deadline penalty replayable",
  replayedNearDeadline.euTable.find((row) => row.rate === 1200)?.roundPenalty,
  20,
  0,
);

check(
  "disagreement uses best feasible same-currency fallback",
  calculateDisagreementValue({
    revenue: 1650,
    maxRate: 1350,
    currency: "GBP",
    competingQuotes: [
      { carrierName: "A", rate: 1320, currency: "GBP", reliability: null },
      { carrierName: "B", rate: 1400, currency: "GBP", reliability: 1 },
      { carrierName: "C", rate: 1000, currency: "USD", reliability: 1 },
    ],
  }),
  330,
  0,
);
check(
  "disagreement excludes transit-infeasible fallback",
  calculateDisagreementValue({
    revenue: 1650,
    maxRate: 1350,
    currency: "GBP",
    requiredMaxTransitDays: 2,
    competingQuotes: [
      {
        carrierName: "A",
        rate: 1200,
        currency: "GBP",
        reliability: 1,
        transitDays: 5,
      },
    ],
  }),
  0,
  0,
);

const fallbackFloorsContinuation = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1220,
  maxRate: 1350,
  round: 1,
  params: { ...round1Params, continuationValue: 10, disagreementValue: 200 },
  pickupDate: farPickup,
  hasAlternative: true,
});
check(
  "available fallback floors pre-terminal continuation",
  fallbackFloorsContinuation.euTable.find((row) => row.candidate === "reject")
    ?.eu,
  200,
  0,
);

const flooredLimits = deriveCommercialContext(
  {
    low: 950,
    mid: 1000,
    high: 1080,
    currency: "GBP",
    evidenceType: "manual_portal",
    source: "test",
    observedAt: "2026-08-20T00:00:00.000Z",
    basis: "ceiling smoke",
  },
  "2026-09-20",
);
check("hard ceiling rounds down", flooredLimits.maxRate, 1130, 0);
check(
  "hard ceiling preserves minimum margin",
  flooredLimits.maxRate <=
    flooredLimits.customerRevenue * (1 - 0.15),
  true,
);

// ---- Deterministic Bayesian construction ----------------------------------
console.log("\nBayesian marginalization feeds the solver:");
const normalizedPrior = normalizeBelief({
  flexible: 0.8,
  marketAligned: 0.4,
  capacityConstrained: 0.4,
});
check("prior normalization: flexible", normalizedPrior.flexible, 0.5, 1e-12);
check(
  "prior normalization: total",
  Object.values(normalizedPrior).reduce((sum, value) => sum + value, 0),
  1,
  1e-12,
);
const pooledBelief = linearPool(
  { flexible: 0.8, marketAligned: 0.1, capacityConstrained: 0.1 },
  { flexible: 0.2, marketAligned: 0.5, capacityConstrained: 0.3 },
  0.75,
);
check("linear pooling: flexible", pooledBelief.flexible, 0.65, 1e-12);
check("linear pooling: market", pooledBelief.marketAligned, 0.2, 1e-12);
check("linear pooling: capacity", pooledBelief.capacityConstrained, 0.15, 1e-12);
const updatedBelief = bayesUpdate(pooledBelief, {
  flexible: 0.9,
  marketAligned: 0.2,
  capacityConstrained: 0.1,
});
check(
  "Bayesian updating applies normalized likelihood weighting",
  updatedBelief.flexible,
  0.585 / 0.64,
  1e-12,
);
const marketPrior = deriveMarketPrior();
check("market-level prior is market-aligned", marketPrior.marketAligned, 0.6, 1e-12);

const { audit, marginalizedAcceptanceProbabilities } =
  constructBayesianAudit({
    evidence: {
      intent: "quote",
      currentQuote: 1300,
      previousQuote: 1400,
      concessionFromPreviousQuote: 100,
      concessionPctFromPreviousQuote: 1 / 14,
      notes: "rate valid today",
      transitDays: 2,
      responseLatencyMinutes: 45,
      priorTurns: [
        {
          round: 1,
          carrierQuote: 1400,
          systemAction: "counteroffer",
          systemRate: 1200,
        },
      ],
    },
    carrierPrior: {
      flexible: 0.6,
      marketAligned: 0.3,
      capacityConstrained: 0.1,
    },
    marketPrior,
    memoryConfidenceWeight: 0.75,
    // Later rounds must update the previous round's posterior, not re-pool.
    previousPosterior: {
      flexible: 0.8,
      marketAligned: 0.1,
      capacityConstrained: 0.1,
    },
    observationLikelihoods: {
      flexible: 1,
      marketAligned: 1,
      capacityConstrained: 1,
    },
    typeConditionedAcceptanceProbabilities: {
      "1200": {
        flexible: 0.9,
        marketAligned: 0.2,
        capacityConstrained: 0.1,
      },
    },
  });
const weightedAcceptance = 0.8 * 0.9 + 0.1 * 0.2 + 0.1 * 0.1;
const unweightedAgentAverage = (0.9 + 0.2 + 0.1) / 3;
check(
  "previous posterior is the current-round prior",
  audit.currentPosterior.flexible,
  0.8,
  1e-12,
);
check(
  "type-conditioned probabilities are posterior-weighted",
  marginalizedAcceptanceProbabilities["1200"],
  weightedAcceptance,
  1e-12,
);
check(
  "marginal differs from unweighted agent average",
  marginalizedAcceptanceProbabilities["1200"] === unweightedAgentAverage,
  false,
);

const bayesianParams: GameParams = {
  typeBelief: audit.currentPosterior,
  reservationRate: { mean: 1240, sd: 40 },
  concessionTendency: 0.05,
  serviceRisk: 0.04,
  memoryConfidence: audit.memoryConfidenceWeight,
  continuationValue: 250,
  disagreementValue: 0,
  acceptanceProbabilities: marginalizedAcceptanceProbabilities,
  bayesian: audit,
};
const bayesianDecision = selectAction({
  carrierQuote: 1420,
  candidateRates: [1200],
  revenue: 1650,
  targetRate: 1200,
  maxRate: 1350,
  round: 2,
  params: bayesianParams,
  pickupDate: farPickup,
  hasAlternative: true,
});
check(
  "solver consumes marginalized probability",
  bayesianDecision.euTable.find((row) => row.rate === 1200)?.acceptProb,
  weightedAcceptance,
  1e-12,
);
check(
  "solver does not consume unweighted agent probability",
  bayesianDecision.euTable.find((row) => row.rate === 1200)?.acceptProb ===
    unweightedAgentAverage,
  false,
);

// ---- Matched market evidence ----------------------------------------------
console.log("\nManual market evidence:");
const shipmentInput = {
  origin: "Shanghai, China",
  destination: "Rotterdam, Netherlands",
  weightKg: "24000",
  pickupDate: "2026-09-20",
  status: "requested",
  marketLowRate: "1180.50",
  marketMidpoint: "1225",
  marketHighRate: "1290.75",
  marketCurrency: "usd",
  marketSource: "Maersk",
  marketObservedAt: "2026-08-20T10:30",
  incumbentCompanyFinalRate: "1310",
  incumbentOutcomeNotes: "Company baseline for this matched case",
};
check("complete portal snapshot accepted", shipmentSchema.safeParse(shipmentInput).success, true);
check(
  "inverted range rejected",
  shipmentSchema.safeParse({ ...shipmentInput, marketLowRate: "1300" }).success,
  false,
);
check(
  "non-positive rate rejected",
  shipmentSchema.safeParse({ ...shipmentInput, marketLowRate: "0" }).success,
  false,
);
check(
  "partial snapshot rejected",
  shipmentSchema.safeParse({ ...shipmentInput, marketHighRate: "" }).success,
  false,
);

const observedAt = new Date("2026-08-20T10:30:00.000Z");
const shipmentLane = {
  origin: shipmentInput.origin,
  destination: shipmentInput.destination,
  weightKg: 24000,
};
const manual = manualMarketEstimateFromShipment({
  marketLowRate: "1180.50",
  marketMidpoint: "1225",
  marketHighRate: "1290.75",
  marketCurrency: "USD",
  marketSource: "Maersk",
  marketObservedAt: observedAt,
});
check("manual low rate preserved", manual?.low, 1180.5, 0);
check("manual midpoint preserved", manual?.mid, 1225, 0);
check("manual high rate preserved", manual?.high, 1290.75, 0);
check("manual evidence provenance", manual?.evidenceType, "manual_portal");
check("manual source preserved", manual?.source, "Maersk");
check("manual timestamp preserved", manual?.observedAt, observedAt.toISOString());

if (manual) {
  const resolved = resolveMarketEstimate(shipmentLane, manual);
  check("stored snapshot reused unchanged", resolved, manual);
}

const fallbackA = estimateDemoMarketRate(shipmentLane);
const fallbackB = estimateDemoMarketRate(shipmentLane);
check("fallback provenance", fallbackA.evidenceType, "demo_heuristic");
check("fallback is not portal evidence", fallbackA.observedAt, null);
check("fallback is deterministic", fallbackA.mid, fallbackB.mid, 0);

// ---- Chapter 3 condition isolation ----------------------------------------
console.log("\nExperimental condition isolation:");
const frozenMemory = {
  semanticProfile: "## Negotiation Style\nConcedes consistently.",
  structuredHistory: [
    {
      observedAt: "2026-07-20T10:00:00.000Z",
      lane: "Birmingham → Manchester",
      currency: "GBP",
      openingRate: 1420,
      finalRate: 1300,
      acceptedRate: 1300,
      totalConcession: 120,
      concessionPct: 120 / 1420,
      rounds: 2,
      terminalOutcome: "agreed" as const,
      responseTimeSummary: {
        sampleCount: 2,
        averageMinutes: 45,
        minimumMinutes: 30,
        maximumMinutes: 60,
        nonResponseCount: 0,
      },
      marketEvidenceUsed: true,
      deliveryDurationDays: 2,
      deliveryOnTime: true,
      serviceCancelled: false,
      claimOrServiceFailure: false,
      unexpectedSurchargeAmount: null,
    },
  ],
};
const noMemoryPolicy = prepareBayesianCondition(
  "bayesian_no_memory",
  frozenMemory,
);
const fullMemoryPolicy = prepareBayesianCondition("full_memory", frozenMemory);
check(
  "Bayesian arms use the same solver",
  noMemoryPolicy.solverId,
  fullMemoryPolicy.solverId,
  0,
);
check(
  "Bayesian arms use the same complete configuration",
  JSON.stringify(noMemoryPolicy.negotiationConfig),
  JSON.stringify(fullMemoryPolicy.negotiationConfig),
  0,
);
check("first Bayesian run may choose manual mode", executionModeMatches(null, "manual"), true, 0);
check(
  "matched Bayesian arms cannot mix manual and live modes",
  executionModeMatches("manual", "live"),
  false,
  0,
);
check(
  "Bayesian arms generate identical candidates from identical evidence",
  JSON.stringify(
    buildCandidateRates(1420, 1230, 1350, noMemoryPolicy.negotiationConfig),
  ),
  JSON.stringify(
    buildCandidateRates(1420, 1230, 1350, fullMemoryPolicy.negotiationConfig),
  ),
  0,
);
check("no-memory semantic profile is absent", noMemoryPolicy.profile, "", 0);
check("no-memory structured history is absent", noMemoryPolicy.history.length, 0, 0);
check(
  "no-memory confidence is forced to zero",
  noMemoryPolicy.memoryConfidenceOverride,
  0,
  0,
);
check(
  "no-memory persistent write-back is disabled",
  noMemoryPolicy.mayWritePersistentMemory,
  false,
  0,
);
check(
  "full-memory semantic profile is frozen",
  fullMemoryPolicy.profile,
  frozenMemory.semanticProfile,
  0,
);
check(
  "full-memory structured history is frozen",
  fullMemoryPolicy.history === frozenMemory.structuredHistory,
  true,
  0,
);
check(
  "full-memory persistent write-back remains enabled",
  fullMemoryPolicy.mayWritePersistentMemory,
  true,
  0,
);
check(
  "reflection eligibility excludes no-memory outcomes",
  completedOutcomeForHistory(
    "bayesian_no_memory",
    frozenMemory.structuredHistory[0],
  ),
  null,
  0,
);
check(
  "reflection eligibility includes completed full-memory outcomes",
  completedOutcomeForHistory(
    "full_memory",
    frozenMemory.structuredHistory[0],
  ) != null,
  true,
  0,
);
check(
  "frozen history retains completion time for confidence",
  fullMemoryPolicy.history[0]?.observedAt,
  "2026-07-20T10:00:00.000Z",
  0,
);
check(
  "service history deterministically estimates expected delay",
  estimateExpectedDelayDays(fullMemoryPolicy.history, 1),
  1,
  0,
);
check(
  "no-memory history has no historical delay estimate",
  estimateExpectedDelayDays(noMemoryPolicy.history, 1),
  0,
  0,
);

check(
  "generated prose without commercial numbers is accepted",
  isSafeGeneratedEmailProse("Thanks for the quote.", "Please confirm."),
  true,
);
check(
  "generated prose containing another rate is rejected",
  isSafeGeneratedEmailProse("We could accept £1,250.", "Please confirm."),
  false,
);

const terminalHistory = {
  ...frozenMemory.structuredHistory[0],
  finalRate: 1360,
  acceptedRate: null,
  totalConcession: 60,
  concessionPct: 60 / 1420,
  rounds: 3,
  terminalOutcome: "rejected" as const,
  deliveryDurationDays: null,
  deliveryOnTime: null,
};
const historyAfterNoMemory = historyForNextGame(
  [],
  "bayesian_no_memory",
  terminalHistory,
);
const nextGameAfterNoMemory = prepareBayesianCondition("full_memory", {
  semanticProfile: "",
  structuredHistory: historyAfterNoMemory,
});
check(
  "completed no-memory result cannot enter the next game's history",
  nextGameAfterNoMemory.history.length,
  0,
  0,
);
const historyAfterFullMemory = historyForNextGame(
  historyAfterNoMemory,
  "full_memory",
  terminalHistory,
);
const nextGameAfterFullMemory = prepareBayesianCondition("full_memory", {
  semanticProfile: "",
  structuredHistory: historyAfterFullMemory,
});
check(
  "completed full-memory result enters the next game's history",
  nextGameAfterFullMemory.history.length,
  1,
  0,
);
check(
  "unsuccessful full-memory result remains structured evidence",
  nextGameAfterFullMemory.history[0]?.terminalOutcome,
  "rejected",
  0,
);
const responseSummary = summarizeResponseTimes([30, null, 90], 1);
check("response summary counts samples", responseSummary.sampleCount, 2, 0);
check("response summary averages deterministically", responseSummary.averageMinutes, 60, 0);
check("response summary retains non-response", responseSummary.nonResponseCount, 1, 0);

// ---- Manual experimental runner -------------------------------------------
console.log("\nManual experimental runner state rules:");
const manualEvidence = buildManualRoundEvidence({
  currentQuote: 1300,
  previousQuote: 1420,
  notes: "valid for 24 hours",
  transitDays: 3,
  responseLatencyMinutes: 95,
  priorTurns: [
    {
      round: 1,
      carrierQuote: 1420,
      systemAction: "counteroffer",
      systemRate: 1240,
    },
  ],
});
check("manual quote concession", manualEvidence.concessionFromPreviousQuote, 120, 0);
check(
  "manual quote concession percentage",
  manualEvidence.concessionPctFromPreviousQuote,
  120 / 1420,
  1e-12,
);
check("manual response latency retained", manualEvidence.responseLatencyMinutes, 95, 0);
check("manual evidence retains prior approved offer", manualEvidence.priorTurns[0]?.systemRate, 1240, 0);
check("carrier decline closes rejected", terminalOutcomeForCarrierResponse("decline"), "rejected");
check("carrier no-response closes expired", terminalOutcomeForCarrierResponse("no_response"), "expired");
check("counteroffer remains in progress", terminalOutcomeForApprovedDecision("counteroffer"), null);
check("terminal solver rejection closes rejected", terminalOutcomeForApprovedDecision("reject"), "rejected");
check("terminal escalation closes expired", terminalOutcomeForApprovedDecision("escalate"), "expired");
check(
  "carrier accept uses latest approved system counteroffer",
  lastApprovedSystemOffer([
    {
      decisionStatus: "approved",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1240 },
    },
    {
      decisionStatus: "rejected",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1260 },
    },
    {
      decisionStatus: "approved",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1280 },
    },
  ]),
  1280,
  0,
);
const humanEdit = applyHumanRateEdit(
  { ...r2.decision, action: "accept", proposedRate: 1300 },
  1280,
  1300,
);
check("human edit preserves original recommendation", r2.decision.proposedRate, 1300, 0);
check("human edit is marked as an override", humanEdit.wasOverridden, true, 0);
check("edited accept becomes a counteroffer", humanEdit.executedDecision.action, "counteroffer", 0);
check("edited rate is retained separately", humanEdit.editedRate, 1280, 0);
check(
  "editing a counteroffer to the carrier quote becomes acceptance",
  applyHumanRateEdit(
    { ...r1.decision, action: "counteroffer", proposedRate: 1240 },
    1420,
    1420,
  ).executedDecision.action,
  "accept",
  0,
);
check(
  "carrier acceptance uses the executed counteroffer",
  lastApprovedSystemOffer([
    {
      decisionStatus: "approved",
      decision: { ...r2.decision, action: "accept", proposedRate: 1300 },
      executedDecision: humanEdit.executedDecision,
    },
  ]),
  1280,
  0,
);
check(
  "pending system offers cannot be accepted",
  lastApprovedSystemOffer([
    {
      decisionStatus: "pending",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1280 },
    },
  ]),
  null,
);

// ---- Live email lifecycle --------------------------------------------------
console.log("\nLive email lifecycle rules:");
check(
  "carrier acceptance uses the latest sent counteroffer",
  lastSentCounteroffer([
    {
      status: "sent",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1240 },
    },
    {
      status: "pending",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1260 },
    },
    {
      status: "sent",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1280 },
    },
  ]),
  1280,
  0,
);
check(
  "unsent counteroffer cannot be accepted",
  lastSentCounteroffer([
    {
      status: "pending",
      decision: { ...r1.decision, action: "counteroffer", proposedRate: 1280 },
    },
  ]),
  null,
);
check(
  "active pending live decision is actionable",
  isLiveDecisionActionable({
    roundStatus: "pending",
    shipmentStatus: "negotiating",
    runStatus: "in_progress",
    outreachOutcome: null,
  }),
  true,
);
check(
  "pending decision is stale after shipment booking",
  isLiveDecisionActionable({
    roundStatus: "pending",
    shipmentStatus: "booked",
    runStatus: "in_progress",
    outreachOutcome: null,
  }),
  false,
);
check(
  "pending decision is stale after its carrier closes",
  isLiveDecisionActionable({
    roundStatus: "pending",
    shipmentStatus: "negotiating",
    runStatus: "in_progress",
    outreachOutcome: "expired",
  }),
  false,
);

// ---- Evaluation report calculations ---------------------------------------
console.log("\nEvaluation report calculations:");
const savings = calculateSavingMetrics(1400, 1260, "agreed");
check("absolute saving is incumbent minus final", savings.absoluteSaving, 140, 0);
check(
  "relative saving divides by incumbent",
  savings.relativeSaving,
  140 / 1400,
  1e-12,
);
const concession = calculateOpeningConcession(1500, 1260, "agreed");
check(
  "opening concession remains separate from incumbent saving",
  concession.absoluteConcession,
  240,
  0,
);
const failedSavings = calculateSavingMetrics(1400, 0, "rejected");
check(
  "failed case has no absolute saving",
  failedSavings.absoluteSaving,
  null,
  0,
);
check(
  "failed case has no relative saving",
  failedSavings.relativeSaving,
  null,
  0,
);
const failedConcession = calculateOpeningConcession(1500, 0, "expired");
check(
  "failed case has no opening concession",
  failedConcession.absoluteConcession,
  null,
  0,
);
const failedReport = buildEvaluationReport([
  {
    id: "case-1",
    origin: "A",
    destination: "B",
    currency: "GBP",
    matched: true,
    runs: [
      {
        condition: "incumbent_baseline",
        status: "completed",
        outcome: "agreed",
        openingRate: null,
        finalRate: 1400,
        rounds: null,
        startedAt: null,
        completedAt: null,
        deliveryDurationDays: null,
      },
      {
        condition: "bayesian_no_memory",
        status: "completed",
        outcome: "rejected",
        openingRate: 1500,
        finalRate: 0,
        rounds: 3,
        startedAt: new Date("2026-08-21T10:00:00Z"),
        completedAt: new Date("2026-08-21T10:30:00Z"),
        deliveryDurationDays: 2,
      },
      {
        condition: "full_memory",
        status: "completed",
        outcome: "agreed",
        openingRate: 1450,
        finalRate: 1250,
        rounds: 2,
        startedAt: new Date("2026-08-21T11:00:00Z"),
        completedAt: new Date("2026-08-21T11:20:00Z"),
        deliveryDurationDays: 3,
      },
    ],
  },
]);
const failedRun = failedReport.cases[0]?.runs.find(
  (run) => run.condition === "bayesian_no_memory",
);
check("failed result does not expose a zero final rate", failedRun?.finalRate, null, 0);
check(
  "failed result retains terminal rounds",
  failedRun?.rounds,
  3,
  0,
);
check(
  "failed result retains elapsed time",
  failedRun?.elapsedMinutes,
  30,
  0,
);
check(
  "failed result has no delivery duration",
  failedRun?.deliveryDurationDays,
  null,
  0,
);
const failedAggregate = failedReport.aggregates.find(
  (aggregate) => aggregate.condition === "bayesian_no_memory",
);
check("failed aggregate keeps the case in its denominator", failedAggregate?.caseCount, 1, 0);
check("failed aggregate agreement rate is zero", failedAggregate?.agreementRate, 0, 0);
check("failed aggregate excludes a zero final rate", failedAggregate?.meanFinalRate, null, 0);
check("failed aggregate retains mean rounds", failedAggregate?.meanRounds, 3, 0);

console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
