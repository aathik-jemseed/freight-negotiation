import { NEGOTIATION_CONFIG, type NegotiationConfig } from "./config";
import type {
  BayesianCondition,
  ExperimentalCondition,
  StructuredCarrierHistory,
} from "./types";

export const BARGAINING_SOLVER_ID = "finite_horizon_expected_utility_v1";
export const GAME_CONSTRUCTOR_ID = "negotiation_game_agent_gpt-5.4_v1";
export type ExperimentalExecutionMode = "manual" | "live";

export const EXPERIMENTAL_CONDITION_LABELS = {
  incumbent_baseline: "Incumbent baseline",
  bayesian_no_memory: "Bayesian no memory",
  full_memory: "Full memory",
} as const;

export function mayUpdatePersistentCarrierMemory(
  condition: ExperimentalCondition,
): boolean {
  return condition === "full_memory";
}

export function executionModeMatches(
  existingMode: ExperimentalExecutionMode | null | undefined,
  requestedMode: ExperimentalExecutionMode,
): boolean {
  return existingMode == null || existingMode === requestedMode;
}

type FrozenCarrierMemory = {
  semanticProfile: string;
  structuredHistory: StructuredCarrierHistory[];
};

// This is the complete condition switch for the Bayesian ablation. Both arms use
// the same config and solver; only cross-shipment memory access and write-back vary.
export function prepareBayesianCondition(
  condition: BayesianCondition,
  frozenMemory: FrozenCarrierMemory,
  negotiationConfig: NegotiationConfig = NEGOTIATION_CONFIG,
) {
  const memoryAvailable = mayUpdatePersistentCarrierMemory(condition);

  return {
    condition,
    solverId: BARGAINING_SOLVER_ID,
    negotiationConfig,
    profile: memoryAvailable ? frozenMemory.semanticProfile : "",
    history: memoryAvailable ? frozenMemory.structuredHistory : [],
    memoryConfidenceOverride: memoryAvailable ? null : 0,
    mayWritePersistentMemory: memoryAvailable,
  } as const;
}
