"use server";

import { and, asc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carriers,
  experimentalRunResponses,
  experimentalRuns,
  shipments,
} from "@/db/schema";
import { reflectCarrierOutcome } from "@/lib/carrier-reflection";
import { ensureExperimentalRuns } from "@/lib/experiments";
import { executionModeMatches } from "@/lib/negotiation/experiment";
import {
  applyHumanRateEdit,
  buildManualRoundEvidence,
  lastApprovedSystemOffer,
  terminalOutcomeForApprovedDecision,
  terminalOutcomeForCarrierResponse,
} from "@/lib/negotiation/manual-experiment";
import {
  completeManualExperimentalRun,
  ensureCompletedRunLearning,
} from "@/lib/negotiation/lifecycle";
import { constructNegotiationTurn } from "@/lib/negotiation/run";
import type { BayesianCondition } from "@/lib/negotiation/types";
import { freezeMatchedCaseForManualRun } from "./actions";

const bayesianConditionSchema = z.enum([
  "bayesian_no_memory",
  "full_memory",
]);

const startRunSchema = z.object({
  shipmentId: z.uuid(),
  condition: bayesianConditionSchema,
  carrierId: z.uuid(),
});

const responseSchema = z.object({
  intent: z.enum(["quote", "accept", "decline", "no_response"]),
  quotedRate: z.number().positive().nullable(),
  currency: z.string().trim().min(3).max(3).nullable(),
  transitDays: z.number().int().positive().nullable(),
  responseLatencyMinutes: z.number().nonnegative(),
  notes: z.string().trim().max(2000).nullable(),
});

const approvalSchema = z.object({
  editedRate: z.number().positive().optional(),
});

const outcomeMetricsSchema = z.object({
  deliveryDurationDays: z.number().int().positive().nullable(),
  deliveryOnTime: z.boolean().nullable(),
  serviceCancelled: z.boolean(),
  claimOrServiceFailure: z.boolean(),
  unexpectedSurchargeAmount: z.number().nonnegative().nullable(),
  serviceOutcomeNotes: z.string().trim().max(2000).nullable(),
  openingRate: z.number().positive().nullable().optional(),
  rounds: z.number().int().nonnegative().nullable().optional(),
  elapsedMinutes: z.number().nonnegative().nullable().optional(),
});

