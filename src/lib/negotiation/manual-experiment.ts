import type {
  CurrentRoundEvidence,
  NegotiationAction,
  NegotiationDecision,
} from "./types";

export type ManualResponseIntent =
  | "quote"
  | "accept"
  | "decline"
  | "no_response";

export type ManualTerminalOutcome = "agreed" | "rejected" | "expired";

export function applyHumanRateEdit(
  decision: NegotiationDecision,
  editedRate: number | undefined,
  carrierQuote?: number | null,
): {
  executedDecision: NegotiationDecision;
  wasOverridden: boolean;
  editedRate: number | null;
} {
  const editable =
    decision.action === "accept" || decision.action === "counteroffer";
  if (
    !editable ||
    editedRate == null ||
    editedRate === decision.proposedRate
  ) {
    return {
      executedDecision: decision,
      wasOverridden: false,
      editedRate: null,
    };
  }

  return {
    executedDecision: {
      ...decision,
      // Changing an acceptance rate creates a new offer; it cannot manufacture a
      // carrier agreement at a rate the carrier did not quote.
      action:
        carrierQuote != null && editedRate === carrierQuote
          ? "accept"
          : decision.action === "accept"
            ? "counteroffer"
            : decision.action,
      proposedRate: editedRate,
    },
    wasOverridden: true,
    editedRate,
  };
}

export function buildManualRoundEvidence(args: {
  currentQuote: number;
  previousQuote: number | null;
  notes: string | null;
  transitDays: number | null;
  responseLatencyMinutes: number;
  priorTurns?: CurrentRoundEvidence["priorTurns"];
}): CurrentRoundEvidence {
  const concession =
    args.previousQuote == null ? null : args.previousQuote - args.currentQuote;

  return {
    intent: "quote",
    currentQuote: args.currentQuote,
    previousQuote: args.previousQuote,
    concessionFromPreviousQuote: concession,
    concessionPctFromPreviousQuote:
      concession == null || !args.previousQuote
        ? null
        : concession / args.previousQuote,
    notes: args.notes,
    transitDays: args.transitDays,
    responseLatencyMinutes: args.responseLatencyMinutes,
    priorTurns: args.priorTurns ?? [],
  };
}

export function terminalOutcomeForCarrierResponse(
  intent: ManualResponseIntent,
): ManualTerminalOutcome | null {
  if (intent === "accept") return "agreed";
  if (intent === "decline") return "rejected";
  if (intent === "no_response") return "expired";
  return null;
}

export function terminalOutcomeForApprovedDecision(
  action: NegotiationAction,
): ManualTerminalOutcome | null {
  if (action === "accept") return "agreed";
  if (action === "reject") return "rejected";
  if (action === "escalate") return "expired";
  return null;
}

export function lastApprovedSystemOffer(
  responses: Array<{
    decisionStatus: string | null;
    decision: NegotiationDecision | null;
    executedDecision?: NegotiationDecision | null;
  }>,
): number | null {
  for (let index = responses.length - 1; index >= 0; index--) {
    const response = responses[index];
    const decision = response.executedDecision ?? response.decision;
    if (
      response.decisionStatus === "approved" &&
      decision?.action === "counteroffer" &&
      decision.proposedRate != null
    ) {
      return decision.proposedRate;
    }
  }
  return null;
}
