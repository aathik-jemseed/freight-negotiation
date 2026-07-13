"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { carrierOutreach, carriers, shipments } from "@/db/schema";
import { shipmentSchema } from "@/lib/validations/shipment";
import { resend } from "@/lib/resend";
import { renderRateRequestEmail } from "@/lib/email/rate-request";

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

  const chosen = await db
    .select()
    .from(carriers)
    .where(eq(carriers.status, "active"))
    .orderBy(sql`random()`)
    .limit(CARRIERS_TO_CONTACT);

  if (chosen.length === 0) {
    return { error: "No active carriers to contact" };
  }

  const from = process.env.RESEND_FROM ?? "onboarding@resend.dev";
  const inboundDomain = process.env.RESEND_INBOUND_DOMAIN;

  let sent = 0;
  for (const carrier of chosen) {
    const token = randomUUID();
    const replyTo = inboundDomain
      ? `reply-${token}@${inboundDomain}`
      : undefined;
    const { subject, html, text } = renderRateRequestEmail({
      shipment,
      carrier,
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
