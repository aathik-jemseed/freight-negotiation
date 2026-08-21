import type { CarrierOutreach } from "@/db/schema";

// The classified/extracted shape of a single inbound reply (matches the webhook's
// `replySchema` / `carrierReplyAgent` output).
export type ReplyExtract = {
  intent: "quote" | "accept" | "decline" | "question" | "other";
  quotedAmount: number | null;
  currency: string | null;
  transitDays: number | null;
  notes: string | null;
};

// The denormalized "latest known offer" fields kept on a carrier_outreach row.
export type OutreachSummary = Pick<
  CarrierOutreach,
  "intent" | "quotedAmount" | "quotedCurrency" | "transitDays" | "replyNotes"
>;

// Merges a newly-classified reply into an outreach's summary WITHOUT discarding a
// quote/transit already on record. A carrier's conversation often has a quote in
// one reply followed by quote-less follow-ups (e.g. "please respond within 12
// hours"); those must not wipe the earlier quote. New values win when the reply
// provides them; otherwise the prior value is preserved. `intent` shows "quote"
// whenever a quote is on record (unless the carrier now declines), and `replyNotes`
// always reflects the most recent reply.
export function mergeReplySummary(
  prev: OutreachSummary,
  reply: ReplyExtract,
): OutreachSummary {
  const hasNewQuote = reply.quotedAmount != null;
  const quotedAmount = hasNewQuote
    ? String(reply.quotedAmount)
    : prev.quotedAmount;
  const quotedCurrency = hasNewQuote ? reply.currency : prev.quotedCurrency;
  const transitDays = reply.transitDays ?? prev.transitDays;

  const intent: OutreachSummary["intent"] = hasNewQuote
    ? "quote"
    : reply.intent === "accept" || reply.intent === "decline"
      ? reply.intent
      : quotedAmount != null
        ? "quote"
        : reply.intent;

  return {
    intent,
    quotedAmount,
    quotedCurrency,
    transitDays,
    replyNotes: reply.notes,
  };
}
