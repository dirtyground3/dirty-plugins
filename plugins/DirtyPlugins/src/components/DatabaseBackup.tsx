import type { ComponentType } from "react";
import { captureEnabled } from "../capture";
import { pickFolder } from "../folderPicker";
import { React } from "../runtime";
import { settingsPanels } from "../settings";
import { runSharedOperation } from "../transport";
import { Button, Field } from "./Controls";

export function DatabaseBackupControl() {
  const [folder, setFolder] = React.useState({ folder: "", chosen: false, inStash: false });
  const [busy, setBusy] = React.useState<"" | "backup" | "import" | "folder">("");
  const [result, setResult] = React.useState<{ error: boolean; message: string } | null>(null);
  const [Import, setImport] = React.useState<ComponentType<{ onClose(): void }> | null>(null);
  const mounted = React.useRef(true);
  // DirtyTasks, when it is installed, saves its backups in the same folder and only shows it.
  async function askFolder(args: Record<string, unknown>) {
    const answer = await runSharedOperation<typeof folder>(args);
    if (mounted.current) setFolder(answer);
  }
  const saveFolder = (path: string) => askFolder({ mode: "setBackupFolder", folder: path });
  React.useEffect(() => {
    mounted.current = true;
    askFolder({ mode: "backupFolder" }).catch(() => {
      // The field stays empty; a backup reports the problem.
    });
    return () => {
      mounted.current = false;
    };
  }, []);
  async function start(action: "backup" | "import" | "folder", work: () => Promise<string | void>) {
    setBusy(action);
    setResult(null);
    try {
      const message = await work();
      if (message) setResult({ error: false, message });
    } catch (error) {
      setResult({ error: true, message: error instanceof Error ? error.message : String(error) });
    }
    setBusy("");
  }
  const createBackup = () => runSharedOperation({ mode: "backupDatabase" }).then(() => "Backup saved.");
  const openImport = () => import("./ImportBackup").then(module => setImport(() => module.ImportBackup));
  const capture = captureEnabled(window.location && window.location.search);
  return (
    <section className="dirty-plugins-backup dirty-ui-settings-section" aria-labelledby="dirty-plugins-backup-title">
      <h3 id="dirty-plugins-backup-title">Database backup</h3>
      <Field
        id="dirty-plugins-backup-folder"
        label="Backup folder"
        help={settingsPanels.dirtyTasks && "DirtyTasks saves its backups in the same folder."}
        action={
          <React.Fragment>
            <Button
              disabled={Boolean(busy)}
              onClick={(event: { currentTarget: Element }) =>
                pickFolder({
                  title: "Choose backup folder",
                  opener: event.currentTarget,
                  initialPath: () => folder.folder,
                  onSelect: saveFolder,
                })
              }
            >
              Browse…
            </Button>
            {folder.chosen && (
              <Button disabled={Boolean(busy)} onClick={() => start("folder", () => saveFolder(""))}>
                Use Stash&apos;s folder
              </Button>
            )}
          </React.Fragment>
        }
      >
        <input
          type="text"
          readOnly
          className="form-control"
          value={capture && folder.folder ? "Path hidden for documentation" : folder.folder}
        />
      </Field>
      {folder.inStash && (
        <p className="dirty-plugins-backup-warning" role="note">
          Backups are saved in Stash&apos;s own folder and are lost with it. Choose a different folder, ideally on an
          external disk.
        </p>
      )}
      <div className="dirty-ui-control-row">
        <Button busy={busy === "backup"} disabled={Boolean(busy)} onClick={() => start("backup", createBackup)}>
          {busy === "backup" ? "Creating backup…" : "Create backup"}
        </Button>
        <Button busy={busy === "import"} disabled={Boolean(busy)} onClick={() => start("import", openImport)}>
          Import a backup…
        </Button>
      </div>
      {result && (
        <p
          className={result.error ? "dirty-ui-text-error" : "dirty-plugins-backup-result"}
          role={result.error ? "alert" : "status"}
        >
          {result.message}
        </p>
      )}
      {Import && <Import onClose={() => setImport(null)} />}
    </section>
  );
}
