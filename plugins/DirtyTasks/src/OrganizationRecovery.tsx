import { hub, PluginApi, React, ui, PLUGIN_ID } from "./runtime";

// A Scan, Identify or scheduled job can run organization along with other actions.
const organizationJobs = ["DirtyTasks: organization:", "DirtyTasks: after ", "DirtyTasks: scheduled "];

export function OrganizationRecovery() {
  const mounted = React.useRef(true);
  const revision = React.useRef(0);
  const recovering = React.useRef(false);
  const [required, setRequired] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [checkError, setCheckError] = React.useState("");
  const refresh = React.useCallback(async () => {
    const request = ++revision.current;
    try {
      const result = await hub.runPluginOperation<{ required: boolean }>(PLUGIN_ID, {
        mode: "organizationRecoveryStatus",
      });
      if (!mounted.current || request !== revision.current) return;
      setRequired(result.required === true);
      setCheckError("");
    } catch {
      if (!mounted.current || request !== revision.current) return;
      setRequired(false);
      setCheckError("Could not check organization task status.");
    }
  }, []);
  React.useEffect(() => {
    const onFocus = () => void refresh();
    void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      revision.current++;
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);
  const event = PluginApi.GQL.useJobsSubscribeSubscription().data?.jobsSubscribe;
  const job = event?.job;
  React.useEffect(() => {
    if (organizationJobs.some(prefix => job?.description?.includes(prefix))) void refresh();
  }, [event?.type, job?.id, job?.status, job?.description, job?.startTime, refresh]);
  async function recover() {
    if (recovering.current) return;
    recovering.current = true;
    setBusy(true);
    setError("");
    try {
      await hub.runPluginOperation(PLUGIN_ID, { mode: "recoverOrganization" });
    } catch {
      if (mounted.current) setError("Recovery could not finish. Try again.");
    } finally {
      if (mounted.current) await refresh();
      recovering.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  if (checkError)
    return <ui.StateView title={checkError} actions={<ui.Button onClick={refresh}>Check again</ui.Button>} />;
  if (!required) return null;
  return (
    <ui.StateView
      className="dirty-tasks-recovery"
      role="alert"
      title="⚠ Organization task interrupted"
      detail={error || "An interrupted task is blocking file work. Recover it to allow tasks to run again."}
      actions={
        <ui.Button busy={busy} disabled={busy} onClick={recover}>
          Recover organization task
        </ui.Button>
      }
    />
  );
}
