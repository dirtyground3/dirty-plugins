import { hub, queueTask, React, ui } from "../../runtime";
import { StrategyRow } from "./StrategyRow";
import type { ReactNode } from "react";
import { missingChoice, parseSkippedFields, PERFORMER_FIELDS } from "../domain/settings";
import type { Workflow } from "../workflow";
import type { Settings, UpdateMode } from "../types";

/** The last entry of the list of sources, which reads them again instead of being chosen. */
const RELOAD = "reload";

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
    hub
      .graphql<{ configuration: { general: { stashBoxes: TaggerSource[] } } }>(
        "query DirtyTasksTaggers { configuration { general { stashBoxes { endpoint name } } } }",
      )
      .then(data => {
        if (active) setSources(data.configuration.general.stashBoxes);
      })
      .catch(() => {
        if (active) setError("Could not load stash-box sources. Open the list to reload them.");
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
  /** The details this action can leave alone. */
  skipped?: "performerSkippedFields";
  createMissing?: "tagCreateMissing";
  sourceHelp: string;
  modes: Record<UpdateMode, [label: string, help?: string]>;
  notes?: string;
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
    createMissing: "tagCreateMissing",
    sourceHelp: "Only scenes with a StashID from this source are updated.",
    modes: {
      merge: ["Merge: add the source's tags"],
      replace: [
        "Replace: use exactly the source's tags",
        "Removes tags the source does not have. A scene without tags at the source keeps its own.",
      ],
    },
    notes: "Automatic runs check an unchanged scene at most once a day.",
    operation: "updateTags",
    refreshLabel: "Refresh tags now",
    description: "refresh all scene tags",
  },
  performers: {
    title: "Update performer details",
    enabled: "performerUpdateEnabled",
    endpoint: "performerEndpoint",
    mode: "performerUpdateMode",
    skipped: "performerSkippedFields",
    sourceHelp: "Only performers with a StashID from this source are updated.",
    modes: {
      merge: ["Merge: fill in empty details"],
      replace: [
        "Replace: use the source's details",
        "The source's values overwrite existing ones; details the source leaves empty are kept. Aliases and URLs " +
          "become the source's lists.",
      ],
    },
    operation: "updatePerformers",
    refreshLabel: "Refresh performers now",
    description: "refresh all performer details",
  },
};

function DetailChoice({ id, skipped, onChange }: { id: string; skipped: string[]; onChange(skipped: string[]): void }) {
  const none = skipped.length === PERFORMER_FIELDS.length;
  return (
    <div role="group" aria-labelledby={id}>
      <div className="dirty-tasks-details-heading">
        <strong id={id}>Details to update</strong>
        <ui.Button
          compact
          tone="quiet"
          onClick={() => onChange(skipped.length ? [] : PERFORMER_FIELDS.map(([key]) => key))}
        >
          {skipped.length ? "Select all" : "Clear all"}
        </ui.Button>
      </div>
      <div className="dirty-tasks-details">
        {PERFORMER_FIELDS.map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={!skipped.includes(key)}
              onChange={event =>
                onChange(event.target.checked ? skipped.filter(item => item !== key) : [...skipped, key])
              }
            />
            {label}
          </label>
        ))}
      </div>
      {none && (
        <p className="dirty-ui-text-error" role="alert">
          Choose at least one detail.
        </p>
      )}
    </div>
  );
}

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
  const skipped = action.skipped ? draft[action.skipped] : [];
  const pending =
    [action.enabled, action.endpoint, action.mode, action.createMissing].some(
      key => key && draft[key] !== savedSettings[key],
    ) ||
    (action.skipped && String(skipped) !== String(savedSettings[action.skipped]));
  const missing = missingChoice(enabled, endpoint, skipped);
  const blocked =
    refreshing || loading || Boolean(error) || !enabled || !selected || pending || workflow.state.busy === "tags";
  async function refresh() {
    if (blocked) return;
    setRefreshing(true);
    setRefreshError("");
    try {
      const jobId = await queueTask("organization", action.description, { mode: action.operation, force: true });
      if (mounted.current) hub.ui.notify("DirtyTasks refresh queued as Stash job " + jobId + ".");
    } catch {
      if (mounted.current) setRefreshError("Could not queue the refresh. Try again.");
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }
  const id = "dirty-tasks-organization-" + action.operation;
  return (
    <StrategyRow
      trigger={trigger}
      title={action.title}
      detail={
        selected
          ? "stash-box: " +
            selected.name +
            " · " +
            (mode === "replace" ? "replace" : "merge") +
            (skipped.length
              ? " · " + (PERFORMER_FIELDS.length - skipped.length) + " of " + PERFORMER_FIELDS.length + " details"
              : "")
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
      <div className="dirty-tasks-catalogue-settings">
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
            onChange={({ target: { value } }) => (value === RELOAD ? retry() : change({ [action.endpoint]: value }))}
          >
            <option value="">{loading ? "Loading sources…" : "Choose a source"}</option>
            {endpoint && !selected && <option value={endpoint}>Saved source (unavailable)</option>}
            {sources.map(source => (
              <option key={source.endpoint} value={source.endpoint}>
                {"stash-box: " + (source.name || source.endpoint)}
              </option>
            ))}
            <option value={RELOAD}>Reload sources</option>
          </select>
        </ui.Field>
        {!loading && !error && sources.length === 0 && (
          <p className="dirty-tasks-organization-help">
            Add a stash-box source in Stash Settings → Metadata Providers.
          </p>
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
        {action.skipped && (
          <DetailChoice
            id={id + "-details"}
            skipped={skipped}
            onChange={value => change({ performerSkippedFields: parseSkippedFields(value) })}
          />
        )}
        {action.createMissing && (
          <ui.SettingsToggle
            label="Create tags that Stash doesn't have yet"
            checked={draft[action.createMissing]}
            onChange={value => change({ tagCreateMissing: value })}
          />
        )}
        {action.notes && <p className="dirty-tasks-organization-help">{action.notes}</p>}
        <div className="dirty-ui-control-row">
          <ui.Button
            busy={refreshing}
            disabled={blocked}
            title={missing ? "Choose " + missing : pending ? "Waiting for these settings to save" : undefined}
            onClick={refresh}
          >
            {action.refreshLabel}
          </ui.Button>
        </div>
        {refreshError && (
          <p className="dirty-ui-text-error" role="alert">
            {refreshError}
          </p>
        )}
      </div>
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
