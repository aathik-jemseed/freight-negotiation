// Shared domain types for the negotiation engine. Kept pure (no db/mastra/zod
// imports) so both the Drizzle schema (for jsonb column typing) and the
// solver/agents/workflow can depend on it without creating an import cycle.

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
};

// Commercial limits for this shipment, auto-derived from the market estimate.
export type CommercialContext = {
  customerRevenue: number; // R(t)
  targetRate: number; // the rate we'd like to land
  maxRate: number; // maximum authorised carrier rate (hard ceiling)
  deadline: string; // ISO date — reuses shipment.pickupDate
};

// Carrier-specific game parameters G(i,t) = C(M(i,t), X(t), Z(t)) produced by the
// game agent (the LLM's job). Numbers only — the solver does the arithmetic.
export type GameParams = {
  typeBelief: TypeBelief;
  reservationRate: { mean: number; sd: number };
  concessionTendency: number; // expected fractional concession per round, e.g. 0.051
  serviceRisk: number; // P(cancellation / service failure), 0..1
  memoryConfidence: number; // weight w(i,t) on carrier memory vs market prior, 0..1
  // Estimated value of NOT closing this round — V(k+1) in the spec: the expected
  // payoff of carrying the game forward (countering again or switching to an
  // alternative carrier). Forward-looking and belief-dependent, so the agent
  // estimates it; the solver treats it as a fixed input to the EU comparison.
  continuationValue: number;
  // P(accept | q) the agent estimates for each candidate rate (keyed by rate string).
  acceptanceProbabilities: Record<string, number>;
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
};
