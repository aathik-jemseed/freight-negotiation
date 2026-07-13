import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { carrierOutreach } from "@/db/schema";
import { resend } from "@/lib/resend";
import { mastra } from "@/mastra";

// Mastra (LibSQL/DuckDB) + the postgres driver require the Node.js runtime.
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

  await db
    .update(carrierOutreach)
    .set({
      status: "replied",
      intent: reply.intent,
      quotedAmount:
        reply.quotedAmount == null ? null : String(reply.quotedAmount),
      quotedCurrency: reply.currency,
      transitDays: reply.transitDays,
      replyNotes: reply.notes,
      replyText: body,
      repliedAt: new Date(),
    })
    .where(eq(carrierOutreach.id, outreach.id));

  revalidatePath(`/shipments/${outreach.shipmentId}`);

  return new Response("ok", { status: 200 });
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
