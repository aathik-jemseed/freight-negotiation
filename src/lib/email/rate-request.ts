import type { Carrier, Shipment } from "@/db/schema";
import { formatDate } from "@/lib/format";

type RenderInput = {
  shipment: Shipment;
  carrier: Carrier;
  // AI-drafted prose in the configured writing style. `opening` comes after the
  // greeting (falls back to a default line); `closing` comes before the sign-off
  // (omitted when absent). Both optional so the email still renders if drafting
  // failed.
  opening?: string;
  closing?: string;
  // Configured sign-off name (defaults to "Freight Desk").
  signOffName?: string;
};

type RenderedEmail = {
  subject: string;
  html: string;
  text: string;
};

const DEFAULT_OPENING =
  "We have a shipment that needs a carrier and would like your best all-in rate.";

// Builds the rate-request email sent to a carrier. Carriers are asked to reply
// directly to the email; the reply-to address carries a correlation token. The
// greeting, shipment-details table, and sign-off are deterministic; the opening
// and closing prose are supplied by the Carrier Communication Agent.
export function renderRateRequestEmail({
  shipment,
  carrier,
  opening,
  closing,
  signOffName,
}: RenderInput): RenderedEmail {
  const greetingName = carrier.contactName ?? carrier.name;
  const lane = `${shipment.origin} → ${shipment.destination}`;
  const weight = `${shipment.weightKg.toLocaleString()} kg`;
  const pickup = formatDate(shipment.pickupDate);
  const requiredTransit = shipment.requiredMaxTransitDays;
  const openingLine = opening?.trim() || DEFAULT_OPENING;
  const closingLine = closing?.trim();
  const signOff = signOffName?.trim() || "Freight Desk";

  const subject = `Rate request: ${lane} (pickup ${pickup})`;

  const text = [
    `Hi ${greetingName},`,
    "",
    openingLine,
    "",
    `Origin: ${shipment.origin}`,
    `Destination: ${shipment.destination}`,
    `Weight: ${weight}`,
    `Pickup date: ${pickup}`,
    ...(requiredTransit != null
      ? [`Required maximum transit: ${requiredTransit} day${requiredTransit === 1 ? "" : "s"}`]
      : []),
    "",
    `Please reply to this email with your all-in rate and estimated transit time.`,
    ...(closingLine ? ["", closingLine] : []),
    "",
    `Thanks,`,
    signOff,
  ].join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #111827; line-height: 1.6;">
      <p>Hi ${escapeHtml(greetingName)},</p>
      <p>${escapeHtml(openingLine)}</p>
      <table style="border-collapse: collapse; margin: 16px 0;">
        <tbody>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Origin</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(shipment.origin)}</td></tr>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Destination</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(shipment.destination)}</td></tr>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Weight</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(weight)}</td></tr>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Pickup date</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(pickup)}</td></tr>
          ${requiredTransit == null ? "" : `<tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Required maximum transit</td><td style="padding: 4px 0; font-weight: 600;">${requiredTransit} day${requiredTransit === 1 ? "" : "s"}</td></tr>`}
        </tbody>
      </table>
      <p><strong>Please reply to this email</strong> with your all-in rate and estimated transit time.</p>
      ${closingLine ? `<p>${escapeHtml(closingLine)}</p>` : ""}
      <p>Thanks,<br />${escapeHtml(signOff)}</p>
    </div>
  `.trim();

  return { subject, html, text };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
