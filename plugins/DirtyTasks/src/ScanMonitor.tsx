import { hub, PLUGIN_ID, PluginApi, React } from "./runtime";

const useCompletedJob = hub?.createJobHook(React);

/** Reports finished Scans. Stash tells the server nothing about a Scan that finds no
 * new or changed file, but scenes edited since the last Scan may wait for one. */
export function ScanMonitor() {
  const event = PluginApi.GQL.useJobsSubscribeSubscription().data?.jobsSubscribe;
  useCompletedJob(
    event,
    ({ jobId, startTime }) => hub.runPluginOperation(PLUGIN_ID, { mode: "afterScan", jobId, startTime }),
    error => hub.ui.notify("DirtyTasks could not run its tasks after the Scan: " + error.message, "error"),
    "scan",
  );
  return null;
}
