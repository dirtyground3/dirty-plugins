import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { React, ui } from "../../DirtyPlugins/src/shared/host";
import { TASK_TABS, type TaskHistory, type TaskTab } from "./history";

const storedTab = "dirtyTasks.settings.tab";
export function useTaskTab() {
  const [active, setActive] = React.useState<TaskTab>(() => {
    try {
      const stored = window.localStorage?.getItem(storedTab);
      return TASK_TABS.find(([id]) => id === stored)?.[0] || "organization";
    } catch {
      return "organization";
    }
  });
  function select(tab: TaskTab) {
    setActive(tab);
    try {
      window.localStorage?.setItem(storedTab, tab);
    } catch {
      // Storage is optional.
    }
  }
  return { active, select };
}

export function TaskTabs(props: {
  active: TaskTab;
  select(tab: TaskTab): void;
  dirty: Record<TaskTab, boolean>;
  history: TaskHistory;
  panel: RefObject<HTMLDivElement | null>;
}) {
  const { active, history, panel } = props;
  React.useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && (key !== "y" || event.shiftKey)) return;
      const target = event.target as HTMLElement | null;
      if (target && target !== window.document?.body && !panel.current?.contains(target)) return;
      if (target?.isContentEditable || target?.closest?.('[role="dialog"], [role="combobox"], [type="search"]')) return;
      const direction = key === "y" || event.shiftKey ? "redo" : "undo";
      if (history.run(active, direction)) event.preventDefault();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [active, history, panel]);
  function navigate(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    const count = TASK_TABS.length;
    const next = { ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1 }[
      event.key
    ];
    if (next == null) return;
    event.preventDefault();
    const id = TASK_TABS[next][0];
    props.select(id);
    window.document?.getElementById("dirty-tasks-tab-" + id)?.focus();
  }
  return (
    <div className="nav nav-tabs dirty-plugins-tabs dirty-tasks-tabs" aria-label="Task settings" role="tablist">
      {TASK_TABS.map(([id, label], index) => (
        <button
          type="button"
          key={id}
          role="tab"
          id={"dirty-tasks-tab-" + id}
          aria-controls={"dirty-tasks-panel-" + id}
          aria-selected={active === id}
          className={"nav-link dirty-plugins-tab" + (active === id ? " active" : "")}
          tabIndex={active === id ? 0 : -1}
          onClick={() => props.select(id)}
          onKeyDown={event => navigate(event, index)}
        >
          {label}
          {props.dirty[id] && (
            <span className="dirty-tasks-unsaved" title="Unsaved changes">
              <span className="sr-only"> Unsaved changes</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

// Hidden panels stay mounted so drafts, ongoing saves and previews survive tab switches.
export function TaskPanel({
  tab,
  active,
  description,
  children,
}: {
  tab: TaskTab;
  active: TaskTab;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={"dirty-tasks-panel-" + tab}
      aria-labelledby={"dirty-tasks-tab-" + tab}
      hidden={tab !== active}
    >
      <ui.SettingsSection title={TASK_TABS.find(([id]) => id === tab)![1]} description={description}>
        {children}
      </ui.SettingsSection>
    </div>
  );
}
