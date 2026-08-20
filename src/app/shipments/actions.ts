"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carrierOutreach,
  carriers,
  experimentalRuns,
  negotiationRounds,
  outreachMessages,
  shipments,
} from "@/db/schema";
import type {
  Carrier,
  CarrierOutreach,
  NegotiationRound,
  Shipment,
} from "@/db/schema";
import {
  parseUtcObservation,
  shipmentSchema,
  type ShipmentInput,
} from "@/lib/validations/shipment";
import { resend } from "@/lib/resend";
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
  mayUpdatePersistentCarrierMemory,
  prepareBayesianCondition,
} from "@/lib/negotiation/experiment";
import { deriveCommercialContext } from "@/lib/negotiation/limits";
import { manualMarketEstimateFromShipment } from "@/lib/negotiation/market-estimate";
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

  const settings = await getSettings();

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;

  await db
    .update(experimentalRuns)
    .set({ status: "in_progress", startedAt: new Date() })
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
    const policy = prepareBayesianCondition(
      parsedCondition.data,
      {
        semanticProfile: frozenCarrier.semanticProfile,
        structuredHistory: frozenCarrier.structuredHistory,
      },
      snapshot.negotiationConfig,
    );
    const token = randomUUID();
    const replyTo = inboundDomain
      ? `reply-${token}@${inboundDomain}`
      : undefined;
    const prose = await draftEmailProse(
      carrier,
      shipment,
      policy.profile,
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

  revalidatePath(`/shipments/${shipmentId}`);
  revalidatePath("/");

  if (sent === 0) {
    await db
      .update(experimentalRuns)
      .set({ status: "not_started", startedAt: null })
      .where(eq(experimentalRuns.id, experimentalRun.id));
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

  const settings = await getSettings();

  // Apply an edited rate, clamped to the authorised ceiling.
  const finalDecision =
    parsed.data.editedRate != null
      ? {
          ...decision,
          proposedRate: Math.min(parsed.data.editedRate, decision.maxRate),
        }
      : decision;

  const currency = round.marketEstimate?.currency ?? "GBP";
  const rendered = renderNegotiationEmail({
    shipment,
    carrier,
    decision: finalDecision,
    opening: round.draftOpening ?? undefined,
    closing: round.draftClosing ?? undefined,
    currency,
    signOffName: settings.signOffName,
  });

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;
  const replyTo = inboundDomain
    ? `reply-${outreach.replyToken}@${inboundDomain}`
    : undefined;

  try {
    const { error } = await resend.emails.send({
      from,
      to: carrier.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      ...(replyTo ? { replyTo } : {}),
    });
    if (error) return { error: "Failed to send email" };
  } catch {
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
      decision: finalDecision,
      draftSubject: rendered.subject,
      draftBody: rendered.text,
    })
    .where(eq(negotiationRounds.id, roundId));

  if (finalDecision.action === "accept") {
    await bookOutreach(outreach, shipment, carrier, finalDecision.proposedRate);
  }

  revalidatePath(`/shipments/${outreach.shipmentId}`);
  revalidatePath(`/carriers/${outreach.carrierId}`);
  revalidatePath("/");
  return { ok: true, action: finalDecision.action };
}

// Human rejection of a pending decision: closes this carrier's negotiation. The
// shipment stays "negotiating" — other carriers may still be in play.
export async function rejectNegotiationDecision(roundId: string) {
  const [round] = await db
    .select()
    .from(negotiationRounds)
    .where(eq(negotiationRounds.id, roundId))
    .limit(1);
  if (!round) return { error: "Decision not found" };
  if (round.status !== "pending") {
    return { error: "This decision is no longer actionable" };
  }

  await db
    .update(negotiationRounds)
    .set({ status: "rejected" })
    .where(eq(negotiationRounds.id, roundId));
  await db
    .update(carrierOutreach)
    .set({ negotiationOutcome: "rejected" })
    .where(eq(carrierOutreach.id, round.outreachId));

  const [outreach] = await db
    .select({
      shipmentId: carrierOutreach.shipmentId,
      carrierId: carrierOutreach.carrierId,
      experimentalRunId: carrierOutreach.experimentalRunId,
    })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.id, round.outreachId))
    .limit(1);
  if (outreach) {
    if (outreach.experimentalRunId) {
      await completeRejectedRunIfTerminal(
        outreach.experimentalRunId,
        outreach.shipmentId,
      );
    }
    revalidatePath(`/shipments/${outreach.shipmentId}`);
    revalidatePath(`/carriers/${outreach.carrierId}`);
  }
  return { ok: true };
}

// Books the winning carrier and captures the structured learning outcome that
// conditions this carrier's next negotiation.
async function bookOutreach(
  outreach: CarrierOutreach,
  shipment: Shipment,
  carrier: Carrier,
  acceptedRate: number | null,
) {
  await db
    .update(carrierOutreach)
    .set({ negotiationOutcome: "agreed" })
    .where(eq(carrierOutreach.id, outreach.id));
  // Every other carrier in this run loses; the matched Bayesian arm is untouched.
  await db
    .update(carrierOutreach)
    .set({ negotiationOutcome: "expired" })
    .where(
      and(
        outreach.experimentalRunId
          ? eq(carrierOutreach.experimentalRunId, outreach.experimentalRunId)
          : eq(carrierOutreach.shipmentId, shipment.id),
        ne(carrierOutreach.id, outreach.id),
        isNull(carrierOutreach.negotiationOutcome),
      ),
    );

  const rounds = await db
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
    totalConcession != null && openingRate ? totalConcession / openingRate : null;
  const marketEvidenceUsed = rounds.some(
    (r) => r.marketEstimate?.evidenceType === "manual_portal",
  );

  if (outreach.experimentalRunId) {
    await db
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

  // The ablation must not train the persistent carrier model it is excluding.
  if (mayUpdatePersistentCarrierMemory(outreach.condition)) {
    await db.insert(carrierNegotiationOutcomes).values({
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

  await refreshShipmentStatus(shipment.id);
}

async function completeRejectedRunIfTerminal(
  experimentalRunId: string,
  shipmentId: string,
) {
  const outreach = await db
    .select({ outcome: carrierOutreach.negotiationOutcome })
    .from(carrierOutreach)
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId));
  if (outreach.length === 0 || outreach.some((row) => row.outcome == null)) return;

  const rounds = await db
    .select({ id: negotiationRounds.id })
    .from(negotiationRounds)
    .innerJoin(
      carrierOutreach,
      eq(negotiationRounds.outreachId, carrierOutreach.id),
    )
    .where(eq(carrierOutreach.experimentalRunId, experimentalRunId));
  await db
    .update(experimentalRuns)
    .set({
      status: "completed",
      resultOutcome: "rejected",
      rounds: rounds.length,
      completedAt: new Date(),
    })
    .where(eq(experimentalRuns.id, experimentalRunId));
  await refreshShipmentStatus(shipmentId);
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
  for (const r of rounds) {
    if (r.carrierQuote != null) return Number(r.carrierQuote);
  }
  return null;
}
