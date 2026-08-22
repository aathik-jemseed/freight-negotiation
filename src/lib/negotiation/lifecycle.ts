import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carrierOutreach,
  carriers,
  experimentalRunResponses,
  experimentalRuns,
  negotiationRounds,
  outreachMessages,
  shipments,
} from "@/db/schema";
import type { NegotiationRound } from "@/db/schema";
import { reflectCarrierOutcome } from "@/lib/carrier-reflection";
import {
  completedOutcomeForHistory,
  summarizeResponseTimes,
} from "@/lib/negotiation/learning";
import {
  isTerminalOutreach,
  lastSentCounteroffer,
} from "@/lib/negotiation/lifecycle-rules";

export type ClosedOutreach = {
  shipmentId: string;
  carrierId: string;
  experimentalRunId: string | null;
  condition: (typeof carrierOutreach.$inferSelect)["condition"];
  changed: boolean;
};

export async function findLastSentCounterofferRate(
  outreachId: string,
): Promise<number | null> {
  const rounds = await db
    .select({
      status: negotiationRounds.status,
      decision: negotiationRounds.decision,
      executedDecision: negotiationRounds.executedDecision,
    })
    .from(negotiationRounds)
    .where(eq(negotiationRounds.outreachId, outreachId))
    .orderBy(asc(negotiationRounds.round));
  return lastSentCounteroffer(rounds);
}

export async function closeCarrierOutreach(
  outreachId: string,
  outcome: "rejected" | "expired",
): Promise<ClosedOutreach | null> {
  const [outreach] = await db
    .select({
      shipmentId: carrierOutreach.shipmentId,
      carrierId: carrierOutreach.carrierId,
      experimentalRunId: carrierOutreach.experimentalRunId,
      condition: carrierOutreach.condition,
      negotiationOutcome: carrierOutreach.negotiationOutcome,
    })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.id, outreachId))
    .limit(1);
  if (!outreach) return null;

  const changed = await db.transaction(async (tx) => {
    const [closed] = await tx
      .update(carrierOutreach)
      .set({ negotiationOutcome: outcome })
      .where(
        and(
          eq(carrierOutreach.id, outreachId),
          isNull(carrierOutreach.negotiationOutcome),
        ),
      )
      .returning({ id: carrierOutreach.id });
    if (!closed) return false;

    await tx
      .update(negotiationRounds)
      .set({ status: "superseded" })
      .where(
        and(
          eq(negotiationRounds.outreachId, outreachId),
          inArray(negotiationRounds.status, ["pending", "approved"]),
        ),
      );
    return true;
  });

  if (outreach.experimentalRunId) {
    await completeRunIfTerminal(
      outreach.experimentalRunId,
      outreach.shipmentId,
    );
  }

  return { ...outreach, changed };
}

