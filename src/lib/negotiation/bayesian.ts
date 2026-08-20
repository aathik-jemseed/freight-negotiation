import type {
  AcceptanceProbabilitiesByCarrierType,
  BayesianAudit,
  CarrierPrior,
  CurrentRoundEvidence,
  MarketEstimate,
  MarketPrior,
  ObservationLikelihoods,
  PooledInitialBelief,
  Posterior,
  TypeConditionedAcceptanceProbabilities,
  TypeBelief,
} from "./types";

// A zero likelihood is floored at 1e-12. This prevents zero-probability
// evidence from causing division by zero or permanently eliminating a type.
export const BAYES_EPSILON = 1e-12;

const LOW_QUOTE_PRIOR: MarketPrior = {
  flexible: 0.6,
  marketAligned: 0.3,
  capacityConstrained: 0.1,
};
const MID_QUOTE_PRIOR: MarketPrior = {
  flexible: 0.2,
  marketAligned: 0.6,
  capacityConstrained: 0.2,
};
const HIGH_QUOTE_PRIOR: MarketPrior = {
  flexible: 0.1,
  marketAligned: 0.3,
  capacityConstrained: 0.6,
};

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

// Reproducible population prior from the quote's location in the stored market
// range. The low/mid/high anchors are linearly interpolated; quotes outside the
// range use the nearest anchor. A zero-width range is treated as market-aligned.
export function deriveMarketPrior(
  currentQuote: number,
  market: Pick<MarketEstimate, "low" | "mid" | "high">,
): MarketPrior {
  if (market.high <= market.low) return { ...MID_QUOTE_PRIOR };
  if (currentQuote <= market.low) return { ...LOW_QUOTE_PRIOR };
  if (currentQuote >= market.high) return { ...HIGH_QUOTE_PRIOR };

  if (currentQuote <= market.mid) {
    if (market.mid <= market.low) return { ...MID_QUOTE_PRIOR };
    return interpolateBelief(
      LOW_QUOTE_PRIOR,
      MID_QUOTE_PRIOR,
      (currentQuote - market.low) / (market.mid - market.low),
    );
  }

  if (market.high <= market.mid) return { ...MID_QUOTE_PRIOR };
  return interpolateBelief(
    MID_QUOTE_PRIOR,
    HIGH_QUOTE_PRIOR,
    (currentQuote - market.mid) / (market.high - market.mid),
  );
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

export function constructBayesianAudit(args: {
  evidence: CurrentRoundEvidence;
  carrierPrior: CarrierPrior;
  marketPrior: MarketPrior;
  memoryConfidenceWeight: number;
  previousPosterior?: Posterior | null;
  observationLikelihoods: ObservationLikelihoods;
  typeConditionedAcceptanceProbabilities: TypeConditionedAcceptanceProbabilities;
}): {
  audit: BayesianAudit;
  marginalizedAcceptanceProbabilities: Record<string, number>;
} {
  const carrierPrior = normalizeBelief(args.carrierPrior);
  const marketPrior = normalizeBelief(args.marketPrior);
  const memoryConfidenceWeight = clampProbability(
    args.memoryConfidenceWeight,
  );
  const pooledInitialBelief = linearPool(
    carrierPrior,
    marketPrior,
    memoryConfidenceWeight,
  );
  const previousPosterior = args.previousPosterior
    ? normalizeBelief(args.previousPosterior)
    : null;
  const observationLikelihoods = {
    flexible: clampProbability(args.observationLikelihoods.flexible),
    marketAligned: clampProbability(args.observationLikelihoods.marketAligned),
    capacityConstrained: clampProbability(
      args.observationLikelihoods.capacityConstrained,
    ),
  };
  const currentPosterior = bayesUpdate(
    previousPosterior ?? pooledInitialBelief,
    observationLikelihoods,
  );
  const typeConditionedAcceptanceProbabilities = Object.fromEntries(
    Object.entries(args.typeConditionedAcceptanceProbabilities).map(
      ([rate, probabilities]) => [
        rate,
        {
          flexible: clampProbability(probabilities.flexible),
          marketAligned: clampProbability(probabilities.marketAligned),
          capacityConstrained: clampProbability(
            probabilities.capacityConstrained,
          ),
        },
      ],
    ),
  ) as TypeConditionedAcceptanceProbabilities;
  const marginalizedAcceptanceProbabilities = Object.fromEntries(
    Object.entries(typeConditionedAcceptanceProbabilities).map(
      ([rate, probabilities]) => [
        rate,
        marginalAcceptance(currentPosterior, probabilities),
      ],
    ),
  );

  return {
    audit: {
      evidence: args.evidence,
      carrierPrior,
      marketPrior,
      memoryConfidenceWeight,
      pooledInitialBelief,
      previousPosterior,
      observationLikelihoods,
      currentPosterior,
      typeConditionedAcceptanceProbabilities,
      marginalizedAcceptanceProbabilities,
    },
    marginalizedAcceptanceProbabilities,
  };
}

function smoothLikelihood(value: number): number {
  return Math.max(BAYES_EPSILON, clampProbability(value));
}

function interpolateBelief(
  from: TypeBelief,
  to: TypeBelief,
  position: number,
): TypeBelief {
  const t = clampProbability(position);
  return normalizeBelief({
    flexible: from.flexible + (to.flexible - from.flexible) * t,
    marketAligned:
      from.marketAligned + (to.marketAligned - from.marketAligned) * t,
    capacityConstrained:
      from.capacityConstrained +
      (to.capacityConstrained - from.capacityConstrained) * t,
  });
}

function clampProbability(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
