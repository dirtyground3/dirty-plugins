import { React, DirtyPlugins, PLUGIN_ID } from "./runtime";
import { createWorkflow, type Workflow } from "./workflow";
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
      getSettings: () => DirtyPlugins.getPluginSettings(PLUGIN_ID),
      runPreview: (settings, overrides) =>
        DirtyPlugins.runPluginOperation<Preview>(PLUGIN_ID, { mode: "preview", settings, overrides }),
      configurePlugin: settings => DirtyPlugins.configurePlugin(PLUGIN_ID, settings),
      queueExecution: async (strategyHash, planDigest) => {
        const data = await DirtyPlugins.graphql<{ runPluginTask: string }>(
          "mutation DirtyTidyExecute($pluginId:ID!,$description:String,$args:Map){runPluginTask(plugin_id:$pluginId,description:$description,args_map:$args)}",
          {
            pluginId: PLUGIN_ID,
            description: "DirtyTasks: organization: apply confirmed file organization plan",
            args: {
              task: "organization",
              mode: "execute",
              expectedStrategyHash: strategyHash,
              expectedPlanDigest: planDigest,
            },
          },
        );
        return data.runPluginTask;
      },
      notify: message => DirtyPlugins.ui.notify(message),
    });
  const workflow = ref.current;
  React.useEffect(() => {
    const unsubscribe = workflow.subscribe(() => {
      if (mounted.current) render(value => value + 1);
    });
    void workflow.load().then(() => {
      if (latest.current.executionMode) workflow.setRunMode(latest.current.executionMode);
    });
    return () => {
      mounted.current = false;
      workflow.destroy();
      unsubscribe();
      latest.current.onDirtyChange?.(PLUGIN_ID, false);
      latest.current.onTagsDirtyChange?.(false);
    };
  }, []);
  React.useEffect(() => {
    if (props.executionMode) workflow.setRunMode(props.executionMode);
  }, [props.executionMode]);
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
    props.onDirtyChange?.(PLUGIN_ID, dirty);
    props.onTagsDirtyChange?.(tagsDirty);
  }, [props.onDirtyChange, props.onTagsDirtyChange, dirty, tagsDirty]);
  return workflow;
}