export async function bookCarrierOutreach(
  outreachId: string,
  acceptedRate: number | null,
): Promise<ClosedOutreach | null> {
  const [context] = await db
    .select({
      outreach: carrierOutreach,
      shipment: shipments,
      carrier: carriers,
    })
    .from(carrierOutreach)
    .innerJoin(shipments, eq(carrierOutreach.shipmentId, shipments.id))
    .innerJoin(carriers, eq(carrierOutreach.carrierId, carriers.id))
    .where(eq(carrierOutreach.id, outreachId))
    .limit(1);
  if (!context || context.shipment.status === "cancelled") return null;

  const { outreach, shipment, carrier } = context;
  if (outreach.negotiationOutcome) {
    if (outreach.experimentalRunId) {
      await finalizeCompletedLiveRunLearning(outreach.experimentalRunId);
    }
    return {
      shipmentId: outreach.shipmentId,
      carrierId: outreach.carrierId,
      experimentalRunId: outreach.experimentalRunId,
      condition: outreach.condition,
      changed: false,
    };
  }

  const changed = await db.transaction(async (tx) => {
    const [booked] = await tx
      .update(carrierOutreach)
      .set({ negotiationOutcome: "agreed" })
      .where(
        and(
          eq(carrierOutreach.id, outreach.id),
          isNull(carrierOutreach.negotiationOutcome),
        ),
      )
      .returning({ id: carrierOutreach.id });
    if (!booked) return false;

    const runScope = outreach.experimentalRunId
      ? eq(carrierOutreach.experimentalRunId, outreach.experimentalRunId)
      : eq(carrierOutreach.shipmentId, shipment.id);
    const scopedOutreach = await tx
      .select({ id: carrierOutreach.id })
      .from(carrierOutreach)
      .where(runScope);
    const scopedIds = scopedOutreach.map((row) => row.id);

    await tx
      .update(carrierOutreach)
      .set({ negotiationOutcome: "expired", closedBecauseSelected: true })
      .where(
        and(
          runScope,
          ne(carrierOutreach.id, outreach.id),
          isNull(carrierOutreach.negotiationOutcome),
        ),
      );

    if (scopedIds.length > 0) {
      await tx
        .update(negotiationRounds)
        .set({ status: "superseded" })
        .where(
          and(
            inArray(negotiationRounds.outreachId, scopedIds),
            inArray(negotiationRounds.status, ["pending", "approved"]),
          ),
        );
    }

    const rounds = await tx
      .select()
      .from(negotiationRounds)
      .where(eq(negotiationRounds.outreachId, outreach.id))
      .orderBy(asc(negotiationRounds.round));
    const openingRate = firstCarrierQuote(rounds);
    const totalConcession =
      openingRate != null && acceptedRate != null
        ? openingRate - acceptedRate
        : null;
    const concessionPct =
      totalConcession != null && openingRate
        ? totalConcession / openingRate
        : null;
    if (outreach.experimentalRunId) {
      await tx
        .update(experimentalRuns)
        .set({
          status: "completed",
          resultCarrierId: carrier.id,
          resultOutcome: "agreed",
          openingRate: openingRate != null ? String(openingRate) : null,
          finalRate: acceptedRate != null ? String(acceptedRate) : null,
          totalConcession:
            totalConcession != null ? String(totalConcession) : null,
          concessionPct: concessionPct != null ? String(concessionPct) : null,
          rounds: rounds.length,
          completedAt: new Date(),
        })
        .where(eq(experimentalRuns.id, outreach.experimentalRunId));
    }

    return true;
  });

  if (changed) await refreshShipmentStatus(shipment.id);
  if (outreach.experimentalRunId) {
    await finalizeCompletedLiveRunLearning(outreach.experimentalRunId);
  }
  return {
    shipmentId: outreach.shipmentId,
    carrierId: outreach.carrierId,
    experimentalRunId: outreach.experimentalRunId,
    condition: outreach.condition,
    changed,
  };
}

export async function completeRunIfTerminal(
  experimentalRunId: string,
  shipmentId: string,
) {
  const outreach = await db
    .select({
      status: carrierOutreach.status,
      outcome: carrierOutreach.negotiationOutcome,
    })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId));
  if (
    outreach.length === 0 ||
    outreach.some((row) => !isTerminalOutreach(row)) ||
    outreach.some((row) => row.outcome === "agreed")
  ) {
    return;
  }

  const rounds = await db
    .select({ id: negotiationRounds.id })
    .from(negotiationRounds)
    .innerJoin(
      carrierOutreach,
      eq(negotiationRounds.outreachId, carrierOutreach.id),
    )
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId));
  const resultOutcome = outreach.every(
    (row) => row.status === "failed" || row.outcome === "expired",
  )
    ? "expired"
    : "rejected";
  const [completed] = await db
    .update(experimentalRuns)
    .set({
      status: "completed",
      resultOutcome,
      rounds: rounds.length,
      completedAt: new Date(),
    })
    .where(
      and(
        eq(experimentalRuns.id, experimentalRunId),
        eq(experimentalRuns.status, "in_progress"),
      ),
    )
    .returning({ id: experimentalRuns.id });
  if (completed) await refreshShipmentStatus(shipmentId);
  await finalizeCompletedLiveRunLearning(experimentalRunId);
}