export async function updateExperimentalOutcomeMetrics(
  experimentalRunId: string,
  input: unknown,
) {
  if (!z.uuid().safeParse(experimentalRunId).success) {
    return { error: "Invalid experimental run" };
  }
  const parsed = outcomeMetricsSchema.safeParse(input);
  if (!parsed.success) return { error: "Enter valid outcome measures" };

  const [run] = await db
    .select({
      shipmentId: experimentalRuns.shipmentId,
      condition: experimentalRuns.condition,
      status: experimentalRuns.status,
      outcome: experimentalRuns.resultOutcome,
      resultCarrierId: experimentalRuns.resultCarrierId,
      deliveryDurationDays: experimentalRuns.deliveryDurationDays,
      deliveryOnTime: experimentalRuns.deliveryOnTime,
      serviceCancelled: experimentalRuns.serviceCancelled,
      claimOrServiceFailure: experimentalRuns.claimOrServiceFailure,
      unexpectedSurchargeAmount: experimentalRuns.unexpectedSurchargeAmount,
      serviceOutcomeNotes: experimentalRuns.serviceOutcomeNotes,
      serviceOutcomeRecordedAt: experimentalRuns.serviceOutcomeRecordedAt,
      completedAt: experimentalRuns.completedAt,
    })
    .from(experimentalRuns)
    .where(eq(experimentalRuns.id, experimentalRunId))
    .limit(1);
  if (!run) return { error: "Experimental run not found" };
  if (run.status !== "completed") {
    return { error: "Delivery duration can only be recorded after completion" };
  }
  if (run.outcome !== "agreed") {
    return { error: "Delivery duration is only available for agreements" };
  }

  const serviceOutcomeNotes = parsed.data.serviceOutcomeNotes || null;
  const serviceChanged =
    run.serviceOutcomeRecordedAt == null ||
    run.deliveryDurationDays !== parsed.data.deliveryDurationDays ||
    run.deliveryOnTime !== parsed.data.deliveryOnTime ||
    run.serviceCancelled !== parsed.data.serviceCancelled ||
    run.claimOrServiceFailure !== parsed.data.claimOrServiceFailure ||
    numberOrNull(run.unexpectedSurchargeAmount) !==
      parsed.data.unexpectedSurchargeAmount ||
    run.serviceOutcomeNotes !== serviceOutcomeNotes;
  const serviceOutcomeRecordedAt = serviceChanged
    ? new Date()
    : (run.serviceOutcomeRecordedAt ?? new Date());

  const baselineValues =
    run.condition === "incumbent_baseline"
      ? {
          openingRate:
            parsed.data.openingRate == null
              ? null
              : String(parsed.data.openingRate),
          rounds: parsed.data.rounds ?? null,
          startedAt:
            parsed.data.elapsedMinutes != null && run.completedAt
              ? new Date(
                  run.completedAt.getTime() -
                    parsed.data.elapsedMinutes * 60_000,
                )
              : null,
        }
      : {};

  await db
    .update(experimentalRuns)
    .set({
      deliveryDurationDays: parsed.data.deliveryDurationDays,
      deliveryOnTime: parsed.data.deliveryOnTime,
      serviceCancelled: parsed.data.serviceCancelled,
      claimOrServiceFailure: parsed.data.claimOrServiceFailure,
      unexpectedSurchargeAmount:
        parsed.data.unexpectedSurchargeAmount == null
          ? null
          : String(parsed.data.unexpectedSurchargeAmount),
      serviceOutcomeNotes,
      serviceOutcomeRecordedAt,
      ...baselineValues,
    })
    .where(eq(experimentalRuns.id, experimentalRunId));

  if (run.condition === "full_memory" && run.resultCarrierId) {
    await ensureCompletedRunLearning(experimentalRunId);
    const outcomeRows = await db
      .update(carrierNegotiationOutcomes)
      .set({
        deliveryDurationDays: parsed.data.deliveryDurationDays,
        deliveryOnTime: parsed.data.deliveryOnTime,
        serviceCancelled: parsed.data.serviceCancelled,
        claimOrServiceFailure: parsed.data.claimOrServiceFailure,
        unexpectedSurchargeAmount:
          parsed.data.unexpectedSurchargeAmount == null
            ? null
            : String(parsed.data.unexpectedSurchargeAmount),
        serviceOutcomeNotes,
        serviceOutcomeRecordedAt,
        ...(serviceChanged
          ? { serviceReflection: null, serviceReflectedAt: null }
          : {}),
      })
      .where(
        and(
          eq(
            carrierNegotiationOutcomes.experimentalRunId,
            experimentalRunId,
          ),
          eq(carrierNegotiationOutcomes.carrierId, run.resultCarrierId),
        ),
      )
      .returning({ id: carrierNegotiationOutcomes.id });
    for (const outcome of outcomeRows) {
      await reflectCarrierOutcome(outcome.id, "service");
    }
    revalidatePath(`/carriers/${run.resultCarrierId}`);
  }
  revalidatePath(`/shipments/${run.shipmentId}`);
  revalidatePath("/evaluation");
  return { ok: true };
}

