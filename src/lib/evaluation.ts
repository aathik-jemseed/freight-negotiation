import {
  EXPERIMENTAL_CONDITIONS,
  type ExperimentalCondition,
} from "./negotiation/types";

type RunStatus = "not_started" | "in_progress" | "completed";
type TerminalOutcome = "agreed" | "rejected" | "expired";

export type EvaluationRunInput = {
  condition: ExperimentalCondition;
  status: RunStatus;
  outcome: TerminalOutcome | null;
  openingRate: number | null;
  finalRate: number | null;
  rounds: number | null;
  startedAt: Date | null;
  completedAt: Date | null;
  deliveryDurationDays: number | null;
};

export type EvaluationCaseInput = {
  id: string;
  origin: string;
  destination: string;
  currency: string;
  matched: boolean;
  runs: EvaluationRunInput[];
};

export type EvaluationRunResult = EvaluationRunInput & {
  outcome: TerminalOutcome;
  agreement: boolean;
  finalRate: number | null;
  elapsedMinutes: number | null;
  deliveryDurationDays: number | null;
  openingConcession: number | null;
  openingConcessionRelative: number | null;
  absoluteSavingVsIncumbent: number | null;
  relativeSavingVsIncumbent: number | null;
};

export type EvaluationCaseResult = Omit<EvaluationCaseInput, "runs"> & {
  runs: EvaluationRunResult[];
  incumbentFinalRate: number;
  noMemoryFinalRate: number | null;
  fullMemoryFinalRate: number | null;
  fullMemoryImprovementVsNoMemory: number | null;
};

export type ConditionAggregate = {
  condition: ExperimentalCondition;
  currency: string;
  caseCount: number;
  meanFinalRate: number | null;
  medianFinalRate: number | null;
  agreementRate: number;
  meanRounds: number | null;
  meanCompletionMinutes: number | null;
  meanAbsoluteSaving: number | null;
  meanRelativeSaving: number | null;
  meanDeliveryDurationDays: number | null;
};

export type EvaluationReport = {
  cases: EvaluationCaseResult[];
  aggregates: ConditionAggregate[];
};

export function calculateSavingMetrics(
  incumbentFinalRate: number | null,
  finalRate: number | null,
  outcome: TerminalOutcome | null,
): {
  absoluteSaving: number | null;
  relativeSaving: number | null;
} {
  if (
    outcome !== "agreed" ||
    incumbentFinalRate == null ||
    incumbentFinalRate <= 0 ||
    finalRate == null
  ) {
    return { absoluteSaving: null, relativeSaving: null };
  }

  const absoluteSaving = incumbentFinalRate - finalRate;
  return {
    absoluteSaving,
    relativeSaving: absoluteSaving / incumbentFinalRate,
  };
}

export function calculateOpeningConcession(
  openingRate: number | null,
  finalRate: number | null,
  outcome: TerminalOutcome | null,
): { absoluteConcession: number | null; relativeConcession: number | null } {
  if (
    outcome !== "agreed" ||
    openingRate == null ||
    openingRate <= 0 ||
    finalRate == null
  ) {
    return { absoluteConcession: null, relativeConcession: null };
  }

  const absoluteConcession = openingRate - finalRate;
  return {
    absoluteConcession,
    relativeConcession: absoluteConcession / openingRate,
  };
}

export function buildEvaluationReport(
  inputs: EvaluationCaseInput[],
): EvaluationReport {
  const cases = inputs.flatMap((input) => {
    const byCondition = new Map(
      input.runs.map((run) => [run.condition, run] as const),
    );
    const complete =
      input.matched &&
      EXPERIMENTAL_CONDITIONS.every(
        (condition) =>
          byCondition.get(condition)?.status === "completed" &&
          byCondition.get(condition)?.outcome != null,
      );
    if (!complete) return [];

    const incumbent = byCondition.get("incumbent_baseline")!;
    const incumbentFinalRate =
      incumbent.outcome === "agreed" ? incumbent.finalRate : null;
    if (incumbentFinalRate == null || incumbentFinalRate <= 0) return [];

    const runs = EXPERIMENTAL_CONDITIONS.map((condition) => {
      const run = byCondition.get(condition)!;
      const agreement = run.outcome === "agreed";
      const finalRate = agreement ? run.finalRate : null;
      const concession = calculateOpeningConcession(
        run.openingRate,
        finalRate,
        run.outcome,
      );
      const saving = calculateSavingMetrics(
        incumbentFinalRate,
        finalRate,
        run.outcome,
      );

      return {
        ...run,
        outcome: run.outcome!,
        agreement,
        finalRate,
        elapsedMinutes: elapsedMinutes(run.startedAt, run.completedAt),
        deliveryDurationDays: agreement ? run.deliveryDurationDays : null,
        openingConcession: concession.absoluteConcession,
        openingConcessionRelative: concession.relativeConcession,
        absoluteSavingVsIncumbent: saving.absoluteSaving,
        relativeSavingVsIncumbent: saving.relativeSaving,
      };
    });
    const noMemoryFinalRate = runs.find(
      (run) => run.condition === "bayesian_no_memory",
    )!.finalRate;
    const fullMemoryFinalRate = runs.find(
      (run) => run.condition === "full_memory",
    )!.finalRate;

    return [
      {
        ...input,
        runs,
        incumbentFinalRate,
        noMemoryFinalRate,
        fullMemoryFinalRate,
        fullMemoryImprovementVsNoMemory:
          noMemoryFinalRate != null && fullMemoryFinalRate != null
            ? noMemoryFinalRate - fullMemoryFinalRate
            : null,
      },
    ];
  });

  return { cases, aggregates: aggregateByConditionAndCurrency(cases) };
}

function aggregateByConditionAndCurrency(
  cases: EvaluationCaseResult[],
): ConditionAggregate[] {
  const currencies = [...new Set(cases.map((item) => item.currency))].sort();

  return currencies.flatMap((currency) =>
    EXPERIMENTAL_CONDITIONS.map((condition) => {
      const runs = cases
        .filter((item) => item.currency === currency)
        .map((item) => item.runs.find((run) => run.condition === condition)!);

      return {
        condition,
        currency,
        caseCount: runs.length,
        meanFinalRate: mean(values(runs, "finalRate")),
        medianFinalRate: median(values(runs, "finalRate")),
        agreementRate:
          runs.length === 0
            ? 0
            : runs.filter((run) => run.agreement).length / runs.length,
        meanRounds: mean(values(runs, "rounds")),
        meanCompletionMinutes: mean(values(runs, "elapsedMinutes")),
        meanAbsoluteSaving: mean(values(runs, "absoluteSavingVsIncumbent")),
        meanRelativeSaving: mean(values(runs, "relativeSavingVsIncumbent")),
        meanDeliveryDurationDays: mean(
          values(runs, "deliveryDurationDays"),
        ),
      };
    }),
  );
}

function elapsedMinutes(startedAt: Date | null, completedAt: Date | null) {
  if (!startedAt || !completedAt) return null;
  const milliseconds = completedAt.getTime() - startedAt.getTime();
  return milliseconds >= 0 ? milliseconds / 60_000 : null;
}

function values<K extends keyof EvaluationRunResult>(
  runs: EvaluationRunResult[],
  key: K,
): number[] {
  return runs.flatMap((run) => {
    const value = run[key];
    return typeof value === "number" && Number.isFinite(value) ? [value] : [];
  });
}

function mean(numbers: number[]): number | null {
  if (numbers.length === 0) return null;
  return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
}

function median(numbers: number[]): number | null {
  if (numbers.length === 0) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}
