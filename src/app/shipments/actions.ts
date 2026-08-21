"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  carrierOutreach,
  carriers,
  experimentalRuns,
  negotiationRounds,
  outreachMessages,
  shipments,
} from "@/db/schema";
import type {
  Carrier,
  Shipment,
} from "@/db/schema";
import {
  parseUtcObservation,
  shipmentSchema,
  type ShipmentInput,
} from "@/lib/validations/shipment";
import { resend } from "@/lib/resend";
import { isSafeGeneratedEmailProse } from "@/lib/email/generated-prose";
import { renderRateRequestEmail } from "@/lib/email/rate-request";
import { renderNegotiationEmail } from "@/lib/email/negotiation-reply";
import { getCarrierMemory } from "@/lib/carrier-memory";
import { getSettings } from "@/lib/settings";
import { mastra } from "@/mastra";
import {
  ensureExperimentalRuns,
  loadStructuredCarrierHistory,
  newExperimentalRuns,
} from "@/lib/experiments";
import { NEGOTIATION_CONFIG } from "@/lib/negotiation/config";
import {
  BARGAINING_SOLVER_ID,
  executionModeMatches,
  GAME_CONSTRUCTOR_ID,
} from "@/lib/negotiation/experiment";
import { deriveCommercialContext } from "@/lib/negotiation/limits";
import { manualMarketEstimateFromShipment } from "@/lib/negotiation/market-estimate";
import {
  bookCarrierOutreach,
  closeCarrierOutreach,
  completeRunIfTerminal,
} from "@/lib/negotiation/lifecycle";
import { isLiveDecisionActionable } from "@/lib/negotiation/lifecycle-rules";
import { applyHumanRateEdit } from "@/lib/negotiation/manual-experiment";
import type {
  BayesianCondition,
  MatchedCaseSnapshot,
} from "@/lib/negotiation/types";

const CARRIERS_TO_CONTACT = 3;

export async function createShipment(input: unknown) {
  const parsed = shipmentSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid shipment data" };
  }

  await db.transaction(async (tx) => {
    const [shipment] = await tx
      .insert(shipments)
      .values(shipmentValues(parsed.data))
      .returning();
    await tx.insert(experimentalRuns).values(
      newExperimentalRuns(
        shipment.id,
        shipment.incumbentCompanyFinalRate,
        shipment.incumbentOutcomeNotes,
      ),
    );
  });

  revalidatePath("/");
  return { ok: true };
}

export async function updateShipment(id: string, input: unknown) {
  const parsed = shipmentSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid shipment data" };
  }

  const [current] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, id))
    .limit(1);
  if (!current) return { error: "Shipment not found" };

  const [existingOutreach] = await db
    .select({ id: carrierOutreach.id })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.shipmentId, id))
    .limit(1);

  const values = shipmentValues(parsed.data);
  if ((existingOutreach || current.inputsFrozenAt) && !sameMatchedCase(current, values)) {
    return {
      error: "Shipment and market evidence are locked after outreach starts",
    };
  }

  await db.update(shipments).set(values).where(eq(shipments.id, id));
  await ensureExperimentalRuns({ ...current, ...values });

  revalidatePath("/");
  revalidatePath(`/shipments/${id}`);
  return { ok: true };
}

function shipmentValues(data: ShipmentInput) {
  const hasMarketSnapshot =
    data.marketLowRate != null &&
    data.marketMidpoint != null &&
    data.marketHighRate != null &&
    data.marketSource !== "" &&
    data.marketObservedAt !== "";

  return {
    origin: data.origin,
    destination: data.destination,
    weightKg: data.weightKg,
    pickupDate: data.pickupDate,
    requiredMaxTransitDays: data.requiredMaxTransitDays ?? null,
    marketLowRate: hasMarketSnapshot ? String(data.marketLowRate) : null,
    marketMidpoint: hasMarketSnapshot ? String(data.marketMidpoint) : null,
    marketHighRate: hasMarketSnapshot ? String(data.marketHighRate) : null,
    marketCurrency: hasMarketSnapshot ? data.marketCurrency : null,
    marketSource: hasMarketSnapshot ? data.marketSource : null,
    marketObservedAt: hasMarketSnapshot
      ? parseUtcObservation(data.marketObservedAt)
      : null,
    incumbentCompanyFinalRate:
      data.incumbentCompanyFinalRate != null
        ? String(data.incumbentCompanyFinalRate)
        : null,
    incumbentOutcomeNotes: data.incumbentOutcomeNotes || null,
    status: data.status,
  };
}

