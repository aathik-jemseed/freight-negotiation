import { mayUpdatePersistentCarrierMemory } from "./experiment";
import type {
  ExperimentalCondition,
  ResponseTimeSummary,
  StructuredCarrierHistory,
} from "./types";

export function summarizeResponseTimes(
  latencies: Array<number | null>,
  nonResponseCount = 0,
): ResponseTimeSummary {
  const samples = latencies.filter(
    (latency): latency is number =>
      latency != null && Number.isFinite(latency) && latency >= 0,
  );
  const total = samples.reduce((sum, latency) => sum + latency, 0);

  return {
    sampleCount: samples.length,
    averageMinutes: samples.length > 0 ? total / samples.length : null,
    minimumMinutes: samples.length > 0 ? Math.min(...samples) : null,
    maximumMinutes: samples.length > 0 ? Math.max(...samples) : null,
    nonResponseCount,
  };
}

export function completedOutcomeForHistory(
  condition: ExperimentalCondition,
  outcome: StructuredCarrierHistory,
): StructuredCarrierHistory | null {
  return mayUpdatePersistentCarrierMemory(condition) ? outcome : null;
}

export function historyForNextGame(
  history: StructuredCarrierHistory[],
  condition: ExperimentalCondition,
  outcome: StructuredCarrierHistory,
): StructuredCarrierHistory[] {
  const completed = completedOutcomeForHistory(condition, outcome);
  return completed ? [completed, ...history] : history;
}
