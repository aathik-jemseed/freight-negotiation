import { eq } from "drizzle-orm";

import { db } from "@/db";
import { carriers, experimentalRuns, shipments } from "@/db/schema";
import { loadEvaluationReport } from "@/lib/evaluation-data";
import { EXPERIMENTAL_CONDITIONS } from "@/lib/negotiation/types";

export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const shipmentId = new URL(request.url).searchParams.get("shipmentId");
  if (shipmentId && !UUID_RE.test(shipmentId)) {
    return new Response("Invalid shipment id", { status: 400 });
  }

  const report = await loadEvaluationReport(shipmentId ?? undefined);
  const evaluatedByShipment = new Map(
    report.cases.map((evaluatedCase) => [evaluatedCase.id, evaluatedCase]),
  );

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
    .filter(
      (row) =>
        (!shipmentId || row.shipment.id === shipmentId) &&
        evaluatedByShipment.has(row.shipment.id),
    )
    .sort((a, b) => {
      const caseOrder = a.shipment.createdAt.getTime() - b.shipment.createdAt.getTime();
      return caseOrder ||
        EXPERIMENTAL_CONDITIONS.indexOf(a.run.condition) -
          EXPERIMENTAL_CONDITIONS.indexOf(b.run.condition);
    });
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
    "concession_amount",
    "concession_percentage",
    "agreement",
    "opening_to_final_carrier_concession",
    "opening_to_final_carrier_concession_relative",
    "rounds",
    "started_at",
    "completed_at",
    "elapsed_minutes",
    "response_sample_count",
    "average_response_minutes",
    "minimum_response_minutes",
    "maximum_response_minutes",
    "non_response_count",
    "delivery_duration_days",
    "delivery_on_time",
    "service_cancelled",
    "claim_or_service_failure",
    "unexpected_surcharge_amount",
    "service_outcome_notes",
    "service_outcome_recorded_at",
    "incumbent_final_rate",
    "no_memory_final_rate",
    "full_memory_final_rate",
    "absolute_saving_vs_incumbent",
    "relative_saving_vs_incumbent",
    "full_memory_improvement_vs_no_memory",
    "notes",
  ];
  const body = selected.map(({ run, shipment, carrierName }) => {
    const evaluatedCase = evaluatedByShipment.get(shipment.id)!;
    const metrics = evaluatedCase.runs.find(
      (candidate) => candidate.condition === run.condition,
    )!;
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
      run.totalConcession,
      run.concessionPct,
      metrics.agreement,
      metrics.openingConcession,
      metrics.openingConcessionRelative,
      run.rounds,
      run.startedAt?.toISOString(),
      run.completedAt?.toISOString(),
      metrics.elapsedMinutes,
      run.responseTimeSummary?.sampleCount,
      run.responseTimeSummary?.averageMinutes,
      run.responseTimeSummary?.minimumMinutes,
      run.responseTimeSummary?.maximumMinutes,
      run.responseTimeSummary?.nonResponseCount,
      metrics.deliveryDurationDays,
      run.deliveryOnTime,
      run.serviceCancelled,
      run.claimOrServiceFailure,
      run.unexpectedSurchargeAmount,
      run.serviceOutcomeNotes,
      run.serviceOutcomeRecordedAt?.toISOString(),
      evaluatedCase.incumbentFinalRate,
      evaluatedCase.noMemoryFinalRate,
      evaluatedCase.fullMemoryFinalRate,
      metrics.absoluteSavingVsIncumbent,
      metrics.relativeSavingVsIncumbent,
      evaluatedCase.fullMemoryImprovementVsNoMemory,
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
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  let text = String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