function sameMatchedCase(
  current: Shipment,
  next: ReturnType<typeof shipmentValues>,
): boolean {
  return (
    current.origin === next.origin &&
    current.destination === next.destination &&
    current.weightKg === next.weightKg &&
    current.pickupDate === next.pickupDate &&
    current.requiredMaxTransitDays === next.requiredMaxTransitDays &&
    nullableNumber(current.marketLowRate) === nullableNumber(next.marketLowRate) &&
    nullableNumber(current.marketMidpoint) ===
      nullableNumber(next.marketMidpoint) &&
    nullableNumber(current.marketHighRate) ===
      nullableNumber(next.marketHighRate) &&
    current.marketCurrency === next.marketCurrency &&
    current.marketSource === next.marketSource &&
    (current.marketObservedAt?.getTime() ?? null) ===
      (next.marketObservedAt?.getTime() ?? null)
  );
}

function nullableNumber(value: string | null): number | null {
  return value == null ? null : Number(value);
}

export async function deleteShipment(id: string) {
  try {
    const [startedRun] = await db
      .select({ id: experimentalRuns.id })
      .from(experimentalRuns)
      .where(
        and(
          eq(experimentalRuns.shipmentId, id),
          ne(experimentalRuns.status, "not_started"),
        ),
      )
      .limit(1);
    const [outreach] = await db
      .select({ id: carrierOutreach.id })
      .from(carrierOutreach)
      .where(eq(carrierOutreach.shipmentId, id))
      .limit(1);
    if (startedRun || outreach) {
      return {
        error:
          "Shipment has negotiation evidence and cannot be deleted; cancel it instead",
      };
    }
    await db.delete(shipments).where(eq(shipments.id, id));
    revalidatePath("/");
    return { ok: true };
  } catch {
    return { error: "Failed to delete shipment" };
  }
}

const bayesianConditionSchema = z.enum([
  "bayesian_no_memory",
  "full_memory",
]);

