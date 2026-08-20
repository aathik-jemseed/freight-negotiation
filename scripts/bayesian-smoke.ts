import assert from "node:assert/strict";

import {
  bayesUpdate,
  linearPool,
  marginalAcceptance,
  normalizeBelief,
} from "../src/lib/negotiation/bayesian";
import type {
  AcceptanceProbabilitiesByCarrierType,
  CarrierPrior,
  MarketPrior,
  Posterior,
  TypeBelief,
} from "../src/lib/negotiation/types";

const tolerance = 1e-12;

function assertClose(actual: number, expected: number): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${expected}, received ${actual}`,
  );
}

function assertDistributionClose(
  actual: TypeBelief,
  expected: TypeBelief,
): void {
  assertClose(actual.flexible, expected.flexible);
  assertClose(actual.marketAligned, expected.marketAligned);
  assertClose(actual.capacityConstrained, expected.capacityConstrained);
}

const carrierPrior: CarrierPrior = {
  flexible: 0.8,
  marketAligned: 0.1,
  capacityConstrained: 0.1,
};
const marketPrior: MarketPrior = {
  flexible: 0.2,
  marketAligned: 0.5,
  capacityConstrained: 0.3,
};

const pooled = linearPool(carrierPrior, marketPrior, 0.75);
assertDistributionClose(pooled, {
  flexible: 0.65,
  marketAligned: 0.2,
  capacityConstrained: 0.15,
});

const noMemory = linearPool(carrierPrior, marketPrior, 0);
assertDistributionClose(noMemory, marketPrior);

const posterior = bayesUpdate(pooled, {
  flexible: 0.9,
  marketAligned: 0.2,
  capacityConstrained: 0.1,
});
assert.ok(posterior.flexible > pooled.flexible);
assertClose(
  posterior.flexible +
    posterior.marketAligned +
    posterior.capacityConstrained,
  1,
);

const weightedPosterior: Posterior = {
  flexible: 0.5,
  marketAligned: 0.3,
  capacityConstrained: 0.2,
};
const acceptanceByType: AcceptanceProbabilitiesByCarrierType = {
  flexible: 0.8,
  marketAligned: 0.5,
  capacityConstrained: 0.1,
};
assertClose(
  marginalAcceptance(weightedPosterior, acceptanceByType),
  0.5 * 0.8 + 0.3 * 0.5 + 0.2 * 0.1,
);

const zeroEvidencePosterior = bayesUpdate(pooled, {
  flexible: 0,
  marketAligned: 0,
  capacityConstrained: 0,
});
assertDistributionClose(zeroEvidencePosterior, pooled);

assertDistributionClose(
  normalizeBelief({
    flexible: 2,
    marketAligned: -1,
    capacityConstrained: Number.NaN,
  }),
  { flexible: 1, marketAligned: 0, capacityConstrained: 0 },
);

console.log("Bayesian smoke tests passed");
