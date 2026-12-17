import { hub, React } from "../../DirtyPlugins/src/shared/host";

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
  const result = await hub.runPluginOperation<{ settings: Record<string, unknown>; revision: number }>("dirtyTasks", {
    mode: "getTaskSettings",
    section,
  });
  revisions[section] = result.revision;
  return result.settings;
}

export async function saveSettings(section: Section, settings: Record<string, unknown>) {
  if (revisions[section] === undefined) await loadSettings(section);
  const result = await hub.runPluginOperation<{ settings: Record<string, unknown>; revision: number }>("dirtyTasks", {
    mode: "saveTaskSettings",
    section,
    settings,
    expectedRevision: revisions[section],
  });
  revisions[section] = result.revision;
  hub.notifyConfigurationChanged("dirtyTasks", { preserveSettingsPage: true });
  return result;
}