// Starts one of the two Bayesian runs. The first run freezes the matched carrier
// set and all pre-run inputs; the second reuses that snapshot regardless of order.
export async function contactCarriers(
  shipmentId: string,
  condition: BayesianCondition,
) {
  const parsedCondition = bayesianConditionSchema.safeParse(condition);
  if (!parsedCondition.success) return { error: "Invalid experimental condition" };

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, shipmentId))
    .limit(1);

  if (!shipment) {
    return { error: "Shipment not found" };
  }
  if (shipment.status === "cancelled") return { error: "Shipment is cancelled" };

  const runs = await ensureExperimentalRuns(shipment);
  const experimentalRun = runs.find(
    (run) => run.condition === parsedCondition.data,
  );
  if (!experimentalRun) return { error: "Experimental run not found" };
  if (experimentalRun.status !== "not_started") {
    return { error: "This experimental run has already started" };
  }
  const matchedMode = runs.find(
    (run) =>
      run.condition !== "incumbent_baseline" &&
      run.id !== experimentalRun.id &&
      run.executionMode != null,
  )?.executionMode;
  if (!executionModeMatches(matchedMode, "live")) {
    return { error: "Both Bayesian conditions must use the same execution mode" };
  }

  const snapshotResult = await getOrCreateMatchedCaseSnapshot(shipment);
  if ("error" in snapshotResult) return snapshotResult;
  const snapshot = snapshotResult.snapshot;
  const carrierIds = snapshot.carriers.map((entry) => entry.carrierId);
  const carrierRows = await db
    .select()
    .from(carriers)
    .where(inArray(carriers.id, carrierIds));
  const carriersById = new Map(carrierRows.map((carrier) => [carrier.id, carrier]));
  const chosen = carrierIds
    .map((carrierId) => carriersById.get(carrierId))
    .filter((carrier): carrier is Carrier => Boolean(carrier));
  if (chosen.length !== carrierIds.length) {
    return { error: "A frozen matched-case carrier no longer exists" };
  }

  const settings = snapshot.communication ?? (await getSettings());

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;

  await db
    .update(experimentalRuns)
    .set({
      status: "in_progress",
      executionMode: "live",
      startedAt: new Date(),
    })
    .where(
      and(
        eq(experimentalRuns.id, experimentalRun.id),
        eq(experimentalRuns.status, "not_started"),
      ),
    );

  let sent = 0;
  for (const carrier of chosen) {
    const frozenCarrier = snapshot.carriers.find(
      (entry) => entry.carrierId === carrier.id,
    )!;
    const token = randomUUID();
    const replyTo = inboundDomain
      ? `reply-${token}@${inboundDomain}`
      : undefined;
    const prose = await draftEmailProse(
      carrier,
      shipment,
      // Outreach wording is matched across arms; memory is ablated only inside
      // the game constructor.
      frozenCarrier.semanticProfile,
      settings.writingStyle,
    );
    const { subject, html, text } = renderRateRequestEmail({
      shipment,
      carrier,
      opening: prose?.opening,
      closing: prose?.closing,
      signOffName: settings.signOffName,
    });

    let resendEmailId: string | null = null;
    let failed = false;
    try {
      const { data, error } = await resend.emails.send({
        from,
        to: carrier.email,
        subject,
        html,
        text,
        ...(replyTo ? { replyTo } : {}),
      });
      if (error) {
        failed = true;
      } else {
        resendEmailId = data?.id ?? null;
        sent += 1;
      }
    } catch {
      failed = true;
    }

    const [outreachRow] = await db
      .insert(carrierOutreach)
      .values({
        shipmentId,
        carrierId: carrier.id,
        experimentalRunId: experimentalRun.id,
        condition: parsedCondition.data,
        replyToken: token,
        resendEmailId,
        status: failed ? "failed" : "sent",
        negotiationOutcome: failed ? "expired" : null,
        selectionRationale: frozenCarrier.selectionRationale,
      })
      .returning({ id: carrierOutreach.id });

    // Record the outbound rate-request as the first message in the thread. Stored
    // even on a failed send so the attempted email is still visible.
    await db.insert(outreachMessages).values({
      outreachId: outreachRow.id,
      direction: "outbound",
      subject,
      body: text,
    });
  }

  await db
    .update(shipments)
    .set({ status: "negotiating" })
    .where(eq(shipments.id, shipmentId));
  await completeRunIfTerminal(experimentalRun.id, shipmentId);

  revalidatePath(`/shipments/${shipmentId}`);
  revalidatePath("/");

  if (sent === 0) {
    return { error: "Failed to send emails to carriers" };
  }
  return { ok: true, contacted: sent };
}

async function getOrCreateMatchedCaseSnapshot(
  shipment: Shipment,
  manualSelectedCarrierId?: string,
): Promise<{ snapshot: MatchedCaseSnapshot } | { error: string }> {
  if (shipment.matchedCaseSnapshot) {
    if (
      manualSelectedCarrierId &&
      !shipment.matchedCaseSnapshot.carriers.some(
        (carrier) => carrier.carrierId === manualSelectedCarrierId,
      )
    ) {
      return { error: "Select a carrier from the frozen matched carrier set" };
    }
    return { snapshot: shipment.matchedCaseSnapshot };
  }

  const market = manualMarketEstimateFromShipment(shipment);
  if (!market) {
    return {
      error:
        "Enter a complete manual market snapshot before starting an experimental run",
    };
  }

  const active = await db
    .select()
    .from(carriers)
    .where(eq(carriers.status, "active"))
    .orderBy(asc(carriers.createdAt));
  if (active.length === 0) return { error: "No active carriers to contact" };
  if (
    manualSelectedCarrierId &&
    !active.some((carrier) => carrier.id === manualSelectedCarrierId)
  ) {
    return { error: "Selected carrier is not active" };
  }

  let chosen: Carrier[];
  let profiles: Map<string, string>;
  let rationale: Map<string, Rationale>;
  if (manualSelectedCarrierId) {
    chosen = active;
    profiles = new Map();
    rationale = new Map();
    await loadProfiles(active, profiles);
  } else {
    ({ chosen, profiles, rationale } = await selectCarriers(shipment, active));
  }
  const histories = await Promise.all(
    chosen.map((carrier) => loadStructuredCarrierHistory(carrier.id)),
  );
  const communication = await getSettings();
  const snapshot: MatchedCaseSnapshot = {
    version: 1,
    capturedAt: new Date().toISOString(),
    shipment: {
      origin: shipment.origin,
      destination: shipment.destination,
      weightKg: shipment.weightKg,
      pickupDate: shipment.pickupDate,
      requiredMaxTransitDays: shipment.requiredMaxTransitDays,
    },
    market,
    commercial: deriveCommercialContext(
      market,
      shipment.pickupDate,
      NEGOTIATION_CONFIG,
    ),
    negotiationConfig: { ...NEGOTIATION_CONFIG },
    solverId: BARGAINING_SOLVER_ID,
    constructorId: GAME_CONSTRUCTOR_ID,
    communication,
    carriers: chosen.map((carrier, index) => ({
      carrierId: carrier.id,
      semanticProfile: profiles.get(carrier.id) ?? "",
      structuredHistory: histories[index],
      selectionRationale: rationale.get(carrier.id) ?? null,
    })),
  };

  await db
    .update(shipments)
    .set({ matchedCaseSnapshot: snapshot, inputsFrozenAt: new Date() })
    .where(
      and(eq(shipments.id, shipment.id), isNull(shipments.inputsFrozenAt)),
    );

  const [frozen] = await db
    .select({ matchedCaseSnapshot: shipments.matchedCaseSnapshot })
    .from(shipments)
    .where(eq(shipments.id, shipment.id))
    .limit(1);
  return { snapshot: frozen?.matchedCaseSnapshot ?? snapshot };
}

