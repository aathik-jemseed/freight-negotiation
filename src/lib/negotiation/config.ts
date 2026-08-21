// Tunable economic parameters for the negotiation engine. Kept as plain constants
// (pure, no imports) so the solver, market helper, and game agent share one source
// of truth. Defaults are tuned so the auto-derived commercial limits and the
// solver reproduce the spec's worked example (Birmingham -> Manchester); adjusting
// them is the knob for dissertation sensitivity analysis.

export type NegotiationConfig = {
  shipperMarginPct: number;
  ceilingBufferPct: number;
  minMarginPct: number;
  rateRounding: number;
  lambdaCancel: number;
  lambdaDelay: number;
  roundCost: number;
  maxRounds: number;
  candidateCount: number;
  deadlineUrgencyDays: number;
  deadlineUrgencyMultiplier: number;
};

export const NEGOTIATION_CONFIG = {
  // --- Commercial-limit derivation (auto-derive from the market estimate) -------
  // Customer revenue R(t) = marketMid * (1 + shipperMarginPct).
  // marketMid 1230 * 1.34 ~= 1648 (~= the example's 1650).
  shipperMarginPct: 0.34,
  // maxRate = min( marketHigh * (1 + ceilingBufferPct), R * (1 - minMarginPct) ).
  // marketHigh 1280 * 1.055 ~= 1350 (the example's authorised ceiling).
  ceilingBufferPct: 0.055,
  // Floor on shipper margin: the ceiling may never rise above R * (1 - minMarginPct).
  minMarginPct: 0.15,
  // targetRate = round to nearest `rateRounding` of marketMid.
  rateRounding: 10,

  // --- Payoff U_S(q,i) = R - q - lambdaCancel*P(C) - lambdaDelay*E[D] - roundCost*k
  // Operational-risk cost = serviceRisk * lambdaCancel + expectedDelayDays * lambdaDelay.
  // Carrier A (on-time 96% -> serviceRisk 0.04): 0.04 * 1000 = 40 (the example's risk cost).
  lambdaCancel: 1000,
  lambdaDelay: 60,
  // Cost of dragging the negotiation on one more round (lambda_N). k * roundCost.
  roundCost: 5,

  // --- Finite horizon -----------------------------------------------------------
  // Permitted bargaining turns. At k=K a counteroffer is valued against the
  // terminal disagreement value, and a non-accepting response ends the game.
  maxRounds: 5,
  // How many candidate counteroffers to spread between target and the carrier quote.
  candidateCount: 3,

  // --- Deadline pressure --------------------------------------------------------
  // Within this many days of the pickup deadline, round cost is scaled up (push to
  // close) by `deadlineUrgencyMultiplier`.
  deadlineUrgencyDays: 1,
  deadlineUrgencyMultiplier: 4,
} as const satisfies NegotiationConfig;
