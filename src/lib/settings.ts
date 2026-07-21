import { eq } from "drizzle-orm";

import { db } from "@/db";
import { appSettings } from "@/db/schema";
import {
  DEFAULT_SIGN_OFF,
  DEFAULT_WRITING_STYLE,
  SETTINGS_ID,
} from "@/lib/settings-defaults";

export type Settings = {
  writingStyle: string;
  signOffName: string;
};

// Reads the single settings row. Returns the code-level defaults when no row
// exists yet (the table starts empty; the first save seeds it).
export async function getSettings(): Promise<Settings> {
  const [row] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.id, SETTINGS_ID))
    .limit(1);

  return {
    writingStyle: row?.writingStyle ?? DEFAULT_WRITING_STYLE,
    signOffName: row?.signOffName ?? DEFAULT_SIGN_OFF,
  };
}

// Upserts the single settings row (keyed on the fixed SETTINGS_ID).
export async function saveSettings(data: Settings): Promise<void> {
  await db
    .insert(appSettings)
    .values({ id: SETTINGS_ID, ...data })
    .onConflictDoUpdate({
      target: appSettings.id,
      set: { ...data, updatedAt: new Date() },
    });
}
