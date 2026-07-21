"use server";

import { revalidatePath } from "next/cache";

import { saveSettings } from "@/lib/settings";
import { settingsSchema } from "@/lib/validations/settings";

export async function updateSettings(input: unknown) {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Invalid settings" };
  }

  try {
    await saveSettings(parsed.data);
    revalidatePath("/settings");
    return { ok: true };
  } catch {
    return { error: "Failed to save settings" };
  }
}
