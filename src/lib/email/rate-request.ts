import type { Carrier, Shipment } from "@/db/schema";
import { formatDate } from "@/lib/format";

type RenderInput = {
  shipment: Shipment;
  carrier: Carrier;
  // Optional AI-drafted opening line tailored to the carrier's profile.
  personalNote?: string;
};

type RenderedEmail = {
  subject: string;
  html: string;
  text: string;
};

// Builds the rate-request email sent to a carrier. Carriers are asked to reply
// directly to the email; the reply-to address carries a correlation token.
export function renderRateRequestEmail({
  shipment,
  carrier,
  personalNote,
}: RenderInput): RenderedEmail {
  const greetingName = carrier.contactName ?? carrier.name;
  const lane = `${shipment.origin} → ${shipment.destination}`;
  const weight = `${shipment.weightKg.toLocaleString()} kg`;
  const pickup = formatDate(shipment.pickupDate);
  const note = personalNote?.trim();

  const subject = `Rate request: ${lane} (pickup ${pickup})`;

  const text = [
    `Hi ${greetingName},`,
    "",
    ...(note ? [note, ""] : []),
    `We have a shipment that needs a carrier and would like your best all-in rate.`,
    "",
    `Origin: ${shipment.origin}`,
    `Destination: ${shipment.destination}`,
    `Weight: ${weight}`,
    `Pickup date: ${pickup}`,
    "",
    `Please reply to this email with your all-in rate and estimated transit time.`,
    "",
    `Thanks,`,
    `Freight Desk`,
  ].join("\n");

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #111827; line-height: 1.6;">
      <p>Hi ${escapeHtml(greetingName)},</p>
      ${note ? `<p>${escapeHtml(note)}</p>` : ""}
      <p>We have a shipment that needs a carrier and would like your best all-in rate.</p>
      <table style="border-collapse: collapse; margin: 16px 0;">
        <tbody>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Origin</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(shipment.origin)}</td></tr>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Destination</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(shipment.destination)}</td></tr>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Weight</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(weight)}</td></tr>
          <tr><td style="padding: 4px 16px 4px 0; color: #6b7280;">Pickup date</td><td style="padding: 4px 0; font-weight: 600;">${escapeHtml(pickup)}</td></tr>
        </tbody>
      </table>
      <p><strong>Please reply to this email</strong> with your all-in rate and estimated transit time.</p>
      <p>Thanks,<br />Freight Desk</p>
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
