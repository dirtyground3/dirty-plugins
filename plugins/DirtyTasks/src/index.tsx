import { showMissingHub } from "../../DirtyPlugins/src/shared/missingHub";
import type { ComponentType, ReactNode } from "react";
import { hub, PluginApi, React, ui, PLUGIN_ID } from "./runtime";
import type { PanelProps } from "../../DirtyPlugins/src/types";
import { ScanMonitor } from "./ScanMonitor";
import { ScheduleMonitor } from "./schedules";

// Every Stash page asks about missed schedules and reports finished Scans; the
// server runs the tasks. The panel loads when the DirtyTasks settings open.
let panel: Promise<ComponentType<PanelProps>> | null = null;
/** Load the panel once; a failed load is retried by the next call. */
function loadPanel() {
  if (!panel)
    panel = import("./Panel").then(
      module => module.Settings,
      error => {
        panel = null;
        throw error;
      },
    );
  return panel;
}

function Settings(props: PanelProps) {
  const [Panel, setPanel] = React.useState<ComponentType<PanelProps> | null>(null);
  const [error, setError] = React.useState("");
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    let active = true;
    loadPanel().then(
      component => {
        if (active) setPanel(() => component);
      },
      failure => {
        if (active) setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  if (Panel) return <Panel {...props} />;
  if (error)
    return (
      <ui.StateView
        title="DirtyTasks settings did not load"
        detail={hub.captureEnabled(window.location.search) ? "Details hidden" : error}
        actions={
          <ui.Button
            onClick={() => {
              setError("");
              setAttempt(value => value + 1);
            }}
          >
            Retry
          </ui.Button>
        }
      />
    );
  return <ui.StateView title="Loading task settings…" />;
}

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
