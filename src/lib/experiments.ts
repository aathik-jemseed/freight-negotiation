import { and, desc, eq } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  experimentalRuns,
  type Shipment,
} from "@/db/schema";
import { EXPERIMENTAL_CONDITIONS } from "@/lib/negotiation/types";

export function newExperimentalRuns(
  shipmentId: string,
  incumbentRate: string | null,
  incumbentNotes: string | null,
) {
  return EXPERIMENTAL_CONDITIONS.map((condition) => ({
    shipmentId,
    condition,
    status:
      condition === "incumbent_baseline" && incumbentRate != null
        ? ("completed" as const)
        : ("not_started" as const),
    resultOutcome:
      condition === "incumbent_baseline" && incumbentRate != null
        ? ("agreed" as const)
        : null,
    finalRate: condition === "incumbent_baseline" ? incumbentRate : null,
    notes: condition === "incumbent_baseline" ? incumbentNotes : null,
    completedAt:
      condition === "incumbent_baseline" && incumbentRate != null
        ? new Date()
        : null,
  }));
}

// Backfills the three fixed rows for shipments created before conditions were
// introduced, then keeps the manually entered company result in its baseline row.
export async function ensureExperimentalRuns(shipment: Shipment) {
  await db
    .insert(experimentalRuns)
    .values(
      newExperimentalRuns(
        shipment.id,
        shipment.incumbentCompanyFinalRate,
        shipment.incumbentOutcomeNotes,
      ),
    )
    .onConflictDoNothing();

  await syncIncumbentBaseline(shipment);

  return db
    .select()
    .from(experimentalRuns)
    .where(eq(experimentalRuns.shipmentId, shipment.id));
}

export async function syncIncumbentBaseline(shipment: Shipment) {
  const hasResult = shipment.incumbentCompanyFinalRate != null;
  const [current] = await db
    .select({ completedAt: experimentalRuns.completedAt })
    .from(experimentalRuns)
    .where(
      and(
        eq(experimentalRuns.shipmentId, shipment.id),
        eq(experimentalRuns.condition, "incumbent_baseline"),
      ),
    )
    .limit(1);
  await db
    .update(experimentalRuns)
    .set({
      status: hasResult ? "completed" : "not_started",
      resultOutcome: hasResult ? "agreed" : null,
      finalRate: shipment.incumbentCompanyFinalRate,
      notes: shipment.incumbentOutcomeNotes,
      completedAt: hasResult ? (current?.completedAt ?? new Date()) : null,
    })
    .where(
      and(
        eq(experimentalRuns.shipmentId, shipment.id),
        eq(experimentalRuns.condition, "incumbent_baseline"),
      ),
    );
}

export async function loadStructuredCarrierHistory(carrierId: string) {
  const rows = await db
    .select()
    .from(carrierNegotiationOutcomes)
    .where(eq(carrierNegotiationOutcomes.carrierId, carrierId))
    .orderBy(desc(carrierNegotiationOutcomes.createdAt));

  return rows.map((row) => ({
    observedAt: row.createdAt.toISOString(),
    lane: row.lane,
    currency: row.currency,
    openingRate: row.openingRate != null ? Number(row.openingRate) : null,
    finalRate: row.finalRate != null ? Number(row.finalRate) : null,
    acceptedRate: row.acceptedRate != null ? Number(row.acceptedRate) : null,
    totalConcession:
      row.totalConcession != null ? Number(row.totalConcession) : null,
    concessionPct:
      row.concessionPct != null ? Number(row.concessionPct) : null,
    rounds: row.rounds,
    terminalOutcome: row.terminalOutcome ?? "agreed",
    responseTimeSummary: row.responseTimeSummary ?? {
      sampleCount: 0,
      averageMinutes: null,
      minimumMinutes: null,
      maximumMinutes: null,
      nonResponseCount: 0,
    },
    marketEvidenceUsed: row.marketEvidenceUsed,
    deliveryDurationDays: row.deliveryDurationDays,
    requiredMaxTransitDays: row.requiredMaxTransitDays,
    deliveryOnTime: row.deliveryOnTime,
    serviceCancelled: row.serviceCancelled,
    claimOrServiceFailure: row.claimOrServiceFailure,
    unexpectedSurchargeAmount:
      row.unexpectedSurchargeAmount != null
        ? Number(row.unexpectedSurchargeAmount)
        : null,
  }));
}
