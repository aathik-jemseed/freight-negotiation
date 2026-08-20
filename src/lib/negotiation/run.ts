import { and, desc, eq } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carrierOutreach,
  carriers,
  negotiationRounds,
  shipments,
} from "@/db/schema";
import { getCarrierMemory } from "@/lib/carrier-memory";
import { getSettings } from "@/lib/settings";
import { renderNegotiationEmail } from "@/lib/email/negotiation-reply";
import { getCompetingQuotes } from "@/lib/negotiation/market";
import { manualMarketEstimateFromShipment } from "@/lib/negotiation/market-estimate";
import { NEGOTIATION_CONFIG } from "@/lib/negotiation/config";
import type {
  CurrentRoundEvidence,
  EuTableRow,
  GameParams,
  MarketEstimate,
  NegotiationDecision,
} from "@/lib/negotiation/types";
import { mastra } from "@/mastra";

// Runs one negotiation turn for an outreach: gathers the carrier's memory,
// structured history and the real competing quotes, runs the negotiation workflow
// (game construction -> decision -> draft prose), then persists a PENDING decision
// + drafted email for human approval. Does not send anything. Safe to call from
// the webhook; callers should treat failures as non-fatal.
export async function runNegotiationTurn(
  outreachId: string,
  evidence?: CurrentRoundEvidence,
): Promise<{ roundId: string; action: NegotiationDecision["action"] } | null> {
  const [outreach] = await db
    .select()
    .from(carrierOutreach)
    .where(eq(carrierOutreach.id, outreachId))
    .limit(1);
  if (!outreach) return null;

  // Already resolved (agreed/rejected/expired) — nothing left to negotiate.
  if (outreach.negotiationOutcome) return null;
  // Need a numeric quote to respond to.
  if (outreach.quotedAmount == null) return null;

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, outreach.shipmentId))
    .limit(1);
  if (!shipment || shipment.status !== "negotiating") return null;

  const [carrier] = await db
    .select()
    .from(carriers)
    .where(eq(carriers.id, outreach.carrierId))
    .limit(1);
  if (!carrier) return null;

  const carrierQuote = Number(outreach.quotedAmount);
  if (!Number.isFinite(carrierQuote)) return null;
  const marketSnapshot = manualMarketEstimateFromShipment(shipment);

  const [previousRound] = await db
    .select({
      round: negotiationRounds.round,
      carrierQuote: negotiationRounds.carrierQuote,
      gameParams: negotiationRounds.gameParams,
    })
    .from(negotiationRounds)
    .where(eq(negotiationRounds.outreachId, outreachId))
    .orderBy(desc(negotiationRounds.round))
    .limit(1);
  const round = (previousRound?.round ?? 0) + 1;
  const previousBayesianAudit = previousRound?.gameParams?.bayesian;
  const previousQuote = numberOrNull(previousRound?.carrierQuote ?? null);
  const currentRoundEvidence =
    evidence ??
    createFallbackEvidence({
      carrierQuote,
      previousQuote,
      intent: outreach.intent ?? "quote",
      notes: outreach.replyNotes,
      transitDays: outreach.transitDays,
    });

  const [{ workingMemory }, settings, competingQuotes, history] =
    await Promise.all([
      getCarrierMemory(carrier.id).catch(() => ({ workingMemory: "" })),
      getSettings(),
      getCompetingQuotes(shipment.id, carrier.id),
      loadOutcomeHistory(carrier.id),
    ]);

  const run = await mastra.getWorkflow("negotiationWorkflow").createRun();
  const result = await run.start({
    inputData: {
      carrier: {
        id: carrier.id,
        name: carrier.name,
        contactName: carrier.contactName,
      },
      shipment: {
        origin: shipment.origin,
        destination: shipment.destination,
        weightKg: shipment.weightKg,
        pickupDate: shipment.pickupDate,
        requiredMaxTransitDays: shipment.requiredMaxTransitDays,
      },
      profile: workingMemory ?? "",
      history,
      competingQuotes,
      carrierQuote,
      currentRoundEvidence: {
        ...currentRoundEvidence,
        currentQuote: carrierQuote,
      },
      ...(previousBayesianAudit ? { previousBayesianAudit } : {}),
      round,
      writingStyle: settings.writingStyle,
      signOffName: settings.signOffName,
      hasAlternative: competingQuotes.length > 0,
      ...(marketSnapshot ? { marketSnapshot } : {}),
    },
  });

  if (result.status !== "success") return null;
  const ctx = result.result;
  const decision = ctx.decision as NegotiationDecision | undefined;
  const gameParams = ctx.gameParams as GameParams | undefined;
  const marketEstimate = ctx.marketEstimate as MarketEstimate | undefined;
  const euTable = (ctx.euTable ?? []) as EuTableRow[];
  if (!decision) return null;

  // Render the draft email for accept/counter (deterministic rate line; the agent
  // only supplied opening/closing prose).
  let draftSubject: string | null = null;
  let draftBody: string | null = null;
  if (decision.action === "accept" || decision.action === "counteroffer") {
    const rendered = renderNegotiationEmail({
      shipment,
      carrier,
      decision,
      opening: ctx.draftOpening,
      closing: ctx.draftClosing,
      currency: marketEstimate?.currency ?? "GBP",
      signOffName: settings.signOffName,
    });
    draftSubject = rendered.subject;
    draftBody = rendered.text;
  }

  // A carrier reply that lands while an earlier decision is still awaiting approval
  // supersedes it — only the latest turn is actionable.
  await db
    .update(negotiationRounds)
    .set({ status: "superseded" })
    .where(
      and(
        eq(negotiationRounds.outreachId, outreachId),
        eq(negotiationRounds.status, "pending"),
      ),
    );

  const [row] = await db
    .insert(negotiationRounds)
    .values({
      outreachId,
      round,
      carrierQuote: String(carrierQuote),
      marketEstimate: marketEstimate ?? null,
      gameParams: gameParams ?? null,
      decision,
      euTable,
      draftSubject,
      draftBody,
      draftOpening: ctx.draftOpening ?? null,
      draftClosing: ctx.draftClosing ?? null,
      status: "pending",
    })
    .returning({ id: negotiationRounds.id });

  return { roundId: row.id, action: decision.action };
}

