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

export function buildManualRoundEvidence(args: {
  currentQuote: number;
  previousQuote: number | null;
  notes: string | null;
  transitDays: number | null;
  responseLatencyMinutes: number;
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
  }>,
): number | null {
  for (let index = responses.length - 1; index >= 0; index--) {
    const response = responses[index];
    if (
      response.decisionStatus === "approved" &&
      response.decision?.action === "counteroffer" &&
      response.decision.proposedRate != null
    ) {
      return response.decision.proposedRate;
    }
  }
  return null;
}