// Narrow server-action boundary used by the manual runner. Reloading the shipment
// here keeps the internal snapshot helper from becoming a remotely callable action
// that accepts a caller-supplied Shipment object.
export async function freezeMatchedCaseForManualRun(
  shipmentId: string,
  selectedCarrierId: string,
) {
  const ids = z
    .object({ shipmentId: z.uuid(), selectedCarrierId: z.uuid() })
    .safeParse({ shipmentId, selectedCarrierId });
  if (!ids.success) return { error: "Invalid matched-case selection" };

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, ids.data.shipmentId))
    .limit(1);
  if (!shipment) return { error: "Shipment not found" };
  return getOrCreateMatchedCaseSnapshot(shipment, ids.data.selectedCarrierId);
}

type Rationale = { benefit: string; downside: string };

const selectionSchema = z.object({
  selections: z.array(
    z.object({
      carrierId: z.string(),
      benefit: z.string(),
      downside: z.string(),
    }),
  ),
});

// Loads each carrier's working-memory profile into `into`, keyed by id.
// Resilient: a carrier the Mastra server can't answer for is simply left out.
async function loadProfiles(list: Carrier[], into: Map<string, string>) {
  await Promise.all(
    list.map(async (carrier) => {
      try {
        const { workingMemory } = await getCarrierMemory(carrier.id);
        if (workingMemory?.trim()) into.set(carrier.id, workingMemory);
      } catch {
        // No usable profile for this carrier on this run.
      }
    }),
  );
}

// Picks up to CARRIERS_TO_CONTACT carriers best suited to the shipment, using
// each carrier's profile. The chosen set is frozen once and reused by both arms.
async function selectCarriers(
  shipment: Shipment,
  active: Carrier[],
): Promise<{
  chosen: Carrier[];
  profiles: Map<string, string>;
  rationale: Map<string, Rationale>;
}> {
  const profiles = new Map<string, string>();
  const rationale = new Map<string, Rationale>();
  await loadProfiles(active, profiles);

  // Nothing to rank — contact everyone (no rationale captured).
  if (active.length <= CARRIERS_TO_CONTACT) {
    return { chosen: active, profiles, rationale };
  }

  try {
    const roster = active
      .map((c) => {
        const profile = profiles.get(c.id)?.trim();
        return `### Carrier ${c.id}\nName: ${c.name}\nProfile:\n${
          profile || "(no profile yet)"
        }`;
      })
      .join("\n\n");

    const prompt = `Shipment:
- Origin: ${shipment.origin}
- Destination: ${shipment.destination}
- Weight: ${shipment.weightKg} kg
- Pickup date: ${shipment.pickupDate}

Candidate carriers:

${roster}

Choose the ${CARRIERS_TO_CONTACT} carriers best suited to this shipment, best-first. For each, give a one-line benefit and a one-line downside.`;

    const { object } = await mastra
      .getAgent("carrierSelectionAgent")
      .generate(prompt, { structuredOutput: { schema: selectionSchema } });

    const byId = new Map(active.map((c) => [c.id, c] as const));
    const chosen: Carrier[] = [];
    for (const sel of object.selections) {
      const carrier = byId.get(sel.carrierId);
      if (carrier && !chosen.includes(carrier)) {
        chosen.push(carrier);
        rationale.set(carrier.id, {
          benefit: sel.benefit,
          downside: sel.downside,
        });
      }
      if (chosen.length >= CARRIERS_TO_CONTACT) break;
    }
    // Top up if the model returned too few valid ids (topped-up picks have no rationale).
    for (const carrier of active) {
      if (chosen.length >= CARRIERS_TO_CONTACT) break;
      if (!chosen.includes(carrier)) chosen.push(carrier);
    }
    return {
      chosen: chosen.slice(0, CARRIERS_TO_CONTACT),
      profiles,
      rationale,
    };
  } catch {
    // Ranking unavailable — use a deterministic subset so the snapshot is replayable.
    return {
      chosen: active.slice(0, CARRIERS_TO_CONTACT),
      profiles,
      rationale,
    };
  }
}