function createFallbackEvidence(args: {
  carrierQuote: number;
  previousQuote: number | null;
  intent: CurrentRoundEvidence["intent"];
  notes: string | null;
  transitDays: number | null;
}): CurrentRoundEvidence {
  const concession =
    args.previousQuote == null ? null : args.previousQuote - args.carrierQuote;
  return {
    intent: args.intent,
    currentQuote: args.carrierQuote,
    previousQuote: args.previousQuote,
    concessionFromPreviousQuote: concession,
    concessionPctFromPreviousQuote:
      concession == null || !args.previousQuote
        ? null
        : concession / args.previousQuote,
    notes: args.notes,
    transitDays: args.transitDays,
    responseLatencyMinutes: null,
  };
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// The structured numeric history that conditions the game for THIS carrier.
async function loadOutcomeHistory(carrierId: string) {
  const rows = await db
    .select()
    .from(carrierNegotiationOutcomes)
    .where(eq(carrierNegotiationOutcomes.carrierId, carrierId))
    .orderBy(desc(carrierNegotiationOutcomes.createdAt))
    .limit(NEGOTIATION_CONFIG.maxRounds * 4);

  return rows.map((r) => ({
    lane: r.lane,
    openingRate: r.openingRate != null ? Number(r.openingRate) : null,
    acceptedRate: r.acceptedRate != null ? Number(r.acceptedRate) : null,
    concessionPct: r.concessionPct != null ? Number(r.concessionPct) : null,
    rounds: r.rounds,
    marketEvidenceUsed: r.marketEvidenceUsed,
    pickupOnTime: r.pickupOnTime,
  }));
}
