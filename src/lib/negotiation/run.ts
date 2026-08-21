import { and, desc, eq } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierOutreach,
  carriers,
  experimentalRuns,
  negotiationRounds,
  shipments,
} from "@/db/schema";
import type { Carrier, Shipment } from "@/db/schema";
import { getCarrierMemory } from "@/lib/carrier-memory";
import { getSettings } from "@/lib/settings";
import { renderNegotiationEmail } from "@/lib/email/negotiation-reply";
import { getCompetingQuotes } from "@/lib/negotiation/market";
import { manualMarketEstimateFromShipment } from "@/lib/negotiation/market-estimate";
import { loadStructuredCarrierHistory } from "@/lib/experiments";
import {
  GAME_CONSTRUCTOR_ID,
  prepareBayesianCondition,
} from "@/lib/negotiation/experiment";
import { NEGOTIATION_CONFIG } from "@/lib/negotiation/config";
import { closeCarrierOutreach } from "@/lib/negotiation/lifecycle";
import type {
  BayesianAudit,
  BayesianCondition,
  CompetingQuote,
  CurrentRoundEvidence,
  EuTableRow,
  GameParams,
  MarketEstimate,
  NegotiationDecision,
  StructuredCarrierHistory,
} from "@/lib/negotiation/types";
import { mastra } from "@/mastra";

type FrozenCarrierMemory = {
  semanticProfile: string;
  structuredHistory: StructuredCarrierHistory[];
};

export type ConstructedNegotiationTurn = {
  marketEstimate: MarketEstimate | null;
  gameParams: GameParams | null;
  decision: NegotiationDecision;
  euTable: EuTableRow[];
  draftSubject: string | null;
  draftBody: string | null;
  draftOpening: string | null;
  draftClosing: string | null;
};

