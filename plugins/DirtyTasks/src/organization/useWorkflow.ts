import { React, hub, queueTask, runTask } from "../runtime";
import { loadSettings, saveSettings } from "../settings";
import { createWorkflow, type Workflow } from "./workflow";
import type { RunMode } from "../execution";
import type { Preview, SettingsProps } from "./types";

export function useWorkflow(props: SettingsProps): Workflow {
  const ref = React.useRef<Workflow | null>(null),
    mounted = React.useRef(true);
  const latest = React.useRef(props);
  latest.current = props;
  const [, render] = React.useState(0);
  if (!ref.current)
    ref.current = createWorkflow(props.configuration, {
      history: props.history,
      getSettings: () => loadSettings("organization"),
      runPreview: settings => runTask<Preview>("organization", "preview", { settings }),
      configurePlugin: settings => saveSettings("organization", settings),
      queueExecution: (strategyHash, planDigest) =>
        queueTask("organization", "apply confirmed file organization plan", {
          mode: "execute",
          expectedStrategyHash: strategyHash,
          expectedPlanDigest: planDigest,
        }),
      notify: message => hub.ui.notify(message),
    });
  const workflow = ref.current;
  // Like on the server, the first enabled action that runs by itself decides.
  const { moveEnabled, renameEnabled } = workflow.state.draft;
  const modes = props.executionModes;
  const running = (enabled: boolean, mode?: RunMode) => (enabled && mode !== "manual" ? mode : undefined);
  const runMode: RunMode | undefined =
    modes && (running(moveEnabled, modes.move) || running(renameEnabled, modes.rename) || "manual");
  const latestMode = React.useRef(runMode);
  latestMode.current = runMode;
  React.useEffect(() => {
    const unsubscribe = workflow.subscribe(() => {
      if (mounted.current) render(value => value + 1);
    });
    void workflow.load().then(() => {
      if (latestMode.current) workflow.setRunMode(latestMode.current);
    });
    return () => {
      mounted.current = false;
      workflow.destroy();
      unsubscribe();
      latest.current.onDirtyChange?.(false);
      latest.current.onTagsDirtyChange?.(false);
    };
  }, []);
  React.useEffect(() => {
    if (runMode) workflow.setRunMode(runMode);
  }, [runMode]);
  const { busy, draft, catalogueError } = workflow.state;
  const tagsDirty = workflow.tagsDirty() || busy === "tags";
  const dirty = workflow.strategyDirty() || (!props.onTagsDirtyChange && tagsDirty);
  // Share the workflow's single writer and revision with Save and approval.
  React.useEffect(() => {
    if (busy || catalogueError || !workflow.pendingCatalogue()) return;
    const timer = window.setTimeout(() => workflow.saveTags(), 500);
    return () => window.clearTimeout(timer);
  }, [workflow, busy, draft, catalogueError]);
  React.useEffect(() => {
    props.onDirtyChange?.(dirty);
    props.onTagsDirtyChange?.(tagsDirty);
  }, [props.onDirtyChange, props.onTagsDirtyChange, dirty, tagsDirty]);
  return workflow;
}
