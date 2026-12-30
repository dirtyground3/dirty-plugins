import type { ReactNode } from "react";
import { constants } from "@generated/dirtyTasks.settings";
import { hub, PluginApi, React, ui, PLUGIN_ID, queueTask } from "./runtime";
import { loadSettings, saveSettings, useSaveError } from "./settings";
import { Info } from "./Info";
import type { TaskHistory } from "./history";

const DEFAULTS = constants.backup.defaultSettings;
const KEEP_MAX = constants.backup.keepMax;
const PARTS = [
  ["blobs", "Blobs: covers and images, when Stash stores them as files", ""],
  [
    "configuration",
    "Stash configuration with custom CSS, JavaScript and locales",
    "The configuration holds Stash's API key, password hash and stash-box keys. Keep backups that include it private.",
  ],
  ["scrapers", "Scrapers folder", ""],
  ["dirtyPlugins", "DirtyPlugins database: plugin settings, DirtyRank ratings, caption index and task journals", ""],
] as const;
const KEEP_HELP =
  "After a successful backup, older DirtyTasks backups in that folder are deleted. 0 keeps all of them.";
const FOLDER_HELP = "Change it in the General tab.";
type Part = (typeof PARTS)[number][0];
/** The number of backups stays text while edited so an invalid entry is visible instead of replaced. */
export interface BackupDraft extends Record<Part, boolean> {
  keep: string;
}
interface BackupStatus {
  success?: { time: number; size: number; files: number; removed?: number };
  failure?: { time: number; error: string };
  /** The backup folder, and what it holds with its newest backup. */
  path?: string;
  folder?: { count: number; time?: number; size?: number };
}
const newest = ({ time, size }: { time: number; size: number }) =>
  "Last backup " + when(time) + " · " + megabytes(size);
function lastBackup({ success, folder }: BackupStatus): string {
  if (folder?.time)
    return (
      newest({ time: folder.time, size: folder.size || 0 }) +
      " · " +
      folder.count +
      (folder.count === 1 ? " backup" : " backups") +
      " in this folder"
    );
  return folder ? "No backup in this folder yet" : success ? newest(success) : "No backup yet";
}

export function normalizeBackup(value: Record<string, unknown>): BackupDraft {
  const keep = Number.isInteger(value.keep) ? Number(value.keep) : DEFAULTS.keep;
  const part = (key: Part) => (typeof value[key] === "boolean" ? Boolean(value[key]) : DEFAULTS[key]);
  return {
    keep: String(Math.max(0, Math.min(KEEP_MAX, keep))),
    blobs: part("blobs"),
    configuration: part("configuration"),
    scrapers: part("scrapers"),
    dirtyPlugins: part("dirtyPlugins"),
  };
}

const keepProblem = (value: BackupDraft) =>
  !/^\d+$/.test(value.keep) || Number(value.keep) > KEEP_MAX ? "Keep between 0 and " + KEEP_MAX + " backups." : "";

const megabytes = (size: number) => (size / 1048576).toFixed(1) + " MB";
const when = (time: number) => new Date(time * 1000).toLocaleString();

