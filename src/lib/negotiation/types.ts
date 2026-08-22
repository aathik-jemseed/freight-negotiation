// Shared domain types for the negotiation engine. Kept pure (no db/mastra/zod
// imports) so both the Drizzle schema (for jsonb column typing) and the
// solver/agents/workflow can depend on it without creating an import cycle.

import type { NegotiationConfig } from "./config";

export const EXPERIMENTAL_CONDITIONS = [
  "incumbent_baseline",
  "bayesian_no_memory",
  "full_memory",
] as const;

export type ExperimentalCondition =
  (typeof EXPERIMENTAL_CONDITIONS)[number];
export type BayesianCondition = Exclude<
  ExperimentalCondition,
  "incumbent_baseline"
>;

// The small set of behavioural/commercial types the agent spreads belief across.
export type CarrierType = "flexible" | "marketAligned" | "capacityConstrained";

// Probability mass over carrier types — should sum to ~1.
export type TypeBelief = Record<CarrierType, number>;

// Named belief stages keep the Bayesian audit trail explicit even though each
// stage has the same three-type probability shape.
export type CarrierPrior = TypeBelief;
export type MarketPrior = TypeBelief;
export type PooledInitialBelief = TypeBelief;
export type ObservationLikelihoods = TypeBelief;
export type Posterior = TypeBelief;
export type AcceptanceProbabilitiesByCarrierType = TypeBelief;

export type PriorNegotiationTurn = {
  round: number;
  carrierQuote: number;
  systemAction: "accept" | "counteroffer" | "reject" | "escalate" | null;
  systemRate: number | null;
};

// Structured evidence from the single carrier reply that caused this round.
// Keeping it separate from cross-shipment memory prevents the current observation
// being counted once in the prior and again in the Bayesian update.
export type CurrentRoundEvidence = {
  intent: "quote" | "decline" | "question" | "other";
  currentQuote: number;
  previousQuote: number | null;
  concessionFromPreviousQuote: number | null;
  concessionPctFromPreviousQuote: number | null;
  notes: string | null;
  transitDays: number | null;
  responseLatencyMinutes: number | null;
  // Compact h(k): prior carrier quotes and the shipper actions actually approved
  // in this negotiation. The current reply remains in the fields above.
  priorTurns: PriorNegotiationTurn[];
};

export type TypeConditionedAcceptanceProbabilities = Record<
  string,
  AcceptanceProbabilitiesByCarrierType
>;

// Complete deterministic Bayesian calculation retained on each round. Optional
// on GameParams so rounds persisted before the Bayesian integration remain usable.
export type BayesianAudit = {
  evidence: CurrentRoundEvidence;
  carrierPrior: CarrierPrior;
  marketPrior: MarketPrior;
  memoryConfidenceWeight: number;
  pooledInitialBelief: PooledInitialBelief;
  previousPosterior: Posterior | null;
  observationLikelihoods: ObservationLikelihoods;
  currentPosterior: Posterior;
  typeConditionedAcceptanceProbabilities: TypeConditionedAcceptanceProbabilities;
  marginalizedAcceptanceProbabilities: Record<string, number>;
};

// The current market picture Z(t), including the evidence provenance retained in
// each negotiation round for audit and matched-case replay.
export type MarketEstimate = {
  low: number;
  mid: number;
  high: number;
  currency: string;
  evidenceType: "manual_portal" | "demo_heuristic";
  source: string;
  observedAt: string | null;
  basis: string;
};

// A competing quote from another carrier on the same shipment (real DB history).
export type CompetingQuote = {
  carrierName: string;
  rate: number;
  currency: string;
  reliability: number | null; // on-time pickup probability 0..1 when known
  transitDays?: number | null;
};

// Commercial limits for this shipment, auto-derived from the market estimate.
export type CommercialContext = {
  customerRevenue: number; // R(t)
  targetRate: number; // the rate we'd like to land
  maxRate: number; // maximum authorised carrier rate (hard ceiling)
  deadline: string; // ISO date — reuses shipment.pickupDate
};

export type StructuredCarrierHistory = {
  // Completion time supports the constructor's recency confidence judgement.
  // Optional because version-1 snapshots created before this field remain valid.
  observedAt?: string;
  lane: string;
  currency: string | null;
  openingRate: number | null;
  finalRate: number | null;
  acceptedRate: number | null;
  totalConcession: number | null;
  concessionPct: number | null;
  rounds: number;
  terminalOutcome: "agreed" | "rejected" | "expired";
  responseTimeSummary: ResponseTimeSummary;
  marketEvidenceUsed: boolean;
  deliveryDurationDays: number | null;
  // Requirement attached to this historical shipment. Delay must be measured
  // against this value, never against a later shipment's transit requirement.
  requiredMaxTransitDays?: number | null;
  deliveryOnTime: boolean | null;
  serviceCancelled: boolean | null;
  claimOrServiceFailure: boolean | null;
  unexpectedSurchargeAmount: number | null;
};

