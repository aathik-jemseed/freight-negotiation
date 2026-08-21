import { eq } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierOutreach,
  carriers,
  experimentalRunResponses,
  experimentalRuns,
  negotiationRounds,
  shipments,
} from "@/db/schema";
import { loadEvaluationReport } from "@/lib/evaluation-data";
import { EXPERIMENTAL_CONDITIONS } from "@/lib/negotiation/types";

export const runtime = "nodejs";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const searchParams = new URL(request.url).searchParams;
  const shipmentId = searchParams.get("shipmentId");
  if (shipmentId && !UUID_RE.test(shipmentId)) {
    return new Response("Invalid shipment id", { status: 400 });
  }
  if (searchParams.get("dataset") === "decisions") {
    return exportDecisionAudit(shipmentId);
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
    "execution_mode",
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
    "constructor_id",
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
      run.executionMode,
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
      snapshot?.constructorId,
      snapshot?.negotiationConfig.candidateCount,
      snapshot?.negotiationConfig.maxRounds,
      snapshot?.negotiationConfig.lambdaCancel,
      snapshot?.negotiationConfig.lambdaDelay,
      snapshot?.negotiationConfig.roundCost,
      run.resultOutcome,
      carrierName,
      run.openingRate,
      metrics.finalRate,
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

async function exportDecisionAudit(shipmentId: string | null) {
  const manual = await db
    .select({
      id: experimentalRunResponses.id,
      shipmentId: experimentalRuns.shipmentId,
      runId: experimentalRuns.id,
      condition: experimentalRuns.condition,
      carrierId: experimentalRuns.resultCarrierId,
      carrierName: carriers.name,
      sequence: experimentalRunResponses.sequence,
      round: experimentalRunResponses.negotiationRound,
      carrierQuote: experimentalRunResponses.quotedRate,
      marketEstimate: experimentalRunResponses.marketEstimate,
      gameParams: experimentalRunResponses.gameParams,
      decision: experimentalRunResponses.decision,
      euTable: experimentalRunResponses.euTable,
      executedDecision: experimentalRunResponses.executedDecision,
      wasOverridden: experimentalRunResponses.wasOverridden,
      editedRate: experimentalRunResponses.editedRate,
      decisionStatus: experimentalRunResponses.decisionStatus,
      snapshot: shipments.matchedCaseSnapshot,
      createdAt: experimentalRunResponses.createdAt,
    })
    .from(experimentalRunResponses)
    .innerJoin(
      experimentalRuns,
      eq(experimentalRunResponses.experimentalRunId, experimentalRuns.id),
    )
    .innerJoin(shipments, eq(experimentalRuns.shipmentId, shipments.id))
    .leftJoin(carriers, eq(experimentalRuns.resultCarrierId, carriers.id));
  const live = await db
    .select({
      id: negotiationRounds.id,
      shipmentId: carrierOutreach.shipmentId,
      runId: carrierOutreach.experimentalRunId,
      condition: negotiationRounds.condition,
      carrierId: carrierOutreach.carrierId,
      carrierName: carriers.name,
      round: negotiationRounds.round,
      carrierQuote: negotiationRounds.carrierQuote,
      marketEstimate: negotiationRounds.marketEstimate,
      gameParams: negotiationRounds.gameParams,
      decision: negotiationRounds.decision,
      euTable: negotiationRounds.euTable,
      executedDecision: negotiationRounds.executedDecision,
      wasOverridden: negotiationRounds.wasOverridden,
      editedRate: negotiationRounds.editedRate,
      decisionStatus: negotiationRounds.status,
      snapshot: shipments.matchedCaseSnapshot,
      createdAt: negotiationRounds.createdAt,
    })
    .from(negotiationRounds)
    .innerJoin(
      carrierOutreach,
      eq(negotiationRounds.outreachId, carrierOutreach.id),
    )
    .innerJoin(shipments, eq(carrierOutreach.shipmentId, shipments.id))
    .innerJoin(carriers, eq(carrierOutreach.carrierId, carriers.id));
  const rows = [
    ...manual
      .filter((row) => row.decision != null)
      .map((row) => ({ ...row, mode: "manual", sequence: row.sequence })),
    ...live.map((row) => ({ ...row, mode: "live", sequence: row.round })),
  ]
    .filter((row) => !shipmentId || row.shipmentId === shipmentId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const headers = [
    "decision_id",
    "shipment_id",
    "run_id",
    "condition",
    "mode",
    "carrier_id",
    "carrier_name",
    "sequence",
    "round",
    "created_at",
    "audit_version",
    "solver_id",
    "constructor_id",
    "evaluated_at",
    "carrier_quote",
    "round_evidence",
    "memory_evidence",
    "market_evidence",
    "carrier_prior",
    "market_prior",
    "confidence_weight",
    "pooled_belief",
    "previous_posterior",
    "observation_likelihood",
    "current_posterior",
    "type_conditioned_acceptance",
    "marginalized_acceptance",
    "utility_components",
    "authorized_limits",
    "selected_action",
    "selected_rate",
    "decision_confidence",
    "rationale",
    "approval_status",
    "was_overridden",
    "edited_rate",
    "executed_action",
    "executed_rate",
  ];
  const body = rows.map((row) => {
    const bayesian = row.gameParams?.bayesian;
    const frozenCarrier = row.snapshot?.carriers.find(
      (carrier) => carrier.carrierId === row.carrierId,
    );
    const memoryEvidence =
      row.condition === "full_memory"
        ? {
            semanticProfile: frozenCarrier?.semanticProfile ?? "",
            structuredHistory: frozenCarrier?.structuredHistory ?? [],
          }
        : { semanticProfile: "", structuredHistory: [] };
    const limits = {
      maxRate: row.decision?.maxRate ?? null,
      targetRate: row.snapshot?.commercial.targetRate ?? null,
      customerRevenue: row.snapshot?.commercial.customerRevenue ?? null,
      maxRounds: row.snapshot?.negotiationConfig.maxRounds ?? null,
      deadline: row.snapshot?.commercial.deadline ?? null,
    };
    return [
      row.id,
      row.shipmentId,
      row.runId,
      row.condition,
      row.mode,
      row.carrierId,
      row.carrierName,
      row.sequence,
      row.round,
      row.createdAt.toISOString(),
      row.executedDecision == null &&
      (row.decisionStatus === "approved" || row.decisionStatus === "sent")
        ? "legacy_pre_immutable"
        : "immutable_recommendation_v1",
      row.snapshot?.solverId,
      row.snapshot?.constructorId,
      row.gameParams?.evaluatedAt,
      row.carrierQuote,
      bayesian?.evidence,
      memoryEvidence,
      row.marketEstimate,
      bayesian?.carrierPrior,
      bayesian?.marketPrior,
      bayesian?.memoryConfidenceWeight,
      bayesian?.pooledInitialBelief,
      bayesian?.previousPosterior,
      bayesian?.observationLikelihoods,
      bayesian?.currentPosterior,
      bayesian?.typeConditionedAcceptanceProbabilities,
      bayesian?.marginalizedAcceptanceProbabilities,
      row.euTable,
      limits,
      row.decision?.action,
      row.decision?.proposedRate,
      row.decision?.confidence,
      row.decision?.reason,
      row.decisionStatus,
      row.wasOverridden,
      row.editedRate,
      row.executedDecision?.action,
      row.executedDecision?.proposedRate,
    ];
  });
  const csv = [headers, ...body]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${shipmentId ? `decision-audit-${shipmentId}` : "freight-decision-audit"}.csv"`,
    },
  });
}

function csvCell(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  let text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
