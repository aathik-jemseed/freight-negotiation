import { z } from "zod";

export const settingsSchema = z.object({
  writingStyle: z
    .string()
    .trim()
    .min(1, "Writing style is required")
    .max(2000, "Keep the writing style under 2000 characters"),
  signOffName: z
    .string()
    .trim()
    .min(1, "Sign-off name is required")
    .max(120, "Keep the sign-off name under 120 characters"),
});

export type SettingsInput = z.infer<typeof settingsSchema>;
