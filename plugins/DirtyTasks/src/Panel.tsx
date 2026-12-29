import { hub, React, ui, PLUGIN_ID } from "./runtime";
import { constants } from "@generated/dirtyTasks.settings";
import { asObject } from "../../DirtyPlugins/src/shared/values";
import type { PanelProps } from "../../DirtyPlugins/src/types";
import { Settings as Organization } from "./organization/components/Settings";
import { Settings as Encoding } from "./encoding/components/Settings";
import { loadSettings, saveSettings } from "./settings";
import { TriggerSelect } from "./TriggerSelect";
import { OrganizationRecovery } from "./OrganizationRecovery";
import { Backup } from "./Backup";
import { Guide } from "./Guide";
import { createTaskHistory, type TaskTab } from "./history";
import { TaskPanel, TaskTabs, useTaskTab } from "./TaskTabs";
import { SCHEDULES_CHANGED } from "./events";
import {
  DEFAULT_SCHEDULE,
  normalizeExecution,
  type ExecutionSettings,
  type OrganizationAction,
  type ScheduledAction,
  type RunMode,
  type Schedule,
} from "./execution";

export function Settings(props: PanelProps) {
  const mounted = React.useRef(true);
  const panel = React.useRef<HTMLDivElement>(null);
  const tab = useTaskTab();
  const [, refresh] = React.useState(0);
  const [history] = React.useState(createTaskHistory);
  const pending = React.useRef({
    organization: false,
    tags: false,
    encoding: false,
    execution: false,
    backup: false,
  });
  const onDirty = React.useRef(props.onDirtyChange);
  onDirty.current = props.onDirtyChange;
  const report = React.useCallback((section: keyof typeof pending.current, dirty: boolean) => {
    if (pending.current[section] !== dirty && mounted.current) refresh(value => value + 1);
    pending.current[section] = dirty;
    onDirty.current?.(PLUGIN_ID, Object.values(pending.current).some(Boolean));
  }, []);
  const execution = hub.react.useSettingsDraft<ExecutionSettings, Record<string, unknown>, ExecutionSettings, unknown>({
    initialValue: normalizeExecution(asObject(props.configuration.execution || constants.execution.defaultSettings)),
    load: () => loadSettings("execution"),
    onLoaded: () => history.reset("execution"),
    normalize: normalizeExecution,
    validate: () => "",
    comparable: JSON.stringify,
    serialize: value => ({ ...value }),
    save: value => saveSettings("execution", value),
    // This tab's scheduler checks again at once, instead of at its next due time.
    onSaved: () => window.dispatchEvent(new Event(SCHEDULES_CHANGED)),
    delay: 500,
    onDirtyChange: dirty => report("execution", dirty),
  });
  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState("");
  const [migration, setMigration] = React.useState<{
    removedDeleteRules?: number;
    discardedReviews?: number;
    imported?: boolean;
    dismissed?: boolean;
    guide?: boolean;
  }>();
  // The guide opens by itself on the first visit; the ? beside the tabs and &guide=1 in the address open it again.
  const [guide, setGuide] = React.useState<"" | "first" | "again">("");
  function closeGuide() {
    setGuide("");
    // If this is not saved, the guide shows once more on the next visit.
    if (guide === "first") hub.runPluginOperation(PLUGIN_ID, { mode: "closeGuide" }).catch(() => {});
  }
  const dismissMigration = React.useCallback(() => {
    setMigration(current => ({ ...current, dismissed: true }));
    hub.runPluginOperation(PLUGIN_ID, { mode: "dismissMigrationNotice" }).catch(() => {
      if (mounted.current) setMigration(current => ({ ...current, dismissed: false }));
    });
  }, []);
  const load = React.useCallback(async () => {
    setError("");
    try {
      const result = await hub.runPluginOperation<typeof migration>(PLUGIN_ID, { mode: "migrationStatus" });
      if (!mounted.current) return;
      setMigration(result);
      const search = window.location.search;
      const first = result?.guide && !hub.captureEnabled(search);
      if (first || new URLSearchParams(search).get("guide") === "1") {
        tab.select("organization");
        setGuide(first ? "first" : "again");
      }
      setReady(true);
    } catch (failure) {
      if (!mounted.current) return;
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);
  React.useEffect(() => {
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);
  const organizationDirty = React.useCallback((dirty: boolean) => report("organization", dirty), [report]);
  const tagsDirty = React.useCallback((dirty: boolean) => report("tags", dirty), [report]);
  const encodingDirty = React.useCallback((dirty: boolean) => report("encoding", dirty), [report]);
  const backupDirty = React.useCallback((dirty: boolean) => report("backup", dirty), [report]);
  // A trigger belongs to just one action. Undoing it must not replace another tab's settings.
  function trigger(key: ScheduledAction | `encoding:${string}`, label: string) {
    const ruleId = key.startsWith("encoding:") ? key.slice("encoding:".length) : "";
    const owner: TaskTab = ruleId
      ? "encoding"
      : key === "tags" || key === "performers"
        ? "tags"
        : key === "backup"
          ? "backup"
          : "organization";
    const value = ruleId ? execution.draft.encoding[ruleId] : execution.draft[key as ScheduledAction];
    const schedule = execution.draft.schedules[key];
    type Choice = { mode?: RunMode; schedule?: Schedule };
    function apply(choice: Choice) {
      execution.setDraft(current => {
        const next = { ...current, schedules: { ...current.schedules } };
        if (choice.schedule) next.schedules[key] = choice.schedule;
        else delete next.schedules[key];
        if (ruleId) {
          next.encoding = { ...current.encoding };
          if (choice.mode) next.encoding[ruleId] = choice.mode;
          else delete next.encoding[ruleId];
        } else next[key as ScheduledAction] = choice.mode || "manual";
        return next;
      });
    }
    function change(mode: RunMode, nextSchedule = schedule) {
      const next = {
        mode,
        schedule:
          mode === "schedule" && !nextSchedule
            ? { ...DEFAULT_SCHEDULE, days: [...DEFAULT_SCHEDULE.days] }
            : nextSchedule,
      };
      history.record<Choice>(owner, { mode: value, schedule }, next, apply, "execution");
      apply(next);
    }
    return (
      <TriggerSelect
        key={key}
        label={label}
        value={value || "manual"}
        schedule={schedule}
        disabled={execution.status.state === "loading"}
        onChange={mode => change(mode)}
        onSchedule={next => change("schedule", next)}
      />
    );
  }
  React.useEffect(() => () => onDirty.current?.(PLUGIN_ID, false), []);
  ui.usePageTitle("DirtyTasks", "Settings");
  if (error)
    return (
      <ui.StateView
        title="DirtyTasks needs attention"
        detail={hub.captureEnabled(window.location.search) ? "Details hidden" : error}
        actions={<ui.Button onClick={load}>Retry</ui.Button>}
      />
    );
  if (!ready) return <ui.StateView title="Loading task settings…" />;
  return (
    <div className="dirty-tasks" ref={panel}>
      {migration?.imported && !migration.dismissed && (
        <div className="dirty-ui-toolbar" role="status">
          <span>
            Existing task settings imported.
            {migration.removedDeleteRules ? " Removed Delete rules: " + migration.removedDeleteRules + "." : ""}
            {migration.discardedReviews ? " Discarded pending reviews: " + migration.discardedReviews + "." : ""}
          </span>
          <span className="dirty-ui-spacer" />
          <ui.IconButton ariaLabel="Dismiss import summary" fallback="×" onClick={dismissMigration} />
        </div>
      )}
      <div className="dirty-tasks-tabbar">
        <TaskTabs {...tab} history={history} panel={panel} dirty={pending.current} />
        <ui.IconButton compact ariaLabel="How DirtyTasks works" fallback="?" onClick={() => setGuide("again")} />
      </div>
      {guide && <Guide {...tab} onClose={closeGuide} />}
      {(execution.dirty || execution.error) && (
        <div className="dirty-ui-toolbar">
          <ui.SaveStatus
            state={execution.error ? "error" : "pending"}
            message={execution.error || "Saving automation settings…"}
          />
          {execution.error && <ui.Button onClick={() => execution.reload()}>Reload automation settings</ui.Button>}
        </div>
      )}
      <Organization
        active={tab.active}
        recovery={<OrganizationRecovery />}
        history={history}
        onTagsDirtyChange={tagsDirty}
        configuration={asObject(props.configuration.organization)}
        onDirtyChange={organizationDirty}
        executionMode={[execution.draft.move, execution.draft.rename].find(mode => mode !== "manual") || "manual"}
        triggers={Object.fromEntries(
          (["move", "rename", "tags", "performers"] as OrganizationAction[]).map(key => [
            key,
            trigger(
              key,
              {
                move: "Move into folders",
                rename: "Rename files",
                tags: "Update scene tags",
                performers: "Update performer details",
              }[key],
            ),
          ]),
        )}
      />
      <TaskPanel
        active={tab.active}
        tab="encoding"
        description="Creates new versions of your videos, added to the same scene by default. You can delete the originals manually in a second step."
      >
        <Encoding
          history={history}
          active={tab.active === "encoding"}
          configuration={asObject(props.configuration.encoding)}
          onDirtyChange={encodingDirty}
          renderTrigger={rule => trigger(`encoding:${rule.id}`, rule.name)}
        />
      </TaskPanel>
      <TaskPanel
        active={tab.active}
        tab="backup"
        description="Save the Stash database and the parts you choose into one zip, through Stash's task queue."
      >
        <Backup
          history={history}
          configuration={asObject(props.configuration.backup)}
          onDirtyChange={backupDirty}
          trigger={trigger("backup", "Back up library data")}
        />
      </TaskPanel>
    </div>
  );
}
