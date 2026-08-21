import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carrierOutreach,
  carriers,
  experimentalRuns,
  negotiationRounds,
  shipments,
} from "@/db/schema";
import type { NegotiationRound } from "@/db/schema";
import { mayUpdatePersistentCarrierMemory } from "@/lib/negotiation/experiment";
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

  if (changed && outreach.experimentalRunId) {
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
      .set({ negotiationOutcome: "expired" })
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
    const marketEvidenceUsed = rounds.some(
      (round) => round.marketEstimate?.evidenceType === "manual_portal",
    );

    if (outreach.experimentalRunId) {
      await tx
        .update(experimentalRuns)
        .set({
          status: "completed",
          resultCarrierId: carrier.id,
          resultOutcome: "agreed",
          openingRate: openingRate != null ? String(openingRate) : null,
          finalRate: acceptedRate != null ? String(acceptedRate) : null,
          rounds: rounds.length,
          completedAt: new Date(),
        })
        .where(eq(experimentalRuns.id, outreach.experimentalRunId));
    }

    if (mayUpdatePersistentCarrierMemory(outreach.condition)) {
      await tx.insert(carrierNegotiationOutcomes).values({
        carrierId: carrier.id,
        outreachId: outreach.id,
        lane: `${shipment.origin} → ${shipment.destination}`,
        openingRate: openingRate != null ? String(openingRate) : null,
        acceptedRate: acceptedRate != null ? String(acceptedRate) : null,
        totalConcession: totalConcession != null ? String(totalConcession) : null,
        concessionPct: concessionPct != null ? String(concessionPct) : null,
        rounds: rounds.length,
        marketEvidenceUsed,
        pickupOnTime: null,
      });
    }
    return true;
  });

  if (changed) await refreshShipmentStatus(shipment.id);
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
    ? bayesianRuns.some((run) => run.outcome === "agreed")
      ? "booked"
      : "cancelled"
    : "negotiating";
  await db.update(shipments).set({ status }).where(eq(shipments.id, shipmentId));
}

function firstCarrierQuote(rounds: NegotiationRound[]): number | null {
  for (const round of rounds) {
    if (round.carrierQuote != null) return Number(round.carrierQuote);
  }
  return null;
}