// Drafts the email's opening + closing prose in the broker's configured writing
// style, personalized with the carrier's profile when available. Returns null on
// failure so outreach falls back to the static template copy and never breaks.
async function draftEmailProse(
  carrier: Carrier,
  shipment: Shipment,
  profile: string | undefined,
  writingStyle: string,
): Promise<{ opening: string; closing: string } | null> {
  try {
    const { object } = await mastra
      .getAgent("carrierCommunicationAgent")
      .generate(
        `WRITING STYLE:
${writingStyle}

Carrier: ${carrier.name}${
          carrier.contactName ? ` (contact: ${carrier.contactName})` : ""
        }
Carrier profile:
${profile?.trim() || "(no profile yet)"}

Shipment lane: ${shipment.origin} → ${shipment.destination} (${shipment.weightKg} kg, pickup ${shipment.pickupDate}).

Write the opening and closing prose for the rate-request email.`,
        {
          structuredOutput: {
            schema: z.object({ opening: z.string(), closing: z.string() }),
          },
        },
      );
    const opening = object.opening?.trim() ?? "";
    const closing = object.closing?.trim() ?? "";
    if (!opening && !closing) return null;
    if (!isSafeGeneratedEmailProse(opening, closing)) return null;
    return { opening, closing };
  } catch {
    return null;
  }
}

const approveSchema = z.object({
  editedRate: z.coerce.number().positive().optional(),
});

