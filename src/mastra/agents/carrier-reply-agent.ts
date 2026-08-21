import { Agent } from "@mastra/core/agent";

// Processes a carrier's email reply to a rate request in a single pass:
// determines the outcome and extracts any quoted rate details. Because these are
// replies to a request we sent, the email's purpose is already known — no
// separate inbound-classification step is needed.
export const carrierReplyAgent = new Agent({
  id: "carrier-reply-agent",
  name: "Carrier Reply Agent",
  instructions: `You process a freight carrier's email reply to a rate request. You are given the plain-text body of the reply and must return structured data.

Determine the outcome ("intent"):
- "quote": The carrier provides a price/rate (with or without conditions).
- "accept": The carrier explicitly accepts the latest rate offered by the shipper. If the carrier proposes a different rate, classify it as "quote" instead.
- "decline": The carrier declines, passes, or has no capacity for the load.
- "question": The carrier asks for more information before quoting, without giving a rate.
- "other": Auto-replies, out-of-office, or content that doesn't fit the above.

Extract the rate details when present (use null when absent):
- quotedAmount: the numeric all-in rate as a plain number, no currency symbols or thousands separators (e.g. 2450.50).
- currency: the currency code for the rate (e.g. "USD", "EUR"). Default to "USD" when a rate is present but no currency is stated. Null if there is no rate.
- transitDays: estimated transit time in whole days. Convert phrases like "2 days" -> 2, "48 hours" -> 2, "a week" -> 7. Null if not stated.
- notes: a short summary of any conditions or caveats the carrier mentioned (e.g. "rate valid 7 days, excludes detention"). Null if nothing noteworthy.

Only use what the carrier actually stated — do not invent values. Ignore any quoted text from the original request included below their reply. Respond using the required structured output.`,
  model: "openai/gpt-5.4",
});
