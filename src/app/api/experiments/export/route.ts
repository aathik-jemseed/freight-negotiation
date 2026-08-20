import { asc, eq } from "drizzle-orm";

import { db } from "@/db";
import { carriers, experimentalRuns, shipments } from "@/db/schema";
import { ensureExperimentalRuns } from "@/lib/experiments";
import { EXPERIMENTAL_CONDITIONS } from "@/lib/negotiation/types";

export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const shipmentId = new URL(request.url).searchParams.get("shipmentId");
  if (shipmentId && !UUID_RE.test(shipmentId)) {
    return new Response("Invalid shipment id", { status: 400 });
  }

  const cases = shipmentId
    ? await db.select().from(shipments).where(eq(shipments.id, shipmentId))
    : await db.select().from(shipments).orderBy(asc(shipments.createdAt));
  await Promise.all(cases.map((shipment) => ensureExperimentalRuns(shipment)));

  const rows = await db
    .select({
      run: experimentalRuns,
      shipment: shipments,
      carrierName: carriers.name,
    })
    .from(experimentalRuns)
    .innerJoin(shipments, eq(experimentalRuns.shipmentId, shipments.id))
    .leftJoin(carriers, eq(experimentalRuns.resultCarrierId, carriers.id));
  const selected = rows
    .filter((row) => !shipmentId || row.shipment.id === shipmentId)
    .sort((a, b) => {
      const caseOrder = a.shipment.createdAt.getTime() - b.shipment.createdAt.getTime();
      return caseOrder ||
        EXPERIMENTAL_CONDITIONS.indexOf(a.run.condition) -
          EXPERIMENTAL_CONDITIONS.indexOf(b.run.condition);
    });
  const baselineByShipment = new Map(
    selected
      .filter((row) => row.run.condition === "incumbent_baseline")
      .map((row) => [row.shipment.id, numberOrNull(row.run.finalRate)]),
  );

  const headers = [
    "shipment_id",
    "condition",
    "run_status",
    "origin",
    "destination",
    "weight_kg",
    "pickup_date",
    "required_max_transit_days",
    "market_low_rate",
    "market_midpoint",
    "market_high_rate",
    "market_currency",
    "market_source",
    "market_observed_at",
    "inputs_frozen_at",
    "solver_id",
    "candidate_count",
    "max_rounds",
    "lambda_cancel",
    "lambda_delay",
    "round_cost",
    "result_outcome",
    "result_carrier",
    "opening_rate",
    "final_rate",
    "rounds",
    "started_at",
    "completed_at",
    "absolute_saving_vs_incumbent",
    "relative_saving_vs_incumbent",
    "notes",
  ];
  const body = selected.map(({ run, shipment, carrierName }) => {
    const baseline = baselineByShipment.get(shipment.id) ?? null;
    const finalRate = numberOrNull(run.finalRate);
    const absoluteSaving =
      run.condition !== "incumbent_baseline" &&
      baseline != null &&
      finalRate != null
        ? baseline - finalRate
        : null;
    const relativeSaving =
      absoluteSaving != null && baseline ? absoluteSaving / baseline : null;
    const snapshot = shipment.matchedCaseSnapshot;

    return [
      shipment.id,
      run.condition,
      run.status,
      snapshot?.shipment.origin ?? shipment.origin,
      snapshot?.shipment.destination ?? shipment.destination,
      snapshot?.shipment.weightKg ?? shipment.weightKg,
      snapshot?.shipment.pickupDate ?? shipment.pickupDate,
      snapshot?.shipment.requiredMaxTransitDays ??
        shipment.requiredMaxTransitDays,
      snapshot?.market.low ?? shipment.marketLowRate,
      snapshot?.market.mid ?? shipment.marketMidpoint,
      snapshot?.market.high ?? shipment.marketHighRate,
      snapshot?.market.currency ?? shipment.marketCurrency,
      snapshot?.market.source ?? shipment.marketSource,
      snapshot?.market.observedAt ?? shipment.marketObservedAt?.toISOString(),
      shipment.inputsFrozenAt?.toISOString(),
      snapshot?.solverId,
      snapshot?.negotiationConfig.candidateCount,
      snapshot?.negotiationConfig.maxRounds,
      snapshot?.negotiationConfig.lambdaCancel,
      snapshot?.negotiationConfig.lambdaDelay,
      snapshot?.negotiationConfig.roundCost,
      run.resultOutcome,
      carrierName,
      run.openingRate,
      run.finalRate,
      run.rounds,
      run.startedAt?.toISOString(),
      run.completedAt?.toISOString(),
      absoluteSaving,
      relativeSaving,
      run.notes,
    ];
  });
  const csv = [headers, ...body]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${shipmentId ? `matched-case-${shipmentId}` : "freight-experiments"}.csv"`,
    },
  });
}

function csvCell(value: unknown): string {
  if (value == null) return "";
  let text = String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