export async function completeManualExperimentalRun(args: {
  runId: string;
  outcome: "agreed" | "rejected" | "expired";
  agreedRate: number | null;
  rounds: number;
}) {
  const [context] = await db
    .select({ run: experimentalRuns, shipment: shipments })
    .from(experimentalRuns)
    .innerJoin(shipments, eq(experimentalRuns.shipmentId, shipments.id))
    .where(eq(experimentalRuns.id, args.runId))
    .limit(1);
  if (!context) return;

  const responses = await db
    .select()
    .from(experimentalRunResponses)
    .where(eq(experimentalRunResponses.experimentalRunId, args.runId))
    .orderBy(asc(experimentalRunResponses.sequence));
  const quoteRates = responses
    .filter((response) => response.intent === "quote")
    .map((response) => numberOrNull(response.quotedRate))
    .filter((rate): rate is number => rate != null);
  const openingRate = numberOrNull(context.run.openingRate) ?? quoteRates[0] ?? null;
  const finalRate =
    args.outcome === "agreed" ? args.agreedRate : (quoteRates.at(-1) ?? null);
  const totalConcession =
    openingRate != null && finalRate != null ? openingRate - finalRate : null;
  const concessionPct =
    totalConcession != null && openingRate
      ? totalConcession / openingRate
      : null;
  const responseTimeSummary = summarizeResponseTimes(
    responses
      .filter((response) => response.intent !== "no_response")
      .map((response) => numberOrNull(response.responseLatencyMinutes)),
    responses.filter((response) => response.intent === "no_response").length,
  );

  await db
    .update(experimentalRuns)
    .set({
      status: "completed",
      resultOutcome: args.outcome,
      openingRate: openingRate == null ? null : String(openingRate),
      finalRate: finalRate == null ? null : String(finalRate),
      totalConcession:
        totalConcession == null ? null : String(totalConcession),
      concessionPct: concessionPct == null ? null : String(concessionPct),
      rounds: args.rounds,
      responseTimeSummary,
      completedAt: context.run.completedAt ?? new Date(),
    })
    .where(eq(experimentalRuns.id, args.runId));

  const carrierId = context.run.resultCarrierId;
  const historyEntry = carrierId
      ? completedOutcomeForHistory(context.run.condition, {
        lane: `${context.shipment.origin} → ${context.shipment.destination}`,
        currency:
          context.shipment.matchedCaseSnapshot?.market.currency ??
          context.shipment.marketCurrency,
        openingRate,
        finalRate,
        acceptedRate: args.outcome === "agreed" ? finalRate : null,
        totalConcession,
        concessionPct,
        rounds: args.rounds,
        terminalOutcome: args.outcome,
        responseTimeSummary,
        marketEvidenceUsed:
          context.shipment.matchedCaseSnapshot?.market.evidenceType ===
          "manual_portal",
        deliveryDurationDays: null,
        requiredMaxTransitDays:
          context.shipment.matchedCaseSnapshot?.shipment.requiredMaxTransitDays ??
          context.shipment.requiredMaxTransitDays,
        deliveryOnTime: null,
        serviceCancelled: null,
        claimOrServiceFailure: null,
        unexpectedSurchargeAmount: null,
      })
    : null;

  if (carrierId && historyEntry) {
    const [stored] = await db
      .insert(carrierNegotiationOutcomes)
      .values({
        experimentalRunId: args.runId,
        carrierId,
        ...historyValues(historyEntry),
      })
      .onConflictDoUpdate({
        target: [
          carrierNegotiationOutcomes.experimentalRunId,
          carrierNegotiationOutcomes.carrierId,
        ],
        set: historyValues(historyEntry),
      })
      .returning({ id: carrierNegotiationOutcomes.id });
    if (stored) await reflectCarrierOutcome(stored.id, "negotiation");
  }

  await refreshShipmentStatus(context.shipment.id);
}

// Reconciles prototype data created before terminal learning was added and gives
// user-triggered retries a small synchronous recovery path without background jobs.
export async function ensureCompletedRunLearning(experimentalRunId: string) {
  const [run] = await db
    .select()
    .from(experimentalRuns)
    .where(eq(experimentalRuns.id, experimentalRunId))
    .limit(1);
  if (
    !run ||
    run.status !== "completed" ||
    run.condition !== "full_memory" ||
    !run.resultOutcome
  ) {
    return;
  }

  const [outreach] = await db
    .select({ id: carrierOutreach.id })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId))
    .limit(1);
  if (outreach) {
    await finalizeCompletedLiveRunLearning(experimentalRunId);
    return;
  }

  await completeManualExperimentalRun({
    runId: experimentalRunId,
    outcome: run.resultOutcome,
    agreedRate:
      run.resultOutcome === "agreed" ? numberOrNull(run.finalRate) : null,
    rounds: run.rounds ?? 0,
  });
}

