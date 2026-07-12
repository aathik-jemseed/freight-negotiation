"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";

import { db } from "@/db";
import { carriers } from "@/db/schema";
import { carrierSchema } from "@/lib/validations/carrier";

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
    email: emptyToNull(d.email),
    phone: emptyToNull(d.phone),
    status: d.status,
    notes: emptyToNull(d.notes),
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
      email: emptyToNull(d.email),
      phone: emptyToNull(d.phone),
      status: d.status,
      notes: emptyToNull(d.notes),
    })
    .where(eq(carriers.id, id));

  revalidatePath("/carriers");
  revalidatePath(`/carriers/${id}`);
  return { ok: true };
}

export async function deleteCarrier(id: string) {
  try {
    await db.delete(carriers).where(eq(carriers.id, id));
    revalidatePath("/carriers");
    return { ok: true };
  } catch {
    return { error: "Failed to delete carrier" };
  }
}
