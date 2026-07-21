import { getSettings } from "@/lib/settings";
import { SettingsForm } from "@/components/settings/settings-form";

export default async function SettingsPage() {
  const settings = await getSettings();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Configure how the AI writes to carriers.
        </p>
      </div>
      <SettingsForm defaultValues={settings} />
    </div>
  );
}