async function finalizeCompletedLiveRunLearning(experimentalRunId: string) {
  const [context] = await db
    .select({ run: experimentalRuns, shipment: shipments })
    .from(experimentalRuns)
    .innerJoin(shipments, eq(experimentalRuns.shipmentId, shipments.id))
    .where(eq(experimentalRuns.id, experimentalRunId))
    .limit(1);
  if (!context || context.run.status !== "completed") return;

  const outreachRows = await db
    .select()
    .from(carrierOutreach)
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId));
  const roundRows = await db
    .select({
      outreachId: negotiationRounds.outreachId,
      carrierQuote: negotiationRounds.carrierQuote,
      marketEstimate: negotiationRounds.marketEstimate,
    })
    .from(negotiationRounds)
    .innerJoin(
      carrierOutreach,
      eq(negotiationRounds.outreachId, carrierOutreach.id),
    )
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId))
    .orderBy(asc(negotiationRounds.round));
  const messageRows = await db
    .select({
      outreachId: outreachMessages.outreachId,
      direction: outreachMessages.direction,
      createdAt: outreachMessages.createdAt,
    })
    .from(outreachMessages)
    .innerJoin(
      carrierOutreach,
      eq(outreachMessages.outreachId, carrierOutreach.id),
    )
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId))
    .orderBy(asc(outreachMessages.createdAt));

  const allLatencies: number[] = [];
  let allNonResponses = 0;
  for (const outreach of outreachRows) {
    const observations = liveResponseObservations(
      messageRows.filter((message) => message.outreachId === outreach.id),
      outreach.negotiationOutcome,
      outreach.status,
      outreach.closedBecauseSelected,
    );
    allLatencies.push(...observations.latencies);
    allNonResponses += observations.nonResponseCount;
  }
  await db
    .update(experimentalRuns)
    .set({
      responseTimeSummary: summarizeResponseTimes(
        allLatencies,
        allNonResponses,
      ),
    })
    .where(eq(experimentalRuns.id, experimentalRunId));

  const reflectionIds: string[] = [];
  for (const outreach of outreachRows) {
    if (!outreach.negotiationOutcome) continue;
    const rounds = roundRows.filter((row) => row.outreachId === outreach.id);
    const openingRate = firstCarrierQuote(rounds);
    const lastQuote = lastCarrierQuote(rounds);
    const acceptedRate =
      outreach.negotiationOutcome === "agreed"
        ? numberOrNull(context.run.finalRate)
        : null;
    const finalRate = acceptedRate ?? lastQuote;
    const totalConcession =
      openingRate != null && finalRate != null ? openingRate - finalRate : null;
    const concessionPct =
      totalConcession != null && openingRate
        ? totalConcession / openingRate
        : null;
    const observations = liveResponseObservations(
      messageRows.filter((message) => message.outreachId === outreach.id),
      outreach.negotiationOutcome,
      outreach.status,
      outreach.closedBecauseSelected,
    );
    const responseTimeSummary = summarizeResponseTimes(
      observations.latencies,
      observations.nonResponseCount,
    );
    const historyEntry = completedOutcomeForHistory(context.run.condition, {
      lane: `${context.shipment.origin} → ${context.shipment.destination}`,
      currency:
        rounds.find((round) => round.marketEstimate)?.marketEstimate?.currency ??
        context.shipment.matchedCaseSnapshot?.market.currency ??
        context.shipment.marketCurrency,
      openingRate,
      finalRate,
      acceptedRate,
      totalConcession,
      concessionPct,
      rounds: rounds.length,
      terminalOutcome: outreach.negotiationOutcome,
      responseTimeSummary,
      marketEvidenceUsed: rounds.some(
        (round) => round.marketEstimate?.evidenceType === "manual_portal",
      ),
      deliveryDurationDays: null,
      requiredMaxTransitDays:
        context.shipment.matchedCaseSnapshot?.shipment.requiredMaxTransitDays ??
        context.shipment.requiredMaxTransitDays,
      deliveryOnTime: null,
      serviceCancelled: null,
      claimOrServiceFailure: null,
      unexpectedSurchargeAmount: null,
    });
    if (!historyEntry) continue;

    const [stored] = await db
      .insert(carrierNegotiationOutcomes)
      .values({
        experimentalRunId,
        outreachId: outreach.id,
        carrierId: outreach.carrierId,
        ...historyValues(historyEntry),
      })
      .onConflictDoUpdate({
        target: carrierNegotiationOutcomes.outreachId,
        set: {
          experimentalRunId,
          ...historyValues(historyEntry),
        },
      })
      .returning({ id: carrierNegotiationOutcomes.id });
    if (stored) reflectionIds.push(stored.id);
  }

  for (const outcomeId of reflectionIds) {
    await reflectCarrierOutcome(outcomeId, "negotiation");
  }
}

