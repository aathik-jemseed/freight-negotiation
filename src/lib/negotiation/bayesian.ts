import type {
  AcceptanceProbabilitiesByCarrierType,
  CarrierPrior,
  MarketPrior,
  ObservationLikelihoods,
  PooledInitialBelief,
  Posterior,
  TypeBelief,
} from "./types";

// A zero likelihood is floored at 1e-12. This prevents zero-probability
// evidence from causing division by zero or permanently eliminating a type.
export const BAYES_EPSILON = 1e-12;

export function normalizeBelief(distribution: TypeBelief): TypeBelief {
  const clamped = {
    flexible: clampProbability(distribution.flexible),
    marketAligned: clampProbability(distribution.marketAligned),
    capacityConstrained: clampProbability(distribution.capacityConstrained),
  };
  const total =
    clamped.flexible + clamped.marketAligned + clamped.capacityConstrained;

  // An all-zero distribution contains no information, so use a uniform belief.
  if (total === 0) {
    return {
      flexible: 1 / 3,
      marketAligned: 1 / 3,
      capacityConstrained: 1 / 3,
    };
  }

  return {
    flexible: clamped.flexible / total,
    marketAligned: clamped.marketAligned / total,
    capacityConstrained: clamped.capacityConstrained / total,
  };
}

export function linearPool(
  carrierPrior: CarrierPrior,
  marketPrior: MarketPrior,
  memoryWeight: number,
): PooledInitialBelief {
  const carrier = normalizeBelief(carrierPrior);
  const market = normalizeBelief(marketPrior);
  const weight = clampProbability(memoryWeight);

  return normalizeBelief({
    flexible: weight * carrier.flexible + (1 - weight) * market.flexible,
    marketAligned:
      weight * carrier.marketAligned + (1 - weight) * market.marketAligned,
    capacityConstrained:
      weight * carrier.capacityConstrained +
      (1 - weight) * market.capacityConstrained,
  });
}

export function bayesUpdate(
  prior: PooledInitialBelief | Posterior,
  observationLikelihoods: ObservationLikelihoods,
): Posterior {
  const normalizedPrior = normalizeBelief(prior);

  return normalizeBelief({
    flexible:
      normalizedPrior.flexible *
      smoothLikelihood(observationLikelihoods.flexible),
    marketAligned:
      normalizedPrior.marketAligned *
      smoothLikelihood(observationLikelihoods.marketAligned),
    capacityConstrained:
      normalizedPrior.capacityConstrained *
      smoothLikelihood(observationLikelihoods.capacityConstrained),
  });
}

export function marginalAcceptance(
  posterior: Posterior,
  typeConditionalAcceptanceForRate: AcceptanceProbabilitiesByCarrierType,
): number {
  const normalizedPosterior = normalizeBelief(posterior);

  return clampProbability(
    normalizedPosterior.flexible *
      clampProbability(typeConditionalAcceptanceForRate.flexible) +
      normalizedPosterior.marketAligned *
        clampProbability(typeConditionalAcceptanceForRate.marketAligned) +
      normalizedPosterior.capacityConstrained *
        clampProbability(typeConditionalAcceptanceForRate.capacityConstrained),
  );
}

function smoothLikelihood(value: number): number {
  return Math.max(BAYES_EPSILON, clampProbability(value));
}

function clampProbability(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