export async function startExperimentalRun(input: unknown) {
  const parsed = startRunSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid run selection" };

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, parsed.data.shipmentId))
    .limit(1);
  if (!shipment) return { error: "Shipment not found" };
  if (shipment.status === "cancelled") return { error: "Shipment is cancelled" };

  const runs = await ensureExperimentalRuns(shipment);
  const run = runs.find((candidate) => candidate.condition === parsed.data.condition);
  if (!run) return { error: "Experimental run not found" };
  if (run.status !== "not_started") {
    return { error: "This experimental run has already started" };
  }
  const matchedMode = runs.find(
    (candidate) =>
      candidate.condition !== "incumbent_baseline" &&
      candidate.id !== run.id &&
      candidate.executionMode != null,
  )?.executionMode;
  if (!executionModeMatches(matchedMode, "manual")) {
    return { error: "Both Bayesian conditions must use the same execution mode" };
  }

  const matchedCarrierId = runs.find(
    (candidate) =>
      candidate.condition !== "incumbent_baseline" &&
      candidate.resultCarrierId != null,
  )?.resultCarrierId;
  if (matchedCarrierId && matchedCarrierId !== parsed.data.carrierId) {
    return { error: "Both Bayesian conditions must use the same carrier" };
  }

  const snapshotResult = await freezeMatchedCaseForManualRun(
    shipment.id,
    parsed.data.carrierId,
  );
  if ("error" in snapshotResult) return snapshotResult;

  const [started] = await db
    .update(experimentalRuns)
    .set({
      status: "in_progress",
      executionMode: "manual",
      resultCarrierId: parsed.data.carrierId,
      startedAt: new Date(),
    })
    .where(
      and(
        eq(experimentalRuns.id, run.id),
        eq(experimentalRuns.status, "not_started"),
      ),
    )
    .returning({ id: experimentalRuns.id });
  if (!started) return { error: "This experimental run has already started" };

  await db
    .update(shipments)
    .set({ status: "negotiating" })
    .where(eq(shipments.id, shipment.id));
  revalidateShipment(shipment.id, parsed.data.carrierId);
  return { ok: true };
}

