import { z } from "zod";

export const shipmentStatusValues = [
  "requested",
  "negotiating",
  "booked",
  "cancelled",
] as const;

export const shipmentSchema = z.object({
  origin: z.string().trim().min(1, "Origin is required"),
  destination: z.string().trim().min(1, "Destination is required"),
  weightLbs: z.coerce
    .number({ message: "Weight is required" })
    .int("Weight must be a whole number")
    .positive("Weight must be greater than 0"),
  pickupDate: z.string().min(1, "Pickup date is required"),
  targetRate: z.coerce
    .number({ message: "Target rate is required" })
    .positive("Target rate must be greater than 0"),
  status: z.enum(shipmentStatusValues).default("requested"),
});

export type ShipmentInput = z.infer<typeof shipmentSchema>;
