import { z } from "zod";

export const carrierStatusValues = ["active", "inactive"] as const;

export const carrierSchema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  mcNumber: z.string().trim().optional().or(z.literal("")),
  contactName: z.string().trim().optional().or(z.literal("")),
  email: z
    .string()
    .trim()
    .min(1, "Email is required")
    .email("Enter a valid email"),
  phone: z.string().trim().optional().or(z.literal("")),
  status: z.enum(carrierStatusValues).default("active"),
});

export type CarrierInput = z.infer<typeof carrierSchema>;
