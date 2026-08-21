import type { NegotiationDecision } from "./types";

export function lastSentCounteroffer(
  rounds: Array<{
    status: string;
    decision: NegotiationDecision | null;
    executedDecision?: NegotiationDecision | null;
  }>,
): number | null {
  for (let index = rounds.length - 1; index >= 0; index--) {
    const round = rounds[index];
    const decision = round.executedDecision ?? round.decision;
    if (
      round.status === "sent" &&
      decision?.action === "counteroffer" &&
      decision.proposedRate != null
    ) {
      return decision.proposedRate;
    }
  }
  return null;
}

export function isLiveDecisionActionable(args: {
  roundStatus: string;
  shipmentStatus: string;
  runStatus: string | null;
  outreachOutcome: string | null;
}): boolean {
  return (
    args.roundStatus === "pending" &&
    args.shipmentStatus !== "booked" &&
    args.shipmentStatus !== "cancelled" &&
    (args.runStatus == null || args.runStatus === "in_progress") &&
    args.outreachOutcome == null
  );
}

export function isTerminalOutreach(args: {
  status: string;
  outcome: string | null;
}): boolean {
  return args.status === "failed" || args.outcome != null;
}
