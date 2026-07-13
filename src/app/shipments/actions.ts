"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { carrierOutreach, carriers, shipments } from "@/db/schema";
import type { Carrier, Shipment } from "@/db/schema";
import { shipmentSchema } from "@/lib/validations/shipment";
import { resend } from "@/lib/resend";
import { renderRateRequestEmail } from "@/lib/email/rate-request";
import { getCarrierMemory } from "@/lib/carrier-memory";
import { mastra } from "@/mastra";

const CARRIERS_TO_CONTACT = 3;

export async function createShipment(input: unknown) {
  const parsed = shipmentSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid shipment data" };
  }

  const { origin, destination, weightKg, pickupDate, status } = parsed.data;

  await db.insert(shipments).values({
    origin,
    destination,
    weightKg,
    pickupDate,
    status,
  });

  revalidatePath("/");
  return { ok: true };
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

// Emails a random selection of active carriers requesting a rate for the
// shipment, records each send, and moves the shipment into "negotiating".
export async function contactCarriers(shipmentId: string) {
  const [shipment] = await db
    .select()
    .from(shipments)
    .where(eq(shipments.id, shipmentId))
    .limit(1);

  if (!shipment) {
    return { error: "Shipment not found" };
  }
  if (shipment.status !== "requested") {
    return { error: "Carriers can only be contacted for requested shipments" };
  }

  const active = await db
    .select()
    .from(carriers)
    .where(eq(carriers.status, "active"));

  if (active.length === 0) {
    return { error: "No active carriers to contact" };
  }

  // Rank carriers by fit using their working-memory profiles instead of picking
  // at random. `profiles` (keyed by carrier id) is reused below to personalize
  // each email.
  const { chosen, profiles } = await selectCarriers(shipment, active);

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;

  let sent = 0;
  for (const carrier of chosen) {
    const token = randomUUID();
    const replyTo = inboundDomain
      ? `reply-${token}@${inboundDomain}`
      : undefined;
    const personalNote = await draftPersonalNote(
      carrier,
      shipment,
      profiles.get(carrier.id),
    );
    const { subject, html, text } = renderRateRequestEmail({
      shipment,
      carrier,
      personalNote: personalNote ?? undefined,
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

    await db.insert(carrierOutreach).values({
      shipmentId,
      carrierId: carrier.id,
      replyToken: token,
      resendEmailId,
      status: failed ? "failed" : "sent",
    });
  }

  await db
    .update(shipments)
    .set({ status: "negotiating" })
    .where(and(eq(shipments.id, shipmentId), eq(shipments.status, "requested")));

  revalidatePath(`/shipments/${shipmentId}`);
  revalidatePath("/");

  if (sent === 0) {
    return { error: "Failed to send emails to carriers" };
  }
  return { ok: true, contacted: sent };
}

const selectionSchema = z.object({ carrierIds: z.array(z.string()) });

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
// each carrier's profile. Returns the chosen carriers plus the profiles map
// (reused for email personalization). Falls back to a random subset if ranking
// fails, so outreach never breaks.
async function selectCarriers(
  shipment: Shipment,
  active: Carrier[],
): Promise<{ chosen: Carrier[]; profiles: Map<string, string> }> {
  const profiles = new Map<string, string>();
  await loadProfiles(active, profiles);

  // Nothing to rank — contact everyone.
  if (active.length <= CARRIERS_TO_CONTACT) {
    return { chosen: active, profiles };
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

Choose the ${CARRIERS_TO_CONTACT} carriers best suited to this shipment. Return their ids, best-first.`;

    const { object } = await mastra
      .getAgent("carrierSelectionAgent")
      .generate(prompt, { structuredOutput: { schema: selectionSchema } });

    const byId = new Map(active.map((c) => [c.id, c] as const));
    const chosen: Carrier[] = [];
    for (const id of object.carrierIds) {
      const carrier = byId.get(id);
      if (carrier && !chosen.includes(carrier)) chosen.push(carrier);
      if (chosen.length >= CARRIERS_TO_CONTACT) break;
    }
    // Top up if the model returned too few valid ids.
    for (const carrier of active) {
      if (chosen.length >= CARRIERS_TO_CONTACT) break;
      if (!chosen.includes(carrier)) chosen.push(carrier);
    }
    return { chosen: chosen.slice(0, CARRIERS_TO_CONTACT), profiles };
  } catch {
    // Ranking unavailable — fall back to a random subset (previous behaviour).
    const shuffled = [...active].sort(() => Math.random() - 0.5);
    return { chosen: shuffled.slice(0, CARRIERS_TO_CONTACT), profiles };
  }
}

// Uses the carrier's profile to draft a one-line personalized opener for the
// rate-request email. Returns null when there's no profile or drafting fails.
async function draftPersonalNote(
  carrier: Carrier,
  shipment: Shipment,
  profile: string | undefined,
): Promise<string | null> {
  if (!profile?.trim()) return null;
  try {
    const { object } = await mastra.getAgent("carrierAgent").generate(
      `Carrier profile:
${profile}

Shipment: ${shipment.origin} → ${shipment.destination}, ${shipment.weightKg} kg, pickup ${shipment.pickupDate}.

Write ONE short, friendly sentence (max ~25 words) to open a rate-request email to ${carrier.name}, referencing something specific and relevant from their profile (e.g. a preferred lane, equipment, or prior relationship). Plain text only — no greeting, no sign-off. If the profile has no useful specifics, return an empty string.`,
      { structuredOutput: { schema: z.object({ note: z.string() }) } },
    );
    const note = object.note?.trim();
    return note ? note : null;
  } catch {
    return null;
  }
}
