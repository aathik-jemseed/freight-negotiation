import { z } from "zod";

export const carrierStatusValues = ["active", "inactive"] as const;

export const carrierSchema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  mcNumber: z.string().trim().optional().or(z.literal("")),
  contactName: z.string().trim().optional().or(z.literal("")),
  email: z
    .string()
    .trim()
    .email("Enter a valid email")
    .optional()
    .or(z.literal("")),
  phone: z.string().trim().optional().or(z.literal("")),
  status: z.enum(carrierStatusValues).default("active"),
  notes: z.string().trim().optional().or(z.literal("")),
});

export type CarrierInput = z.infer<typeof carrierSchema>;