// Human approval of a pending negotiation decision: renders the (optionally
// rate-edited) accept/counter email, sends it to the carrier with the SAME reply
// token so the next reply threads back, records the outbound message, and — for an
// accept — books the shipment and writes the learning outcome.
export async function approveNegotiationDecision(
  roundId: string,
  input?: { editedRate?: number },
) {
  const parsed = approveSchema.safeParse(input ?? {});
  if (!parsed.success) return { error: "Invalid rate" };

  const [round] = await db
    .select()
    .from(negotiationRounds)
    .where(eq(negotiationRounds.id, roundId))
    .limit(1);
  if (!round) return { error: "Decision not found" };
  if (round.status !== "pending") {
    return { error: "This decision is no longer actionable" };
  }

  const decision = round.decision;
  if (
    !decision ||
    (decision.action !== "accept" && decision.action !== "counteroffer")
  ) {
    return { error: "This decision has no email to send" };
  }

  const [outreach] = await db
    .select()
    .from(carrierOutreach)
    .where(eq(carrierOutreach.id, round.outreachId))
    .limit(1);
  if (!outreach) return { error: "Outreach not found" };

  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, outreach.shipmentId))
    .limit(1);
  const [carrier] = await db
    .select()
    .from(carriers)
    .where(eq(carriers.id, outreach.carrierId))
    .limit(1);
  if (!shipment || !carrier) return { error: "Shipment or carrier missing" };

  const [experimentalRun] = outreach.experimentalRunId
    ? await db
        .select({ status: experimentalRuns.status })
        .from(experimentalRuns)
        .where(eq(experimentalRuns.id, outreach.experimentalRunId))
        .limit(1)
    : [null];
  if (
    !isLiveDecisionActionable({
      roundStatus: round.status,
      shipmentStatus: shipment.status,
      runStatus: experimentalRun?.status ?? null,
      outreachOutcome: outreach.negotiationOutcome,
    })
  ) {
    return { error: "This decision is no longer actionable" };
  }

  const settings = await getSettings();

  if (
    parsed.data.editedRate != null &&
    parsed.data.editedRate > decision.maxRate
  ) {
    return { error: "Edited rate exceeds the authorised ceiling" };
  }
  const execution = applyHumanRateEdit(
    decision,
    parsed.data.editedRate,
    nullableNumber(round.carrierQuote),
  );
  const finalDecision = execution.executedDecision;

  const currency = round.marketEstimate?.currency ?? "GBP";
  const rendered = renderNegotiationEmail({
    shipment,
    carrier,
    decision: finalDecision,
    opening:
      finalDecision.action === decision.action
        ? (round.draftOpening ?? undefined)
        : undefined,
    closing:
      finalDecision.action === decision.action
        ? (round.draftClosing ?? undefined)
        : undefined,
    currency,
    signOffName: settings.signOffName,
  });

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;
  const replyTo = inboundDomain
    ? `reply-${outreach.replyToken}@${inboundDomain}`
    : undefined;

  const [claimed] = await db
    .update(negotiationRounds)
    .set({
      status: "approved",
      executedDecision: finalDecision,
      wasOverridden: execution.wasOverridden,
      editedRate:
        execution.editedRate == null ? null : String(execution.editedRate),
    })
    .where(
      and(
        eq(negotiationRounds.id, roundId),
        eq(negotiationRounds.status, "pending"),
      ),
    )
    .returning({ id: negotiationRounds.id });
  if (!claimed) return { error: "This decision is no longer actionable" };

  try {
    const { error } = await resend.emails.send({
      from,
      to: carrier.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      ...(replyTo ? { replyTo } : {}),
    });
    if (error) {
      await releaseNegotiationDecision(roundId);
      return { error: "Failed to send email" };
    }
  } catch {
    await releaseNegotiationDecision(roundId);
    return { error: "Failed to send email" };
  }

  await db.insert(outreachMessages).values({
    outreachId: outreach.id,
    direction: "outbound",
    subject: rendered.subject,
    body: rendered.text,
  });

  await db
    .update(negotiationRounds)
    .set({
      status: "sent",
      draftSubject: rendered.subject,
      draftBody: rendered.text,
    })
    .where(
      and(
        eq(negotiationRounds.id, roundId),
        eq(negotiationRounds.status, "approved"),
      ),
    );

  if (finalDecision.action === "accept") {
    await bookCarrierOutreach(outreach.id, finalDecision.proposedRate);
  }

  revalidatePath(`/shipments/${outreach.shipmentId}`);
  revalidatePath(`/carriers/${outreach.carrierId}`);
  revalidatePath("/");
  return { ok: true, action: finalDecision.action };
}

// Human rejection of a pending decision: closes this carrier's negotiation. The
// shipment stays "negotiating" — other carriers may still be in play.
export async function rejectNegotiationDecision(roundId: string) {
  return closePendingNegotiationDecision(roundId, false);
}

// Human approval of a solver walk-away/escalation. No email is sent, but the
// recommendation is recorded as executed before this carrier is closed.
export async function approveTerminalNegotiationDecision(roundId: string) {
  return closePendingNegotiationDecision(roundId, true);
}

