import { asc, eq } from "drizzle-orm";

import { db } from "@/db";
import { experimentalRuns, shipments } from "@/db/schema";
import {
  buildEvaluationReport,
  type EvaluationCaseInput,
} from "@/lib/evaluation";

export async function loadEvaluationReport(shipmentId?: string) {
  const shipmentRows = shipmentId
    ? await db.select().from(shipments).where(eq(shipments.id, shipmentId))
    : await db.select().from(shipments).orderBy(asc(shipments.createdAt));

  if (shipmentRows.length === 0) return buildEvaluationReport([]);

  const shipmentIds = new Set(shipmentRows.map((shipment) => shipment.id));
  const runRows = await db
    .select()
    .from(experimentalRuns)
    .orderBy(asc(experimentalRuns.createdAt));

  const inputs: EvaluationCaseInput[] = shipmentRows.map((shipment) => ({
    id: shipment.id,
    origin: shipment.matchedCaseSnapshot?.shipment.origin ?? shipment.origin,
    destination:
      shipment.matchedCaseSnapshot?.shipment.destination ?? shipment.destination,
    currency:
      shipment.matchedCaseSnapshot?.market.currency ??
      shipment.marketCurrency ??
      "GBP",
    matched: shipment.matchedCaseSnapshot != null,
    runs: runRows
      .filter(
        (run) =>
          shipmentIds.has(run.shipmentId) && run.shipmentId === shipment.id,
      )
      .map((run) => ({
        condition: run.condition,
        status: run.status,
        outcome: run.resultOutcome,
        openingRate: numberOrNull(run.openingRate),
        finalRate: numberOrNull(run.finalRate),
        rounds: run.rounds,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        deliveryDurationDays: run.deliveryDurationDays,
      })),
  }));

  return buildEvaluationReport(inputs);
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
