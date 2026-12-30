import { hub, React, PLUGIN_ID } from "./runtime";

// Restoring the saved value cancels the debounce, so no successful write will
// clear the previous validation message. Keep actual save/load errors visible.
export function useSaveError({
  error,
  invalid,
  status,
}: {
  error: string;
  invalid: string;
  status: { state: string };
}) {
  const validation = React.useRef("");
  if (status.state === "invalid" && error === invalid) validation.current = invalid;
  else if (!error || status.state === "error") validation.current = "";
  return error === validation.current ? "" : error;
}

type Section = "organization" | "encoding" | "execution" | "backup";
const revisions: Partial<Record<Section, number>> = {};

export async function loadSettings(section: Section): Promise<Record<string, unknown>> {
  // Until this answers, the page shows older settings that must not replace the stored ones.
  delete revisions[section];
  const result = await hub.runPluginOperation<{ settings: Record<string, unknown>; revision: number }>(PLUGIN_ID, {
    mode: "getTaskSettings",
    section,
  });
  revisions[section] = result.revision;
  return result.settings;
}

export async function saveSettings(section: Section, settings: Record<string, unknown>) {
  // A revision fetched here would belong to settings that this page never showed.
  if (revisions[section] === undefined) throw new Error("The saved settings did not load. Reload the page and retry.");
  const result = await hub.runPluginOperation<{ settings: Record<string, unknown>; revision: number }>(PLUGIN_ID, {
    mode: "saveTaskSettings",
    section,
    settings,
    expectedRevision: revisions[section],
  });
  revisions[section] = result.revision;
  hub.notifyConfigurationChanged(PLUGIN_ID, { preserveSettingsPage: true });
  return result;
}
