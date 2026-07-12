"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";

import { db } from "@/db";
import { shipments } from "@/db/schema";
import { shipmentSchema } from "@/lib/validations/shipment";

export async function createShipment(input: unknown) {
  const parsed = shipmentSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid shipment data" };
  }

  const { origin, destination, weightLbs, pickupDate, targetRate, status } =
    parsed.data;

  await db.insert(shipments).values({
    origin,
    destination,
    weightLbs,
    pickupDate,
    targetRate: targetRate.toString(),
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