export async function recordExperimentalResponse(
  experimentalRunId: string,
  input: unknown,
) {
  if (!z.uuid().safeParse(experimentalRunId).success) {
    return { error: "Invalid experimental run" };
  }
  const parsed = responseSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid carrier response" };

  const context = await loadRunContext(experimentalRunId);
  if (!context) return { error: "Experimental run not found" };
  const { run, shipment, carrier } = context;
  if (run.status !== "in_progress") {
    await ensureCompletedRunLearning(run.id);
    return { error: "This run is complete" };
  }
  if (run.condition === "incumbent_baseline") {
    return { error: "The incumbent baseline does not use the manual runner" };
  }
  if (!shipment.matchedCaseSnapshot) {
    return { error: "Matched-case evidence is not frozen" };
  }

  const existing = await db
    .select()
    .from(experimentalRunResponses)
    .where(eq(experimentalRunResponses.experimentalRunId, run.id))
    .orderBy(asc(experimentalRunResponses.sequence));
  if (existing.some((response) => response.decisionStatus === "pending")) {
    return { error: "Approve or reject the pending system decision first" };
  }

  const response = parsed.data;
  const sequence = (existing.at(-1)?.sequence ?? 0) + 1;
  const currency = response.currency?.toUpperCase() ?? null;
  const notes = response.notes || null;
  const commonValues = {
    experimentalRunId: run.id,
    sequence,
    intent: response.intent,
    quotedRate:
      response.quotedRate == null ? null : String(response.quotedRate),
    currency,
    transitDays: response.transitDays,
    responseLatencyMinutes: String(response.responseLatencyMinutes),
    notes,
  };

  if (response.intent !== "quote") {
    let finalRate: number | null = null;
    if (response.intent === "accept") {
      finalRate = lastApprovedSystemOffer(existing);
      if (finalRate == null) {
        return { error: "There is no approved system offer for the carrier to accept" };
      }
    }

    await db.insert(experimentalRunResponses).values(commonValues);
    const outcome = terminalOutcomeForCarrierResponse(response.intent);
    if (!outcome) return { error: "Unsupported terminal response" };
    await completeManualExperimentalRun({
      runId: run.id,
      outcome,
      agreedRate: finalRate,
      rounds: run.rounds ?? 0,
    });
    revalidateShipment(shipment.id, carrier.id);
    return { ok: true, completed: true };
  }

  if (response.quotedRate == null || !currency) {
    return { error: "A quote requires a rate and currency" };
  }
  if (currency !== shipment.matchedCaseSnapshot.market.currency.toUpperCase()) {
    return {
      error: `Quote currency must match the frozen ${shipment.matchedCaseSnapshot.market.currency} market evidence`,
    };
  }

  const quoteResponses = existing.filter((item) => item.intent === "quote");
  const round = quoteResponses.length + 1;
  if (round > shipment.matchedCaseSnapshot.negotiationConfig.maxRounds) {
    await db.insert(experimentalRunResponses).values(commonValues);
    await completeManualExperimentalRun({
      runId: run.id,
      outcome: "expired",
      agreedRate: null,
      rounds: run.rounds ?? shipment.matchedCaseSnapshot.negotiationConfig.maxRounds,
    });
    revalidateShipment(shipment.id, carrier.id);
    return { ok: true, completed: true };
  }
  const previousQuoteRow = quoteResponses.at(-1);
  const previousQuote = numberOrNull(previousQuoteRow?.quotedRate ?? null);
  const frozenCarrier = shipment.matchedCaseSnapshot.carriers.find(
    (candidate) => candidate.carrierId === carrier.id,
  );
  if (!frozenCarrier) return { error: "Carrier is not in the frozen matched set" };

  const evidence = buildManualRoundEvidence({
    currentQuote: response.quotedRate,
    previousQuote,
    notes,
    transitDays: response.transitDays,
    responseLatencyMinutes: response.responseLatencyMinutes,
    priorTurns: quoteResponses.map((item) => {
      const decision = item.executedDecision ?? item.decision;
      return {
        round: item.negotiationRound ?? item.sequence,
        carrierQuote: Number(item.quotedRate),
        systemAction: decision?.action ?? null,
        systemRate: decision?.proposedRate ?? null,
      };
    }),
  });
  const constructed = await constructNegotiationTurn({
    carrier,
    shipment,
    condition: run.condition as BayesianCondition,
    memory: {
      semanticProfile: frozenCarrier.semanticProfile,
      structuredHistory: frozenCarrier.structuredHistory,
    },
    // Manual runs are bilateral. Keeping this empty also guarantees that quotes
    // observed in the other experimental condition cannot enter this game.
    competingQuotes: [],
    carrierQuote: response.quotedRate,
    currentRoundEvidence: evidence,
    previousBayesianAudit: previousQuoteRow?.gameParams?.bayesian,
    round,
  });
  if (!constructed) return { error: "Negotiation workflow did not return a decision" };

  await db.insert(experimentalRunResponses).values({
    ...commonValues,
    negotiationRound: round,
    marketEstimate: constructed.marketEstimate,
    gameParams: constructed.gameParams,
    decision: constructed.decision,
    euTable: constructed.euTable,
    decisionStatus: "pending",
  });
  await db
    .update(experimentalRuns)
    .set({
      openingRate:
        run.openingRate ?? String(response.quotedRate),
      rounds: round,
    })
    .where(eq(experimentalRuns.id, run.id));

  revalidateShipment(shipment.id, carrier.id);
  return { ok: true, action: constructed.decision.action };
}