// Shared constructor/solver entry point for both live replies and manual
// dissertation observations. It runs the registered Mastra workflow but performs
// no persistence and never sends an email.
export async function constructNegotiationTurn(args: {
  carrier: Carrier;
  shipment: Shipment;
  condition: BayesianCondition;
  memory: FrozenCarrierMemory;
  competingQuotes: CompetingQuote[];
  carrierQuote: number;
  currentRoundEvidence: CurrentRoundEvidence;
  previousBayesianAudit?: BayesianAudit;
  round: number;
}): Promise<ConstructedNegotiationTurn | null> {
  const { carrier, shipment } = args;
  const settings =
    shipment.matchedCaseSnapshot?.communication ?? (await getSettings());
  const policy = prepareBayesianCondition(
    args.condition,
    args.memory,
    shipment.matchedCaseSnapshot?.negotiationConfig,
  );
  if (
    shipment.matchedCaseSnapshot &&
    (shipment.matchedCaseSnapshot.solverId !== policy.solverId ||
      (shipment.matchedCaseSnapshot.constructorId != null &&
        shipment.matchedCaseSnapshot.constructorId !== GAME_CONSTRUCTOR_ID))
  ) {
    return null;
  }
  const frozenShipment = shipment.matchedCaseSnapshot?.shipment;
  const marketSnapshot =
    shipment.matchedCaseSnapshot?.market ??
    manualMarketEstimateFromShipment(shipment);

  const run = await mastra.getWorkflow("negotiationWorkflow").createRun();
  const result = await run.start({
    inputData: {
      carrier: {
        id: carrier.id,
        name: carrier.name,
        contactName: carrier.contactName,
      },
      shipment: {
        origin: frozenShipment?.origin ?? shipment.origin,
        destination: frozenShipment?.destination ?? shipment.destination,
        weightKg: frozenShipment?.weightKg ?? shipment.weightKg,
        pickupDate: frozenShipment?.pickupDate ?? shipment.pickupDate,
        requiredMaxTransitDays:
          frozenShipment?.requiredMaxTransitDays ??
          shipment.requiredMaxTransitDays,
      },
      condition: policy.condition,
      evidenceReferenceAt:
        shipment.matchedCaseSnapshot?.capturedAt ?? new Date().toISOString(),
      // Communication context is intentionally identical across both Bayesian
      // arms; only the game constructor receives the ablated profile/history.
      communicationProfile: args.memory.semanticProfile,
      profile: policy.profile,
      history: policy.history,
      competingQuotes: args.competingQuotes,
      carrierQuote: args.carrierQuote,
      currentRoundEvidence: {
        ...args.currentRoundEvidence,
        currentQuote: args.carrierQuote,
      },
      ...(args.previousBayesianAudit
        ? { previousBayesianAudit: args.previousBayesianAudit }
        : {}),
      round: args.round,
      writingStyle: settings.writingStyle,
      signOffName: settings.signOffName,
      hasAlternative: args.competingQuotes.length > 0,
      memoryConfidenceOverride: policy.memoryConfidenceOverride,
      negotiationConfig: policy.negotiationConfig,
      ...(shipment.matchedCaseSnapshot
        ? { commercialSnapshot: shipment.matchedCaseSnapshot.commercial }
        : {}),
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

  return {
    marketEstimate: marketEstimate ?? null,
    gameParams: gameParams ?? null,
    decision,
    euTable,
    draftSubject,
    draftBody,
    draftOpening: ctx.draftOpening ?? null,
    draftClosing: ctx.draftClosing ?? null,
  };
}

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
  if (!shipment) return null;
  if (shipment.status === "booked" || shipment.status === "cancelled") return null;

  if (outreach.condition === "incumbent_baseline") return null;
  if (outreach.experimentalRunId) {
    const [experimentalRun] = await db
      .select({ status: experimentalRuns.status })
      .from(experimentalRuns)
      .where(eq(experimentalRuns.id, outreach.experimentalRunId))
      .limit(1);
    if (experimentalRun?.status !== "in_progress") return null;
  }

  const [carrier] = await db
    .select()
    .from(carriers)
    .where(eq(carriers.id, outreach.carrierId))
    .limit(1);
  if (!carrier) return null;

  const carrierQuote = Number(outreach.quotedAmount);
  if (!Number.isFinite(carrierQuote)) return null;
  const expectedCurrency =
    shipment.matchedCaseSnapshot?.market.currency ?? shipment.marketCurrency;
  if (
    expectedCurrency &&
    outreach.quotedCurrency &&
    outreach.quotedCurrency.toUpperCase() !== expectedCurrency.toUpperCase()
  ) {
    return null;
  }
  const frozenCarrier = shipment.matchedCaseSnapshot?.carriers.find(
    (entry) => entry.carrierId === carrier.id,
  );
  const previousRounds = await db
    .select({
      round: negotiationRounds.round,
      carrierQuote: negotiationRounds.carrierQuote,
      gameParams: negotiationRounds.gameParams,
      decision: negotiationRounds.decision,
      executedDecision: negotiationRounds.executedDecision,
      status: negotiationRounds.status,
    })
    .from(negotiationRounds)
    .where(eq(negotiationRounds.outreachId, outreachId))
    .orderBy(desc(negotiationRounds.round));
  const previousRound = previousRounds[0];
  const maxRounds =
    shipment.matchedCaseSnapshot?.negotiationConfig.maxRounds ??
    NEGOTIATION_CONFIG.maxRounds;
  if ((previousRound?.round ?? 0) >= maxRounds) {
    await closeCarrierOutreach(outreach.id, "expired");
    return null;
  }
  const round = (previousRound?.round ?? 0) + 1;
  const previousBayesianAudit = previousRound?.gameParams?.bayesian;
  const previousQuote = numberOrNull(previousRound?.carrierQuote ?? null);
  const priorTurns = previousRounds
    .map((item) => {
      const decision = ["approved", "executed", "sent"].includes(item.status)
        ? (item.executedDecision ?? item.decision)
        : null;
      return {
        round: item.round,
        carrierQuote: Number(item.carrierQuote),
        systemAction: decision?.action ?? null,
        systemRate: decision?.proposedRate ?? null,
      };
    })
    .filter((item) => Number.isFinite(item.carrierQuote))
    .sort((a, b) => a.round - b.round);
  const currentRoundEvidence =
    evidence == null
      ? createFallbackEvidence({
          carrierQuote,
          previousQuote,
          intent: outreach.intent === "quote" ? "quote" : "other",
          notes: outreach.replyNotes,
          transitDays: outreach.transitDays,
          priorTurns,
        })
      : { ...evidence, priorTurns };

  const [frozenOrLiveMemory, competingQuotes] = await Promise.all([
    frozenCarrier
      ? Promise.resolve({
          semanticProfile: frozenCarrier.semanticProfile,
          structuredHistory: frozenCarrier.structuredHistory,
        })
      : Promise.all([
          getCarrierMemory(carrier.id).catch(() => ({ workingMemory: "" })),
          loadStructuredCarrierHistory(carrier.id),
        ]).then(([memory, history]) => ({
          semanticProfile: memory.workingMemory ?? "",
          structuredHistory: history,
        })),
    getCompetingQuotes(
      {
        experimentalRunId: outreach.experimentalRunId,
        shipmentId: shipment.id,
      },
      carrier.id,
    ),
  ]);
  const constructed = await constructNegotiationTurn({
    carrier,
    shipment,
    condition: outreach.condition,
    memory: frozenOrLiveMemory,
    competingQuotes,
    carrierQuote,
    currentRoundEvidence,
    previousBayesianAudit,
    round,
  });
  if (!constructed) return null;

  // Game construction can involve model calls. Re-check terminal state before
  // persisting so a decline, timeout, or booking that happened meanwhile wins.
  const [currentOutreach] = await db
    .select({ outcome: carrierOutreach.negotiationOutcome })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.id, outreachId))
    .limit(1);
  const [currentShipment] = await db
    .select({ status: shipments.status })
    .from(shipments)
    .where(eq(shipments.id, shipment.id))
    .limit(1);
  if (
    !currentOutreach ||
    currentOutreach.outcome != null ||
    !currentShipment ||
    currentShipment.status === "booked" ||
    currentShipment.status === "cancelled"
  ) {
    return null;
  }
  if (outreach.experimentalRunId) {
    const [currentRun] = await db
      .select({ status: experimentalRuns.status })
      .from(experimentalRuns)
      .where(eq(experimentalRuns.id, outreach.experimentalRunId))
      .limit(1);
    if (currentRun?.status !== "in_progress") return null;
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
      condition: outreach.condition,
      round,
      carrierQuote: String(carrierQuote),
      marketEstimate: constructed.marketEstimate,
      gameParams: constructed.gameParams,
      decision: constructed.decision,
      euTable: constructed.euTable,
      draftSubject: constructed.draftSubject,
      draftBody: constructed.draftBody,
      draftOpening: constructed.draftOpening,
      draftClosing: constructed.draftClosing,
      status: "pending",
    })
    .returning({ id: negotiationRounds.id });

  return { roundId: row.id, action: constructed.decision.action };
}

function createFallbackEvidence(args: {
  carrierQuote: number;
  previousQuote: number | null;
  intent: CurrentRoundEvidence["intent"];
  notes: string | null;
  transitDays: number | null;
  priorTurns: CurrentRoundEvidence["priorTurns"];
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
    priorTurns: args.priorTurns,
  };
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
