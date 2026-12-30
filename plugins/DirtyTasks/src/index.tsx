import { showMissingHub } from "../../DirtyPlugins/src/shared/missingHub";
import { lazyComponent } from "../../DirtyPlugins/src/shared/lazy";
import type { ReactNode } from "react";
import { hub, PluginApi, React, PLUGIN_ID } from "./runtime";
import type { PanelProps } from "../../DirtyPlugins/src/types";
import { ScanMonitor } from "./ScanMonitor";
import { ScheduleMonitor } from "./schedules";

// Every Stash page asks about missed schedules and reports finished Scans; the
// server runs the tasks. The panel loads when the DirtyTasks settings open.
const Settings = lazyComponent<PanelProps>(() => import("./Panel").then(module => module.Settings), {
  loading: "Loading task settings…",
  failed: "DirtyTasks settings did not load",
});

if (!hub) showMissingHub();
hub?.registerPlugin(PLUGIN_ID, () => {
  hub.registerSettingsPanel(PLUGIN_ID, Settings);
  PluginApi.patch.after("App", (...args) => (
    <React.Fragment>
      {args[args.length - 1] as ReactNode}
      <ScheduleMonitor />
      <ScanMonitor />
    </React.Fragment>
  ));
});
