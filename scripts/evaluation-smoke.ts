import assert from "node:assert/strict";

import {
  buildEvaluationReport,
  calculateOpeningConcession,
  calculateSavingMetrics,
  type EvaluationCaseInput,
} from "../src/lib/evaluation";
import { EXPERIMENTAL_CONDITIONS } from "../src/lib/negotiation/types";

assert.deepEqual(EXPERIMENTAL_CONDITIONS, [
  "incumbent_baseline",
  "bayesian_no_memory",
  "full_memory",
]);

assert.deepEqual(calculateSavingMetrics(1400, 1260, "agreed"), {
  absoluteSaving: 140,
  relativeSaving: 0.1,
});
assert.deepEqual(calculateOpeningConcession(1500, 1260, "agreed"), {
  absoluteConcession: 240,
  relativeConcession: 0.16,
});
assert.deepEqual(calculateSavingMetrics(1400, 1260, "rejected"), {
  absoluteSaving: null,
  relativeSaving: null,
});

const completeCase: EvaluationCaseInput = {
  id: "matched-1",
  origin: "A",
  destination: "B",
  currency: "GBP",
  matched: true,
  runs: [
    {
      condition: "incumbent_baseline",
      status: "completed",
      outcome: "agreed",
      openingRate: 1500,
      finalRate: 1400,
      rounds: 2,
      startedAt: new Date("2026-08-20T09:00:00Z"),
      completedAt: new Date("2026-08-20T09:30:00Z"),
      deliveryDurationDays: 4,
    },
    {
      condition: "bayesian_no_memory",
      status: "completed",
      outcome: "rejected",
      openingRate: 1450,
      finalRate: 1320,
      rounds: 3,
      startedAt: new Date("2026-08-20T10:00:00Z"),
      completedAt: new Date("2026-08-20T10:45:00Z"),
      deliveryDurationDays: null,
    },
    {
      condition: "full_memory",
      status: "completed",
      outcome: "agreed",
      openingRate: 1450,
      finalRate: 1250,
      rounds: 2,
      startedAt: new Date("2026-08-20T11:00:00Z"),
      completedAt: new Date("2026-08-20T11:20:00Z"),
      deliveryDurationDays: 3,
    },
  ],
};

const incompleteCase: EvaluationCaseInput = {
  ...completeCase,
  id: "incomplete",
  runs: completeCase.runs.map((run) =>
    run.condition === "full_memory"
      ? { ...run, status: "in_progress", outcome: null }
      : run,
  ),
};

const report = buildEvaluationReport([completeCase, incompleteCase]);
assert.equal(report.cases.length, 1, "only matched terminal triplets are evaluated");
const evaluated = report.cases[0];
assert.equal(evaluated.incumbentFinalRate, 1400);
assert.equal(evaluated.noMemoryFinalRate, null);
assert.equal(evaluated.fullMemoryFinalRate, 1250);
assert.equal(evaluated.fullMemoryImprovementVsNoMemory, null);

const noMemory = evaluated.runs.find(
  (run) => run.condition === "bayesian_no_memory",
)!;
assert.equal(noMemory.finalRate, null, "failed runs have no achieved final rate");
assert.equal(noMemory.absoluteSavingVsIncumbent, null);
assert.equal(noMemory.rounds, 3);
assert.equal(noMemory.elapsedMinutes, 45);

const fullMemory = evaluated.runs.find(
  (run) => run.condition === "full_memory",
)!;
assert.equal(fullMemory.absoluteSavingVsIncumbent, 150);
assert.equal(fullMemory.relativeSavingVsIncumbent, 150 / 1400);
assert.equal(fullMemory.openingConcession, 200);
assert.equal(fullMemory.deliveryDurationDays, 3);

const noMemoryAggregate = report.aggregates.find(
  (aggregate) => aggregate.condition === "bayesian_no_memory",
)!;
assert.equal(noMemoryAggregate.caseCount, 1);
assert.equal(noMemoryAggregate.agreementRate, 0);
assert.equal(noMemoryAggregate.meanFinalRate, null);
assert.equal(noMemoryAggregate.meanRounds, 3);

console.log("Evaluation smoke tests passed");
