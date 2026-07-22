import type { Carrier, Shipment } from "@/db/schema";
import { formatDate } from "@/lib/format";
import type { NegotiationDecision } from "@/lib/negotiation/types";

type RenderInput = {
  shipment: Shipment;
  carrier: Carrier;
  decision: NegotiationDecision;
  // AI-drafted prose in the configured writing style. `opening` frames the reply
  // (acknowledge the quote, reference the market range per the disclosure policy);
  // `closing` wraps up before the sign-off. Both optional so the email still
  // renders if drafting failed.
  opening?: string;
  closing?: string;
  currency?: string; // defaults to GBP
  signOffName?: string; // defaults to "Freight Desk"
};

type RenderedEmail = { subject: string; html: string; text: string };

// Builds the accept/counter reply sent to a carrier during negotiation. The
// committed rate line is rendered DETERMINISTICALLY from the solver's decision so
// the drafting agent can shape tone but never move the number; the greeting and
// sign-off are deterministic too. Only the opening/closing prose come from the AI.
export function renderNegotiationEmail({
  shipment,
  carrier,
  decision,
  opening,
  closing,
  currency = "GBP",
  signOffName,
}: RenderInput): RenderedEmail {
  const greetingName = carrier.contactName ?? carrier.name;
  const lane = `${shipment.origin} → ${shipment.destination}`;
  const pickup = formatDate(shipment.pickupDate);
  const signOff = signOffName?.trim() || "Freight Desk";
  const openingLine = opening?.trim() || defaultOpening(decision);
  const closingLine = closing?.trim() || defaultClosing(decision);
  const rateLine = rateLineFor(decision, currency);

  const subject = `Re: Rate request: ${lane} (pickup ${pickup})`;

  const text = [
    `Hi ${greetingName},`,
    "",
    openingLine,
    "",
    rateLine,
    "",
    closingLine,
    "",
    `Thanks,`,
    signOff,
  ].join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #111827; line-height: 1.6;">
      <p>Hi ${escapeHtml(greetingName)},</p>
      <p>${escapeHtml(openingLine)}</p>
      <p style="font-weight: 600;">${escapeHtml(rateLine)}</p>
      <p>${escapeHtml(closingLine)}</p>
      <p>Thanks,<br />${escapeHtml(signOff)}</p>
    </div>
  `.trim();

  return { subject, html, text };
}

function rateLineFor(decision: NegotiationDecision, currency: string): string {
  const amount = money(decision.proposedRate, currency);
  if (decision.action === "accept") {
    return `We're glad to confirm the load at ${amount} all-in — please send driver and vehicle details when ready.`;
  }
  // counteroffer
  return `We can confirm the load at ${amount} all-in.`;
}

function defaultOpening(decision: NegotiationDecision): string {
  return decision.action === "accept"
    ? "Thanks for working with us on the rate."
    : "Thanks for the quote. That rate is above the level we're seeing for comparable movements on this lane.";
}

function defaultClosing(decision: NegotiationDecision): string {
  return decision.action === "accept"
    ? "Looking forward to getting this moving."
    : "We'd expect similar movements on this lane over the coming weeks, so we're keen to land a workable rate for both sides. Let us know if you can approve this.";
}

function money(amount: number | null, currency: string): string {
  if (amount == null) return "";
  const symbol = currency === "GBP" ? "£" : currency === "USD" ? "$" : "";
  const value = Math.round(amount).toLocaleString();
  return symbol ? `${symbol}${value}` : `${value} ${currency}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
