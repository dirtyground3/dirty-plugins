import { DirtyPlugins, PLUGIN_ID, React, ui } from "../runtime";
import { StrategyRow } from "./StrategyRow";
import type { ReactNode } from "react";
import type { Workflow } from "../workflow";
import type { Settings, UpdateMode } from "../types";

interface TaggerSource {
  endpoint: string;
  name: string;
}

/** The stash-box sources configured in Stash, shared by both actions. */
function useSources(visible: boolean) {
  const [sources, setSources] = React.useState<TaggerSource[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [attempt, retry] = React.useState(0);
  React.useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    setError("");
    DirtyPlugins.graphql<{ configuration: { general: { stashBoxes: TaggerSource[] } } }>(
      "query DirtyTidyTaggers { configuration { general { stashBoxes { endpoint name } } } }",
    )
      .then(data => {
        if (active) setSources(data.configuration.general.stashBoxes);
      })
      .catch(() => {
        if (active) setError("Could not load stash-box sources.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attempt, visible]);
  return { sources, loading, error, retry: () => retry(value => value + 1) };
}
type Sources = ReturnType<typeof useSources>;

interface Action {
  title: string;
  enabled: "tagUpdateEnabled" | "performerUpdateEnabled";
  endpoint: "taggerEndpoint" | "performerEndpoint";
  mode: "tagUpdateMode" | "performerUpdateMode";
  sourceHelp: string;
  modes: Record<UpdateMode, [label: string, help: string]>;
  notes: string;
  operation: "updateTags" | "updatePerformers";
  refreshLabel: string;
  description: string;
}

const ACTIONS: Record<"tags" | "performers", Action> = {
  tags: {
    title: "Update scene tags",
    enabled: "tagUpdateEnabled",
    endpoint: "taggerEndpoint",
    mode: "tagUpdateMode",
    sourceHelp: "Scenes are matched by their stash ID for this source, or else by file fingerprints.",
    modes: {
      merge: ["Merge: add the source's tags", "Existing tags are always kept."],
      replace: [
        "Replace: use exactly the source's tags",
        "Tags the source does not have are removed from matched scenes. Unmatched scenes, and scenes whose source " +
          "has no tags, are left unchanged.",
      ],
    },
    notes:
      "Tags are fetched in batches and successful checks are cached for one day. Missing local tags are created; " +
      "unmatched or ambiguous scenes are skipped.",
    operation: "updateTags",
    refreshLabel: "Refresh tags now",
    description: "refresh all scene tags (ignore one-day cache)",
  },
  performers: {
    title: "Update performer details",
    enabled: "performerUpdateEnabled",
    endpoint: "performerEndpoint",
    mode: "performerUpdateMode",
    sourceHelp:
      "Only performers linked to this source by a stash ID are updated. Details include gender, birth and death " +
      "dates, country, ethnicity, eye and hair colour, height, measurements, career, tattoos, piercings, aliases " +
      "and URLs.",
    modes: {
      merge: ["Merge: fill in empty details", "Existing details are kept. Missing aliases and URLs are added."],
      replace: [
        "Replace: use the source's details",
        "The source's values overwrite existing ones; details the source leaves empty are kept. Aliases and URLs " +
          "become the source's lists.",
      ],
    },
    notes:
      "Names and images never change. Details are fetched in batches and successful checks are cached for one day.",
    operation: "updatePerformers",
    refreshLabel: "Refresh performers now",
    description: "refresh all performer details (ignore one-day cache)",
  },
};

function SourceUpdate({
  workflow,
  trigger,
  action,
  sources: { sources, loading, error, retry },
}: {
  workflow: Workflow;
  trigger?: ReactNode;
  action: Action;
  sources: Sources;
}) {
  const { draft, savedSettings } = workflow.state;
  const [refreshing, setRefreshing] = React.useState(false);
  const [refreshError, setRefreshError] = React.useState("");
  const mounted = React.useRef(true);
  const [open, setOpen] = React.useState(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const enabled = draft[action.enabled];
  const endpoint = draft[action.endpoint];
  const mode = draft[action.mode];
  const selected = sources.find(source => source.endpoint === endpoint);
  const change = (update: Partial<Settings>) => workflow.changed(update, false);
  const pending = [action.enabled, action.endpoint, action.mode].some(key => draft[key] !== savedSettings[key]);
  const blocked =
    refreshing || loading || Boolean(error) || !enabled || !selected || pending || workflow.state.busy === "tags";
  async function refresh() {
    if (blocked) return;
    setRefreshing(true);
    setRefreshError("");
    try {
      const result = await DirtyPlugins.graphql<{ runPluginTask: string }>(
        "mutation DirtyTidyRefreshTags($pluginId:ID!,$description:String,$args:Map){runPluginTask(plugin_id:$pluginId,description:$description,args_map:$args)}",
        {
          pluginId: PLUGIN_ID,
          description: "DirtyTasks: organization: " + action.description,
          args: { task: "organization", mode: action.operation, force: true },
        },
      );
      if (!result.runPluginTask) throw new Error("Stash did not return a task ID.");
      if (mounted.current)
        DirtyPlugins.ui.notify("DirtyTasks refresh queued as Stash job " + result.runPluginTask + ".");
    } catch {
      if (mounted.current) setRefreshError("Could not queue the refresh. Try again.");
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }
  const id = "dirty-tidy-" + action.operation;
  return (
    <StrategyRow
      trigger={trigger}
      title={action.title}
      detail={
        selected
          ? "stash-box: " + selected.name + " · " + (mode === "replace" ? "replace" : "merge")
          : "Choose a stash-box source"
      }
      enabled={enabled}
      onEnabled={value => {
        change({ [action.enabled]: value });
        if (value) setOpen(true);
      }}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <ui.Field
        id={id + "-source"}
        label="Source"
        help={action.sourceHelp}
        error={error || (enabled && !endpoint ? "Choose a stash-box source." : "")}
      >
        <select
          aria-label={action.title + " source"}
          className="form-control dirty-ui-select"
          disabled={loading}
          value={endpoint}
          onChange={event => change({ [action.endpoint]: event.target.value })}
        >
          <option value="">{loading ? "Loading sources…" : "Choose a source"}</option>
          {endpoint && !selected && <option value={endpoint}>Saved source (unavailable)</option>}
          {sources.map(source => (
            <option key={source.endpoint} value={source.endpoint}>
              {"stash-box: " + (source.name || source.endpoint)}
            </option>
          ))}
        </select>
      </ui.Field>
      {(error || (!loading && !selected)) && (
        <ui.Button compact onClick={retry}>
          {error ? "Retry sources" : "Reload sources"}
        </ui.Button>
      )}
      {!loading && !error && sources.length === 0 && (
        <p className="dirty-tidy-help">Add a stash-box source in Stash Settings → Metadata Providers.</p>
      )}
      <ui.Field id={id + "-mode"} label="Existing values" help={action.modes[mode][1]}>
        <select
          aria-label={action.title + " existing values"}
          className="form-control dirty-ui-select"
          value={mode}
          onChange={event => change({ [action.mode]: event.target.value as UpdateMode })}
        >
          {(Object.keys(action.modes) as UpdateMode[]).map(value => (
            <option key={value} value={value}>
              {action.modes[value][0]}
            </option>
          ))}
        </select>
      </ui.Field>
      <p className="dirty-tidy-help">{action.notes}</p>
      <div className="dirty-ui-control-row">
        <ui.Button
          busy={refreshing}
          disabled={blocked}
          title={pending ? "Waiting for these settings to save" : undefined}
          onClick={refresh}
        >
          {action.refreshLabel}
        </ui.Button>
        <span className="dirty-tidy-help">Ignores the one-day cache and uses the saved settings.</span>
      </div>
      {refreshError && (
        <p className="dirty-ui-text-error" role="alert">
          {refreshError}
        </p>
      )}
    </StrategyRow>
  );
}

export function TagUpdate({
  workflow,
  triggers,
  active,
}: {
  active: boolean;
  workflow: Workflow;
  triggers?: Record<string, ReactNode>;
}) {
  const sources = useSources(active);
  return (
    <React.Fragment>
      <SourceUpdate workflow={workflow} trigger={triggers?.tags} action={ACTIONS.tags} sources={sources} />
      <SourceUpdate workflow={workflow} trigger={triggers?.performers} action={ACTIONS.performers} sources={sources} />
    </React.Fragment>
  );
}
