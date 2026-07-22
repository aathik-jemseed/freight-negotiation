import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { carrierOutreach, outreachMessages, shipments } from "@/db/schema";
import { resend } from "@/lib/resend";
import { mastra } from "@/mastra";
import { getCarrierMemory, setCarrierMemory } from "@/lib/carrier-memory";
import { mergeReplySummary } from "@/lib/reply-summary";
import { runNegotiationTurn } from "@/lib/negotiation/run";

type Reply = z.infer<typeof replySchema>;

// Mastra (LibSQL) + the postgres driver require the Node.js runtime.
export const runtime = "nodejs";

const REPLY_TOKEN_RE = /^reply-([^@]+)@/i;

const replySchema = z.object({
  intent: z.enum(["quote", "decline", "question", "other"]),
  quotedAmount: z.number().nullable(),
  currency: z.string().nullable(),
  transitDays: z.number().int().nullable(),
  notes: z.string().nullable(),
});

export async function POST(req: Request) {
  const payload = await req.text();

  let event;
  try {
    event = resend.webhooks.verify({
      payload,
      headers: {
        id: req.headers.get("svix-id") ?? "",
        timestamp: req.headers.get("svix-timestamp") ?? "",
        signature: req.headers.get("svix-signature") ?? "",
      },
      webhookSecret: process.env.RESEND_WEBHOOK_SECRET!,
    });
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }

  // We only care about inbound replies. Ack everything else.
  if (event.type !== "email.received") {
    return new Response("ok", { status: 200 });
  }

  // Correlate the reply to an outreach row via the token in the reply-to address.
  const token = extractReplyToken(event.data.received_for);
  if (!token) {
    return new Response("ok", { status: 200 });
  }

  const [outreach] = await db
    .select()
    .from(carrierOutreach)
    .where(eq(carrierOutreach.replyToken, token))
    .limit(1);

  if (!outreach) {
    return new Response("ok", { status: 200 });
  }

  // The webhook is metadata-only; fetch the full body separately.
  const { data: full } = await resend.emails.receiving.get(event.data.email_id);
  const body = (full?.text ?? stripHtml(full?.html) ?? "").trim();

  if (!body) {
    return new Response("ok", { status: 200 });
  }

  const reply = await processReply(body);

  // Append the reply to the thread — never overwrite, so multiple replies form a
  // full back-and-forth conversation.
  await db.insert(outreachMessages).values({
    outreachId: outreach.id,
    direction: "inbound",
    body,
  });

  // Merge into the denormalized summary without wiping a quote/transit already on
  // record when a later reply carries none (see mergeReplySummary).
  await db
    .update(carrierOutreach)
    .set({
      status: "replied",
      repliedAt: new Date(),
      ...mergeReplySummary(outreach, reply),
    })
    .where(eq(carrierOutreach.id, outreach.id));

  // Fold what we learned from this reply into the carrier's profile so future
  // selection and negotiation benefit. Non-fatal: never let it fail the webhook.
  await updateCarrierMemoryFromReply(outreach.carrierId, outreach.shipmentId, reply);

  // If the carrier quoted a rate, run a negotiation turn: the agent decides the
  // next move and drafts an accept/counter for human approval. The profile update
  // above runs first so the game is constructed from the freshest memory.
  // Non-fatal — a failure here must not fail the webhook.
  if (reply.intent === "quote") {
    try {
      await runNegotiationTurn(outreach.id);
    } catch {
      // Negotiation just won't advance on this reply.
    }
  }

  revalidatePath(`/shipments/${outreach.shipmentId}`);
  revalidatePath(`/carriers/${outreach.carrierId}`);

  return new Response("ok", { status: 200 });
}

// Uses the carrier agent to merge a classified reply (quote, transit, notes)
// into the carrier's working-memory profile. Guarded so a memory-store or model
// failure doesn't fail the webhook.
async function updateCarrierMemoryFromReply(
  carrierId: string,
  shipmentId: string,
  reply: Reply,
) {
  const hasInfo =
    reply.intent === "quote" ||
    reply.transitDays != null ||
    Boolean(reply.notes?.trim());
  if (!hasInfo) return;

  try {
    const [shipment] = await db
      .select()
      .from(shipments)
      .where(eq(shipments.id, shipmentId))
      .limit(1);
    const lane = shipment
      ? `${shipment.origin} → ${shipment.destination}`
      : "their lane";

    const { workingMemory, template } = await getCarrierMemory(carrierId);
    const current = workingMemory?.trim() ? workingMemory : template;
    const today = new Date().toISOString().slice(0, 10);

    const facts = [
      `- Intent: ${reply.intent}`,
      reply.quotedAmount != null
        ? `- Quoted rate: ${reply.quotedAmount} ${reply.currency ?? "USD"} on ${lane} (${today})`
        : null,
      reply.transitDays != null ? `- Transit days: ${reply.transitDays}` : null,
      reply.notes?.trim() ? `- Notes: ${reply.notes.trim()}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const { object } = await mastra.getAgent("carrierAgent").generate(
      `Current carrier profile:
${current}

New information from the carrier's latest reply:
${facts}

Return the FULL updated carrier profile as Markdown, keeping the same section headings. Fold the new information into the matching sections (e.g. add the quote under Historical Quotes; update Negotiation Style / Rate Flexibility / Transit if revealed). Do not invent facts and do not duplicate existing entries.`,
      { structuredOutput: { schema: z.object({ profile: z.string() }) } },
    );

    const updated = object.profile?.trim();
    if (updated) await setCarrierMemory(carrierId, updated);
  } catch {
    // Non-fatal — the profile just won't update this time.
  }
}

function extractReplyToken(receivedFor: string[]): string | null {
  for (const address of receivedFor ?? []) {
    const match = REPLY_TOKEN_RE.exec(address.trim());
    if (match) return match[1];
  }
  return null;
}

async function processReply(body: string) {
  const { object } = await mastra
    .getAgent("carrierReplyAgent")
    .generate(body, { structuredOutput: { schema: replySchema } });
  return object;
}

function stripHtml(html: string | null | undefined): string | null {
  if (!html) return null;
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}
