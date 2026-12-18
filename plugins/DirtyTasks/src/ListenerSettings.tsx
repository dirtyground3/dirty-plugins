import { hub, React, ui } from "../../DirtyPlugins/src/shared/host";

interface Health {
  state: "starting" | "connected" | "reconnecting" | "offline" | "browser";
  failed?: boolean;
  issue?: keyof typeof issues;
  python?: string;
}

const issues = {
  launch: "Stash could not start a background process. Check service or container permissions, or choose Browser.",
  auth: "Stash rejected the connection. Sign in again and restart the listener.",
  certificate: "Python could not verify the Stash certificate. Check the server name and trusted certificates.",
  websocket: "Stash refused the job subscription. Check WebSocket support on the server or proxy.",
  network: "The job connection was lost. Python is reconnecting.",
};

const messages = {
  starting: "Connecting to Stash…",
  connected: "Connected · You can close the browser.",
  reconnecting: "Reconnecting to Stash… Keep a tab open until connected.",
  offline: "Offline · Keep a tab open or restart the listener.",
  browser: "Another session switched to Browser. Reload these settings.",
};

function ListenerStatus() {
  const [health, setHealth] = React.useState<Health>();
  const [retry, setRetry] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    let timer: number;
    async function check(restart = false) {
      let delay = 5000;
      try {
        const result = await hub.runPluginOperation<Health>("dirtyTasks", {
          mode: restart ? "restartListener" : "listenerStatus",
        });
        if (!active) return;
        setHealth(result);
        if (result.state === "starting") delay = 1500;
        if (result.state === "connected") delay = 15000;
      } catch {
        if (active) setHealth({ state: "offline" });
      }
      if (!active) return;
      setBusy(false);
      timer = window.setTimeout(() => void check(), delay);
    }
    void check(retry > 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [retry]);
  return (
    <div className="dirty-ui-control-row">
      <span role="status">
        {health?.python && "Python " + health.python + " · "}
        {health?.issue
          ? issues[health.issue]
          : health?.failed
            ? "Could not check or queue tasks. Check the Stash logs and restart the listener."
            : health
              ? messages[health.state]
              : "Checking connection…"}
        {(health?.failed || health?.issue) && " Keep a Stash tab open for automatic tasks."}
      </span>
      <ui.Button
        tone="quiet"
        busy={busy}
        disabled={busy || health?.state === "browser"}
        onClick={() => {
          setBusy(true);
          setRetry(value => value + 1);
        }}
      >
        Restart listener
      </ui.Button>
    </div>
  );
}

export function ListenerSettings({
  python,
  active,
  disabled,
  saving,
  onChange,
}: {
  python: boolean;
  active: boolean;
  disabled: boolean;
  saving: boolean;
  onChange(enabled: boolean): void;
}) {
  return (
    <>
      <ui.Field id="dirty-tasks-listener" label="Automation listener">
        <select
          className="form-control dirty-ui-select dirty-tasks-trigger"
          aria-label="Automation listener"
          value={python ? "python" : "browser"}
          disabled={disabled}
          onChange={event => onChange(event.target.value === "python")}
        >
          <option value="browser">Browser</option>
          <option value="python">Python (background)</option>
        </select>
      </ui.Field>
      <p className="dirty-ui-field-help">
        {python
          ? "Python runs on the server and reconnects when Stash restarts. After a machine or container restart, open Stash once to start the listener, or use the Docker startup helper in the DirtyTasks README."
          : "Keep a Stash tab open for Scan, Generate and schedules. Both modes use Stash's Python installation. Background mode needs no extra packages."}
      </p>
      {active && python && !disabled && !saving && <ListenerStatus />}
    </>
  );
}
