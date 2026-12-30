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
  // The guide opens by itself on the first visit; the ? beside the tabs and &guide=1 in the address open it again.
  const [guide, setGuide] = React.useState<"" | "first" | "again">("");
  function closeGuide() {
    setGuide("");
    // If this is not saved, the guide shows once more on the next visit.
    if (guide === "first") hub.runPluginOperation(PLUGIN_ID, { mode: "closeGuide" }).catch(() => {});
  }
  const load = React.useCallback(async () => {
    setError("");
    try {
      const result = await hub.runPluginOperation<{ guide?: boolean }>(PLUGIN_ID, { mode: "migrationStatus" });
      if (!mounted.current) return;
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
  function trigger(key: ScheduledAction, label: string) {
    const owner: TaskTab =
      key === "tags" || key === "performers" ? "tags" : key === "backup" ? "backup" : "organization";
    const value = execution.draft[key];
    const schedule = execution.draft.schedules[key];
    type Choice = { mode: RunMode; schedule?: Schedule };
    function apply(choice: Choice) {
      execution.setDraft(current => {
        const next = { ...current, [key]: choice.mode, schedules: { ...current.schedules } };
        if (choice.schedule) next.schedules[key] = choice.schedule;
        else delete next.schedules[key];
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
        value={value}
        schedule={schedule}
        disabled={execution.status.state === "loading"}
        onChange={mode => change(mode)}
        onSchedule={next => change("schedule", next)}
      />
    );
  }
  React.useEffect(() => () => onDirty.current?.(PLUGIN_ID, false), []);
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
        executionModes={{ move: execution.draft.move, rename: execution.draft.rename }}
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
      <TaskPanel active={tab.active} tab="encoding">
        <Encoding
          history={history}
          active={tab.active === "encoding"}
          configuration={asObject(props.configuration.encoding)}
          onDirtyChange={encodingDirty}
        />
      </TaskPanel>
      <TaskPanel active={tab.active} tab="backup">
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
