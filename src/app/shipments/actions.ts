"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import {
  carrierOutreach,
  carriers,
  outreachMessages,
  shipments,
} from "@/db/schema";
import type { Carrier, Shipment } from "@/db/schema";
import { shipmentSchema } from "@/lib/validations/shipment";
import { resend } from "@/lib/resend";
import { renderRateRequestEmail } from "@/lib/email/rate-request";
import { getCarrierMemory } from "@/lib/carrier-memory";
import { getSettings } from "@/lib/settings";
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
  const { chosen, profiles, rationale } = await selectCarriers(shipment, active);
  const settings = await getSettings();

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;

  let sent = 0;
  for (const carrier of chosen) {
    const token = randomUUID();
    const replyTo = inboundDomain
      ? `reply-${token}@${inboundDomain}`
      : undefined;
    const prose = await draftEmailProse(
      carrier,
      shipment,
      profiles.get(carrier.id),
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
        replyToken: token,
        resendEmailId,
        status: failed ? "failed" : "sent",
        selectionRationale: rationale.get(carrier.id) ?? null,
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
    .where(and(eq(shipments.id, shipmentId), eq(shipments.status, "requested")));

  revalidatePath(`/shipments/${shipmentId}`);
  revalidatePath("/");

  if (sent === 0) {
    return { error: "Failed to send emails to carriers" };
  }
  return { ok: true, contacted: sent };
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
// each carrier's profile. Returns the chosen carriers plus the profiles map
// (reused for email personalization). Falls back to a random subset if ranking
// fails, so outreach never breaks.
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
    // Ranking unavailable — fall back to a random subset (previous behaviour).
    const shuffled = [...active].sort(() => Math.random() - 0.5);
    return {
      chosen: shuffled.slice(0, CARRIERS_TO_CONTACT),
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