export function Backup(props: {
  history: TaskHistory;
  configuration: Record<string, unknown>;
  trigger: ReactNode;
  onDirtyChange(dirty: boolean): void;
}) {
  const mounted = React.useRef(true);
  // The limit this page got or sent last. Sending it back unchanged would make it a choice, and a choice
  // deletes backups.
  const limit = React.useRef<number | null>(null);
  const capture = hub.captureEnabled(window.location.search);
  const backup = hub.react.useSettingsDraft<BackupDraft, Record<string, unknown>, Record<string, unknown>, unknown>({
    initialValue: normalizeBackup(props.configuration),
    load: () => loadSettings("backup"),
    onLoaded: (_, loaded) => {
      limit.current = Number(loaded.keep);
      props.history.reset("backup");
    },
    normalize: normalizeBackup,
    validate: keepProblem,
    comparable: JSON.stringify,
    serialize: value => ({ ...value, keep: Number(value.keep) }),
    save: async ({ keep, ...value }) => {
      await saveSettings("backup", keep === limit.current ? value : { ...value, keep });
      limit.current = Number(keep);
    },
    delay: 500,
    onDirtyChange: props.onDirtyChange,
  });
  const [status, setStatus] = React.useState<BackupStatus>({});
  const [statusError, setStatusError] = React.useState("");
  const [queueing, setQueueing] = React.useState(false);
  const refresh = React.useCallback(async () => {
    try {
      const result = await hub.runPluginOperation<BackupStatus>(PLUGIN_ID, { mode: "backupStatus" });
      if (mounted.current) {
        setStatus(result || {});
        setStatusError("");
      }
    } catch {
      if (mounted.current) setStatusError("Could not load the last backup.");
    }
  }, []);
  React.useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    void refresh();
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);
  const event = PluginApi.GQL.useJobsSubscribeSubscription().data?.jobsSubscribe;
  const job = event?.job;
  React.useEffect(() => {
    const description = job?.description || "";
    if (description.includes("DirtyTasks: backup:") || description.includes("Back up library data")) void refresh();
  }, [event?.type, job?.id, job?.status, job?.description, refresh]);
  async function backUpNow() {
    setQueueing(true);
    try {
      const jobId = await queueTask("backup", "back up now");
      if (mounted.current) hub.ui.notify("DirtyTasks backup queued as Stash job " + jobId + ".");
    } catch {
      if (mounted.current) hub.ui.notify("Could not queue the backup. Try again.", "error");
    } finally {
      if (mounted.current) setQueueing(false);
    }
  }
  const draft = backup.draft;
  const saveError = useSaveError(backup);
  const latest = React.useRef(draft);
  latest.current = draft;
  function set(change: Partial<BackupDraft>) {
    const next = { ...latest.current, ...change };
    props.history.record("backup", latest.current, next, backup.setDraft);
    latest.current = next;
    backup.setDraft(next);
  }
  const success = status.success;
  const failure = status.failure;
  return (
    <div className="dirty-tasks-backup">
      <div className="dirty-tasks-backup-row">
        <span className="dirty-tasks-backup-title">
          <span className="dirty-ui-row-title">Back up library data</span>
          <span className="dirty-ui-row-detail" role={statusError ? "alert" : undefined}>
            {statusError || lastBackup(status)}
          </span>
        </span>
        <ui.Button
          busy={queueing}
          disabled={queueing || backup.dirty || Boolean(backup.invalid)}
          title={backup.dirty ? "Waiting for the backup settings to save" : undefined}
          onClick={backUpNow}
        >
          Back up now
        </ui.Button>
      </div>
      {failure && (!success || failure.time > success.time) && (
        <p className="dirty-ui-text-error" role="alert">
          {"Last attempt failed " + when(failure.time) + ": " + (capture ? "Details hidden" : failure.error)}
        </p>
      )}
      <div className="dirty-tasks-backup-options">
        <div className="dirty-ui-field" role="group" aria-label="When to back up">
          <span className="dirty-tasks-backup-label">When</span>
          {props.trigger}
        </div>
        <ui.Field id="dirty-tasks-backup-folder" label="Backup folder" action={<Info text={FOLDER_HELP} />}>
          <input
            type="text"
            readOnly
            className={"form-control dirty-tasks-backup-folder" + (capture ? " dirty-tasks-capture-blur" : "")}
            title={FOLDER_HELP}
            value={status.path || ""}
          />
        </ui.Field>
        <ui.Field
          id="dirty-tasks-backup-keep"
          label="Keep newest backups"
          error={keepProblem(draft)}
          action={<Info text={KEEP_HELP} />}
        >
          <input
            type="number"
            min={0}
            max={KEEP_MAX}
            step={1}
            className="form-control dirty-tasks-backup-keep"
            disabled={!backup.ready}
            value={draft.keep}
            onChange={event => set({ keep: event.target.value })}
          />
        </ui.Field>
        <div className="dirty-tasks-backup-parts" role="group" aria-label="Included in each backup">
          <span className="dirty-ui-field-help">Also include:</span>
          {PARTS.map(([key, label, note]) => (
            <span key={key} className="dirty-tasks-backup-part">
              <ui.SettingsToggle
                checked={draft[key]}
                label={label}
                disabled={!backup.ready}
                onChange={value => set({ [key]: value })}
              />
              {note && <Info text={note} />}
            </span>
          ))}
        </div>
      </div>
      <div className="dirty-ui-toolbar">
        <span className="dirty-ui-spacer" />
        <ui.SaveStatus
          state={saveError || backup.invalid ? "error" : backup.dirty ? "pending" : "saved"}
          message={saveError || (backup.invalid ? "Not saved" : backup.dirty ? "Saving backup settings..." : "Saved")}
        />
        {saveError && <ui.Button onClick={() => backup.reload()}>Reload backup settings</ui.Button>}
      </div>
    </div>
  );
}
