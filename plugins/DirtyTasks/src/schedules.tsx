import { hub, React, ui } from "../../DirtyPlugins/src/shared/host";
import { SCHEDULES_CHANGED } from "./events";

interface Missed {
  key: string;
  label: string;
  slot: number;
}
interface ScheduleCheck {
  missed: Missed[];
}

const slotKey = (item: Missed) => item.key + "@" + item.slot;
const when = (slot: number) =>
  new Date(slot * 1000).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Asks once per page load which slots were missed. The server runs due slots
 * during any Stash call, so the page starts no timer. */
function useSchedules() {
  const mounted = React.useRef(true);
  const running = React.useRef(false);
  const again = React.useRef(false);
  const [missed, setMissed] = React.useState<Missed[]>([]);
  const check = React.useCallback(async () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    try {
      const result = await hub.runPluginOperation<ScheduleCheck>("dirtyTasks", { mode: "checkSchedules" });
      if (mounted.current) setMissed(result.missed || []);
    } catch {
      // Stash may be restarting; the next page load asks again.
    } finally {
      running.current = false;
    }
    if (mounted.current && again.current) {
      again.current = false;
      void check();
    }
  }, []);
  React.useEffect(() => {
    const onChange = () => void check();
    void check();
    window.addEventListener(SCHEDULES_CHANGED, onChange);
    return () => {
      mounted.current = false;
      window.removeEventListener(SCHEDULES_CHANGED, onChange);
    };
  }, [check]);
  return { missed, check, setMissed };
}

function MissedSchedules({
  missed,
  onResolved,
}: {
  missed: Missed[];
  onResolved(items: Missed[], error?: string): void;
}) {
  const [skipped, setSkipped] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [closed, setClosed] = React.useState<string[]>([]);
  const visible = missed.filter(item => !closed.includes(slotKey(item)));
  if (!visible.length) return null;
  const selected = visible.filter(item => !skipped.includes(slotKey(item))).length;
  const resolve = async (run: boolean) => {
    setBusy(true);
    try {
      await hub.runPluginOperation("dirtyTasks", {
        mode: "resolveMissedSchedules",
        choices: visible.map(item => ({
          key: item.key,
          slot: item.slot,
          run: run && !skipped.includes(slotKey(item)),
        })),
      });
      onResolved(visible);
    } catch (error) {
      onResolved([], error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="dirty-ui-panel dirty-tasks-missed" role="dialog" aria-labelledby="dirty-tasks-missed-title">
      <div className="dirty-tasks-missed-heading">
        <strong id="dirty-tasks-missed-title">Missed scheduled tasks</strong>
        <ui.IconButton
          ariaLabel="Ask again later"
          fallback="×"
          compact
          onClick={() => setClosed(current => [...current, ...visible.map(slotKey)])}
        />
      </div>
      <p className="dirty-ui-field-help">Stash was not in use when these were due. Run them now?</p>
      {visible.map(item => (
        <ui.SettingsToggle
          key={slotKey(item)}
          checked={!skipped.includes(slotKey(item))}
          disabled={busy}
          label={item.label + " · " + when(item.slot)}
          onChange={value =>
            setSkipped(current => (value ? current.filter(key => key !== slotKey(item)) : [...current, slotKey(item)]))
          }
        />
      ))}
      <p className="dirty-ui-field-help">Unselected tasks wait for their next scheduled time.</p>
      <div className="dirty-ui-control-row">
        <ui.Button tone="quiet" disabled={busy} onClick={() => void resolve(false)}>
          Skip all
        </ui.Button>
        <ui.Button tone="primary" busy={busy} disabled={busy || !selected} onClick={() => void resolve(true)}>
          {selected === visible.length ? "Run now" : "Run selected"}
        </ui.Button>
      </div>
    </section>
  );
}

/** Mounted once per page: asks about missed schedules. */
export function ScheduleMonitor() {
  const schedules = useSchedules();
  // Documentation captures never show the prompt.
  if (hub.captureEnabled(window.location.search)) return null;
  return (
    <MissedSchedules
      missed={schedules.missed}
      onResolved={(items, error) => {
        if (error) hub.ui.notify("DirtyTasks could not run the missed tasks: " + error, "error");
        schedules.setMissed(current => current.filter(item => !items.some(done => slotKey(done) === slotKey(item))));
        void schedules.check();
      }}
    />
  );
}
