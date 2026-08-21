"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";

import { db } from "@/db";
import {
  carrierNegotiationOutcomes,
  carrierOutreach,
  carriers,
  experimentalRuns,
} from "@/db/schema";
import { carrierSchema } from "@/lib/validations/carrier";
import { setCarrierMemory } from "@/lib/carrier-memory";

function emptyToNull(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export async function createCarrier(input: unknown) {
  const parsed = carrierSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid carrier data" };
  }

  const d = parsed.data;

  await db.insert(carriers).values({
    name: d.name,
    mcNumber: emptyToNull(d.mcNumber),
    contactName: emptyToNull(d.contactName),
    email: d.email,
    phone: emptyToNull(d.phone),
    status: d.status,
  });

  revalidatePath("/carriers");
  return { ok: true };
}

export async function updateCarrier(id: string, input: unknown) {
  const parsed = carrierSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid carrier data" };
  }

  const d = parsed.data;

  await db
    .update(carriers)
    .set({
      name: d.name,
      mcNumber: emptyToNull(d.mcNumber),
      contactName: emptyToNull(d.contactName),
      email: d.email,
      phone: emptyToNull(d.phone),
      status: d.status,
    })
    .where(eq(carriers.id, id));

  revalidatePath("/carriers");
  revalidatePath(`/carriers/${id}`);
  return { ok: true };
}

// Overwrites a carrier's AI working-memory profile (edited by hand in the UI).
export async function updateCarrierMemory(id: string, content: string) {
  try {
    await setCarrierMemory(id, content);
    revalidatePath(`/carriers/${id}`);
    return { ok: true };
  } catch {
    return { error: "Failed to save carrier memory" };
  }
}

export async function deleteCarrier(id: string) {
  try {
    const [run, outreach, outcome] = await Promise.all([
      db
        .select({ id: experimentalRuns.id })
        .from(experimentalRuns)
        .where(eq(experimentalRuns.resultCarrierId, id))
        .limit(1),
      db
        .select({ id: carrierOutreach.id })
        .from(carrierOutreach)
        .where(eq(carrierOutreach.carrierId, id))
        .limit(1),
      db
        .select({ id: carrierNegotiationOutcomes.id })
        .from(carrierNegotiationOutcomes)
        .where(eq(carrierNegotiationOutcomes.carrierId, id))
        .limit(1),
    ]);
    if (run[0] || outreach[0] || outcome[0]) {
      return {
        error:
          "Carrier has negotiation evidence and cannot be deleted; mark it inactive instead",
      };
    }
    await db.delete(carriers).where(eq(carriers.id, id));
    revalidatePath("/carriers");
    return { ok: true };
  } catch {
    return { error: "Failed to delete carrier" };
  }
}