export async function approveExperimentalDecision(
  responseId: string,
  input?: unknown,
) {
  if (!z.uuid().safeParse(responseId).success) return { error: "Invalid decision" };
  const parsed = approvalSchema.safeParse(input ?? {});
  if (!parsed.success) return { error: "Invalid rate" };

  const context = await loadDecisionContext(responseId);
  if (!context) return { error: "Decision not found" };
  const { response, run, shipment, carrier } = context;
  if (run.status === "completed") {
    await ensureCompletedRunLearning(run.id);
    return { error: "This decision is no longer actionable" };
  }
  if (
    shipment.status === "booked" ||
    shipment.status === "cancelled" ||
    run.status !== "in_progress" ||
    response.decisionStatus !== "pending"
  ) {
    return { error: "This decision is no longer actionable" };
  }
  if (!response.decision) return { error: "Decision audit is missing" };

  if (
    parsed.data.editedRate != null &&
    parsed.data.editedRate > response.decision.maxRate
  ) {
    return { error: "Edited rate exceeds the authorised ceiling" };
  }
  const execution = applyHumanRateEdit(
    response.decision,
    parsed.data.editedRate,
    numberOrNull(response.quotedRate),
  );
  const decision = execution.executedDecision;
  const [approved] = await db
    .update(experimentalRunResponses)
    .set({
      executedDecision: decision,
      wasOverridden: execution.wasOverridden,
      editedRate:
        execution.editedRate == null ? null : String(execution.editedRate),
      decisionStatus: "approved",
    })
    .where(
      and(
        eq(experimentalRunResponses.id, response.id),
        eq(experimentalRunResponses.decisionStatus, "pending"),
      ),
    )
    .returning({ id: experimentalRunResponses.id });
  if (!approved) return { error: "This decision is no longer actionable" };

  const outcome = terminalOutcomeForApprovedDecision(decision.action);
  if (outcome) {
    await completeManualExperimentalRun({
      runId: run.id,
      outcome,
      agreedRate: outcome === "agreed" ? decision.proposedRate : null,
      rounds: run.rounds ?? 0,
    });
  }

  revalidateShipment(shipment.id, carrier.id);
  return { ok: true, action: decision.action, completed: Boolean(outcome) };
}

export async function rejectExperimentalDecision(responseId: string) {
  if (!z.uuid().safeParse(responseId).success) return { error: "Invalid decision" };
  const context = await loadDecisionContext(responseId);
  if (!context) return { error: "Decision not found" };
  const { response, run, shipment, carrier } = context;
  if (run.status === "completed") {
    await ensureCompletedRunLearning(run.id);
    return { error: "This decision is no longer actionable" };
  }
  if (
    shipment.status === "booked" ||
    shipment.status === "cancelled" ||
    run.status !== "in_progress" ||
    response.decisionStatus !== "pending"
  ) {
    return { error: "This decision is no longer actionable" };
  }

  const [rejected] = await db
    .update(experimentalRunResponses)
    .set({ decisionStatus: "rejected" })
    .where(
      and(
        eq(experimentalRunResponses.id, response.id),
        eq(experimentalRunResponses.decisionStatus, "pending"),
      ),
    )
    .returning({ id: experimentalRunResponses.id });
  if (!rejected) return { error: "This decision is no longer actionable" };
  await completeManualExperimentalRun({
    runId: run.id,
    outcome: "rejected",
    agreedRate: null,
    rounds: run.rounds ?? 0,
  });
  revalidateShipment(shipment.id, carrier.id);
  return { ok: true };
}

async function loadRunContext(runId: string) {
  const [context] = await db
    .select({ run: experimentalRuns, shipment: shipments, carrier: carriers })
    .from(experimentalRuns)
    .innerJoin(shipments, eq(experimentalRuns.shipmentId, shipments.id))
    .innerJoin(carriers, eq(experimentalRuns.resultCarrierId, carriers.id))
    .where(eq(experimentalRuns.id, runId))
    .limit(1);
  return context;
}

async function loadDecisionContext(responseId: string) {
  const [context] = await db
    .select({
      response: experimentalRunResponses,
      run: experimentalRuns,
      shipment: shipments,
      carrier: carriers,
    })
    .from(experimentalRunResponses)
    .innerJoin(
      experimentalRuns,
      eq(experimentalRunResponses.experimentalRunId, experimentalRuns.id),
    )
    .innerJoin(shipments, eq(experimentalRuns.shipmentId, shipments.id))
    .innerJoin(carriers, eq(experimentalRuns.resultCarrierId, carriers.id))
    .where(eq(experimentalRunResponses.id, responseId))
    .limit(1);
  return context;
}

function revalidateShipment(shipmentId: string, carrierId: string) {
  revalidatePath(`/shipments/${shipmentId}`);
  revalidatePath(`/carriers/${carrierId}`);
  revalidatePath("/");
}

function numberOrNull(value: string | null): number | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