function historyValues(entry: NonNullable<ReturnType<typeof completedOutcomeForHistory>>) {
  return {
    lane: entry.lane,
    currency: entry.currency,
    openingRate: entry.openingRate == null ? null : String(entry.openingRate),
    finalRate: entry.finalRate == null ? null : String(entry.finalRate),
    acceptedRate:
      entry.acceptedRate == null ? null : String(entry.acceptedRate),
    totalConcession:
      entry.totalConcession == null ? null : String(entry.totalConcession),
    concessionPct:
      entry.concessionPct == null ? null : String(entry.concessionPct),
    rounds: entry.rounds,
    terminalOutcome: entry.terminalOutcome,
    responseTimeSummary: entry.responseTimeSummary,
    marketEvidenceUsed: entry.marketEvidenceUsed,
    requiredMaxTransitDays: entry.requiredMaxTransitDays,
  };
}

function liveResponseObservations(
  messages: Array<{
    direction: "outbound" | "inbound";
    createdAt: Date;
  }>,
  outcome: "agreed" | "rejected" | "expired" | null,
  status: "sent" | "replied" | "failed",
  closedBecauseSelected: boolean,
) {
  const latencies: number[] = [];
  let awaitingResponseSince: Date | null = null;
  for (const message of messages) {
    if (message.direction === "outbound") {
      awaitingResponseSince = message.createdAt;
    } else if (awaitingResponseSince) {
      latencies.push(
        Math.max(
          0,
          (message.createdAt.getTime() - awaitingResponseSince.getTime()) /
            60_000,
        ),
      );
      awaitingResponseSince = null;
    }
  }
  return {
    latencies,
    nonResponseCount:
      awaitingResponseSince &&
      outcome === "expired" &&
      status !== "failed" &&
      !closedBecauseSelected
        ? 1
        : 0,
  };
}

async function refreshShipmentStatus(shipmentId: string) {
  const runs = await db
    .select({
      condition: experimentalRuns.condition,
      status: experimentalRuns.status,
      outcome: experimentalRuns.resultOutcome,
    })
    .from(experimentalRuns)
    .where(eq(experimentalRuns.shipmentId, shipmentId));
  const bayesianRuns = runs.filter(
    (run) => run.condition !== "incumbent_baseline",
  );
  const allComplete =
    bayesianRuns.length === 2 &&
    bayesianRuns.every((run) => run.status === "completed");
  const status = allComplete
    ? runs.some((run) => run.outcome === "agreed")
      ? "booked"
      : "cancelled"
    : "negotiating";
  await db.update(shipments).set({ status }).where(eq(shipments.id, shipmentId));
}

function firstCarrierQuote(
  rounds: Array<Pick<NegotiationRound, "carrierQuote">>,
): number | null {
  for (const round of rounds) {
    if (round.carrierQuote != null) return Number(round.carrierQuote);
  }
  return null;
}

function lastCarrierQuote(
  rounds: Array<Pick<NegotiationRound, "carrierQuote">>,
): number | null {
  for (let index = rounds.length - 1; index >= 0; index -= 1) {
    const quote = rounds[index].carrierQuote;
    if (quote != null) return Number(quote);
  }
  return null;
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
