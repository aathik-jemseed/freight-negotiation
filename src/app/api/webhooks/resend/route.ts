import { revalidatePath } from "next/cache";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { carrierOutreach, outreachMessages } from "@/db/schema";
import { resend } from "@/lib/resend";
import { mastra } from "@/mastra";
import { mergeReplySummary } from "@/lib/reply-summary";
import { runNegotiationTurn } from "@/lib/negotiation/run";
import type { CurrentRoundEvidence } from "@/lib/negotiation/types";
import {
  bookCarrierOutreach,
  closeCarrierOutreach,
  findLastSentCounterofferRate,
} from "@/lib/negotiation/lifecycle";

type Reply = z.infer<typeof replySchema>;

// Mastra (LibSQL) + the postgres driver require the Node.js runtime.
export const runtime = "nodejs";

const REPLY_TOKEN_RE = /^reply-([^@]+)@/i;

const replySchema = z.object({
  intent: z.enum(["quote", "accept", "decline", "question", "other"]),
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
  const receivedAt = new Date();
  const summary = mergeReplySummary(outreach, reply);
  const [lastOutbound] = await db
    .select({ createdAt: outreachMessages.createdAt })
    .from(outreachMessages)
    .where(
      and(
        eq(outreachMessages.outreachId, outreach.id),
        eq(outreachMessages.direction, "outbound"),
      ),
    )
    .orderBy(desc(outreachMessages.createdAt))
    .limit(1);

  // Append the reply to the thread — never overwrite, so multiple replies form a
  // full back-and-forth conversation.
  await db.insert(outreachMessages).values({
    outreachId: outreach.id,
    direction: "inbound",
    body,
    createdAt: receivedAt,
  });

  // Merge into the denormalized summary without wiping a quote/transit already on
  // record when a later reply carries none (see mergeReplySummary).
  await db
    .update(carrierOutreach)
    .set({
      status: "replied",
      repliedAt: receivedAt,
      ...summary,
    })
    .where(eq(carrierOutreach.id, outreach.id));

  if (reply.intent === "accept") {
    const acceptedRate = await findLastSentCounterofferRate(outreach.id);
    if (acceptedRate != null) {
      await bookCarrierOutreach(outreach.id, acceptedRate);
    }
  } else if (reply.intent === "decline") {
    await closeCarrierOutreach(outreach.id, "rejected");
  } else if (reply.intent === "quote" && reply.quotedAmount != null) {
    // Quotes run the game and draft an accept/counter for human approval. The
    // current reply is supplied before persistent memory is updated, preventing it
    // from leaking into the carrier prior. A failed turn remains non-fatal.
    const evidence = buildCurrentRoundEvidence({
      reply,
      currentQuote: numberOrNull(summary.quotedAmount),
      previousQuote:
        reply.quotedAmount == null ? null : numberOrNull(outreach.quotedAmount),
      receivedAt,
      lastOutboundAt: lastOutbound?.createdAt ?? null,
    });
    try {
      if (evidence) await runNegotiationTurn(outreach.id, evidence);
    } catch {
      // Negotiation just won't advance on this reply.
    }
  }

  revalidatePath(`/shipments/${outreach.shipmentId}`);
  revalidatePath(`/carriers/${outreach.carrierId}`);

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

function buildCurrentRoundEvidence(args: {
  reply: Reply;
  currentQuote: number | null;
  previousQuote: number | null;
  receivedAt: Date;
  lastOutboundAt: Date | null;
}): CurrentRoundEvidence | null {
  if (args.currentQuote == null) return null;
  const concession =
    args.previousQuote == null ? null : args.previousQuote - args.currentQuote;
  const responseLatencyMinutes = args.lastOutboundAt
    ? Math.max(
        0,
        (args.receivedAt.getTime() - args.lastOutboundAt.getTime()) / 60_000,
      )
    : null;

  return {
    intent: "quote",
    currentQuote: args.currentQuote,
    previousQuote: args.previousQuote,
    concessionFromPreviousQuote: concession,
    concessionPctFromPreviousQuote:
      concession == null || !args.previousQuote
        ? null
        : concession / args.previousQuote,
    notes: args.reply.notes,
    transitDays: args.reply.transitDays,
    responseLatencyMinutes,
    // runNegotiationTurn replaces this with the persisted approved turn history.
    priorTurns: [],
  };
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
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