export type ResponseTimeSummary = {
  sampleCount: number;
  averageMinutes: number | null;
  minimumMinutes: number | null;
  maximumMinutes: number | null;
  nonResponseCount: number;
};

// One immutable input bundle per matched shipment case. It is captured before
// either Bayesian run starts, so running one condition cannot change the inputs
// later consumed by the other.
export type MatchedCaseSnapshot = {
  version: 1;
  capturedAt: string;
  shipment: {
    origin: string;
    destination: string;
    weightKg: number;
    pickupDate: string;
    requiredMaxTransitDays: number | null;
  };
  market: MarketEstimate;
  commercial: CommercialContext;
  negotiationConfig: NegotiationConfig;
  solverId: string;
  constructorId?: string;
  // Carrier-facing style is held fixed across the two Bayesian arms. Optional
  // because existing frozen snapshots predate this protocol field.
  communication?: {
    writingStyle: string;
    signOffName: string;
  };
  carriers: Array<{
    carrierId: string;
    semanticProfile: string;
    structuredHistory: StructuredCarrierHistory[];
    selectionRationale: { benefit: string; downside: string } | null;
  }>;
};

// Carrier-specific game parameters G(i,t) = C(M(i,t), X(t), Z(t)). The game agent
// estimates uncertain inputs; deterministic code builds the beliefs and marginals.
export type GameParams = {
  // Fixed evaluation instant used for deadline pressure and deterministic replay.
  // Optional only for rounds persisted before this audit field was introduced.
  evaluatedAt?: string;
  // Current posterior. Kept at the top level for the existing solver/UI contract.
  typeBelief: TypeBelief;
  reservationRate: { mean: number; sd: number };
  concessionTendency: number; // expected fractional concession per round, e.g. 0.051
  serviceRisk: number; // P(cancellation / service failure), 0..1
  // Memory-conditioned expected operational delay, distinct from a quoted
  // transit time that breaches the shipment's hard maximum.
  expectedDelayDays?: number;
  memoryConfidence: number; // weight w(i,t) on carrier memory vs market prior, 0..1
  // Estimated value of NOT closing this round — V(k+1) in the spec: the expected
  // payoff of carrying the game forward (countering again or switching to an
  // alternative carrier). Forward-looking and belief-dependent, so the agent
  // estimates it; the solver treats it as a fixed input to the EU comparison.
  continuationValue: number;
  // V(K+1): payoff from the best feasible fallback after the final round. Built
  // deterministically from real competing quotes; zero means no quantified fallback.
  disagreementValue: number;
  // Deterministically marginalized P(accept | q), keyed by candidate rate. The
  // solver consumes this record and never consumes the type-conditioned values.
  acceptanceProbabilities: Record<string, number>;
  bayesian?: BayesianAudit;
  // Qualitative policy hints; the solver still owns the final rate + guardrails.
  strategyHint?: string;
  disclosureHint?: string;
};

export type NegotiationAction = "accept" | "counteroffer" | "reject" | "escalate";

// The structured decision handed to the Carrier Communication Agent. Mirrors the
// spec's action object. The communication agent may reshape tone but must not
// touch the rate, limits, or disclosure policy.
export type NegotiationDecision = {
  action: NegotiationAction;
  proposedRate: number | null; // accepted/countered rate; null for reject/escalate
  maxRate: number; // authorised ceiling (never disclosed to the carrier)
  strategy: string;
  marketDisclosure: string;
  relationshipSignal: string;
  urgencyDisclosure: string;
  confidence: number; // 0..1
  reason: string;
};

// One row of the expected-utility comparison the solver builds (audit trail).
export type EuTableRow = {
  candidate: string; // e.g. "counter 1240", "accept 1420", "reject"
  rate: number | null;
  acceptProb: number;
  uS: number; // shipper payoff if the carrier accepts this rate
  eu: number; // expected utility
  revenue: number;
  carrierRate: number | null;
  serviceRiskPenalty: number;
  delayPenalty: number;
  roundPenalty: number;
  acceptedPayoff: number;
  continuationOrDisagreementValue: number;
  futureValueKind: "continuation" | "disagreement";
  finalExpectedUtility: number;
};