async function closePendingNegotiationDecision(
  roundId: string,
  executeRecommendation: boolean,
) {
  const [round] = await db
    .select()
    .from(negotiationRounds)
    .where(eq(negotiationRounds.id, roundId))
    .limit(1);
  if (!round) return { error: "Decision not found" };
  if (round.status !== "pending") {
    return { error: "This decision is no longer actionable" };
  }
  if (
    executeRecommendation &&
    round.decision?.action !== "reject" &&
    round.decision?.action !== "escalate"
  ) {
    return { error: "Only a terminal recommendation can be executed here" };
  }

  const [outreach] = await db
    .select()
    .from(carrierOutreach)
    .where(eq(carrierOutreach.id, round.outreachId))
    .limit(1);
  if (!outreach) return { error: "Outreach not found" };
  const [shipment] = await db
    .select({ status: shipments.status })
    .from(shipments)
    .where(eq(shipments.id, outreach.shipmentId))
    .limit(1);
  const [experimentalRun] = outreach.experimentalRunId
    ? await db
        .select({ status: experimentalRuns.status })
        .from(experimentalRuns)
        .where(eq(experimentalRuns.id, outreach.experimentalRunId))
        .limit(1)
    : [null];
  if (
    !shipment ||
    !isLiveDecisionActionable({
      roundStatus: round.status,
      shipmentStatus: shipment.status,
      runStatus: experimentalRun?.status ?? null,
      outreachOutcome: outreach.negotiationOutcome,
    })
  ) {
    return { error: "This decision is no longer actionable" };
  }

  const [claimed] = await db
    .update(negotiationRounds)
    .set({
      status: executeRecommendation ? "executed" : "rejected",
      executedDecision: executeRecommendation ? round.decision : null,
    })
    .where(
      and(
        eq(negotiationRounds.id, roundId),
        eq(negotiationRounds.status, "pending"),
      ),
    )
    .returning({ id: negotiationRounds.id });
  if (!claimed) return { error: "This decision is no longer actionable" };

  const closed = await closeCarrierOutreach(
    round.outreachId,
    round.decision?.action === "escalate" ? "expired" : "rejected",
  );
  const nextCarrierName = closed ? await findNextUnresolvedCarrier(closed) : null;
  revalidatePath(`/shipments/${outreach.shipmentId}`);
  revalidatePath(`/carriers/${outreach.carrierId}`);
  revalidatePath("/");
  return { ok: true, nextCarrierName };
}

export async function closeCarrierAndMoveNext(outreachId: string) {
  return closeCarrierAndFindNext(outreachId, "rejected");
}

export async function markCarrierNoResponse(outreachId: string) {
  return closeCarrierAndFindNext(outreachId, "expired");
}

async function closeCarrierAndFindNext(
  outreachId: string,
  outcome: "rejected" | "expired",
) {
  if (!z.uuid().safeParse(outreachId).success) return { error: "Invalid outreach" };
  const closed = await closeCarrierOutreach(outreachId, outcome);
  if (!closed) return { error: "Outreach not found" };
  if (!closed.changed) return { error: "This carrier is already closed" };

  const nextCarrierName = await findNextUnresolvedCarrier(closed);
  revalidatePath(`/shipments/${closed.shipmentId}`);
  revalidatePath(`/carriers/${closed.carrierId}`);
  revalidatePath("/");
  return { ok: true, nextCarrierName };
}

async function findNextUnresolvedCarrier(closed: {
  shipmentId: string;
  carrierId: string;
  experimentalRunId: string | null;
  condition: BayesianCondition | "incumbent_baseline";
}) {
  const [shipment] = await db
    .select({ matchedCaseSnapshot: shipments.matchedCaseSnapshot })
    .from(shipments)
    .where(eq(shipments.id, closed.shipmentId))
    .limit(1);
  const scope = closed.experimentalRunId
    ? eq(carrierOutreach.experimentalRunId, closed.experimentalRunId)
    : and(
        eq(carrierOutreach.shipmentId, closed.shipmentId),
        eq(carrierOutreach.condition, closed.condition),
      );
  const unresolved = await db
    .select({
      carrierId: carrierOutreach.carrierId,
      carrierName: carriers.name,
      status: carrierOutreach.status,
      outcome: carrierOutreach.negotiationOutcome,
    })
    .from(carrierOutreach)
    .innerJoin(carriers, eq(carrierOutreach.carrierId, carriers.id))
    .where(scope);
  const available = new Map(
    unresolved
      .filter((row) => row.status !== "failed" && row.outcome == null)
      .map((row) => [row.carrierId, row.carrierName]),
  );
  const orderedIds = shipment?.matchedCaseSnapshot?.carriers.map(
    (carrier) => carrier.carrierId,
  ) ?? [...available.keys()];
  const currentIndex = orderedIds.indexOf(closed.carrierId);
  const nextIds = [
    ...orderedIds.slice(currentIndex + 1),
    ...orderedIds.slice(0, Math.max(0, currentIndex)),
  ];
  for (const carrierId of nextIds) {
    const carrierName = available.get(carrierId);
    if (carrierName) return carrierName;
  }
  return null;
}

async function releaseNegotiationDecision(roundId: string) {
  await db
    .update(negotiationRounds)
    .set({
      status: "pending",
      executedDecision: null,
      wasOverridden: false,
      editedRate: null,
    })
    .where(
      and(
        eq(negotiationRounds.id, roundId),
        eq(negotiationRounds.status, "approved"),
      ),
    );
}
