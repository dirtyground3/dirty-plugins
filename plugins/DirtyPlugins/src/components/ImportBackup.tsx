import { hub, React, ui } from "../shared/host";

/** Loaded on demand: the settings page opens it from the Database backup section. */

interface Backup {
  path: string;
  time: number;
}
interface Part {
  id: string;
  /** DirtyRank's choices, or -1 when an earlier version stored them in another way. */
  battles?: number;
}

const NAMES: Record<string, string> = {
  dirtyPlugins: "General",
  dirtyCaptions: "DirtyCaptions",
  extractScenes: "DirtyFileExtractor",
  multiscreen: "DirtyMultiscreen",
  dirtyRank: "DirtyRank",
  dirtyStats: "DirtyStats",
  dirtyTasks: "DirtyTasks",
  dirtyUI: "DirtyUI",
};
const NO_BACKUP = "No backup in this folder.";

/** What a plugin brings back besides its settings. */
function extra({ id, battles }: Part): string {
  if (id === "multiscreen") return "with saved grids and layouts";
  if (!battles) return "";
  if (battles < 0) return "without battles, which are from an older version";
  return "with " + battles.toLocaleString() + (battles === 1 ? " battle" : " battles");
}
const when = ({ time }: Backup) =>
  new Date(time * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const run = <T,>(args: Record<string, unknown>) => hub.runPluginOperation<T>("dirtyPlugins", args);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ImportBackup({ onClose }: { onClose(): void }) {
  const [backups, setBackups] = React.useState<Backup[] | null>(null);
  const [path, setPath] = React.useState("");
  const [parts, setParts] = React.useState<Part[] | null>(null);
  const [chosen, setChosen] = React.useState<string[]>([]);
  const [error, setError] = React.useState("");
  const [state, setState] = React.useState<"choosing" | "importing" | "imported">("choosing");
  const active = React.useRef(true);

  async function list(folder?: string) {
    const found = (await run<{ backups: Backup[] }>({ mode: "backupList", folder })).backups;
    if (folder && !found.length) throw new Error(NO_BACKUP);
    if (!active.current) return;
    setBackups(found);
    setPath(found[0]?.path || "");
  }
  React.useEffect(() => {
    active.current = true;
    list().catch(failure => {
      if (active.current) setError(messageOf(failure));
    });
    return () => {
      active.current = false;
    };
  }, []);
  React.useEffect(() => {
    setParts(null);
    setError("");
    if (!path) return;
    let current = true;
    run<{ plugins: Part[] }>({ mode: "backupContents", path }).then(
      contents => {
        if (current) setParts(contents.plugins);
      },
      failure => {
        if (current) setError(messageOf(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [path]);

  const picked = (parts || []).filter(part => chosen.includes(part.id)).map(part => part.id);
  const backup = backups?.find(item => item.path === path);
  const busy = state === "importing";
  function close() {
    // Every plugin on this page still has the settings from before the import.
    if (state === "imported") window.location.reload();
    else if (!busy) onClose();
  }
  function start() {
    setState("importing");
    setError("");
    run({ mode: "backupImport", path, plugins: picked }).then(
      () => setState("imported"),
      failure => {
        setState("choosing");
        setError(messageOf(failure));
      },
    );
  }
  if (state === "imported" && backup)
    return (
      <ui.Dialog ariaLabel="Backup imported" onClose={close} className="dirty-ui-panel dirty-plugins-import">
        <h2>Backup imported</h2>
        <p role="status">{picked.map(id => NAMES[id] || id).join(", ") + ": back to " + when(backup) + "."}</p>
        <div className="dirty-ui-control-row">
          <ui.Button tone="primary" onClick={close}>
            Reload page
          </ui.Button>
        </div>
      </ui.Dialog>
    );
  return (
    <ui.Dialog ariaLabel="Import a backup" onClose={close} className="dirty-ui-panel dirty-plugins-import">
      <h2>Import a backup</h2>
      <ui.Field
        id="dirty-plugins-import-backup"
        label="Backup"
        action={
          <ui.Button
            disabled={busy}
            onClick={event =>
              hub.ui.pickFolder({
                title: "Choose the folder with your backups",
                opener: event.currentTarget,
                initialPath: () => path.replace(/[\\/][^\\/]*$/, ""),
                onSelect: list,
              })
            }
          >
            Other folder…
          </ui.Button>
        }
      >
        <select
          className="form-control"
          disabled={busy || !backups?.length}
          value={path}
          onChange={event => setPath(event.target.value)}
        >
          {backups?.length ? (
            backups.map(item => (
              <option key={item.path} value={item.path}>
                {when(item)}
              </option>
            ))
          ) : (
            <option value="">{backups ? NO_BACKUP : "Looking for backups…"}</option>
          )}
        </select>
      </ui.Field>
      {parts && (
        <div className="dirty-plugins-import-parts" role="group" aria-label="What to import">
          <ui.SettingsToggle
            label="Everything"
            checked={picked.length === parts.length}
            disabled={busy}
            onChange={all => setChosen(all ? parts.map(part => part.id) : [])}
          />
          {parts.map(part => (
            <ui.SettingsToggle
              key={part.id}
              label={
                <React.Fragment>
                  {NAMES[part.id] || part.id}
                  {extra(part) && <span className="dirty-ui-row-detail">{" " + extra(part)}</span>}
                </React.Fragment>
              }
              checked={chosen.includes(part.id)}
              disabled={busy}
              onChange={on => setChosen(on ? [...chosen, part.id] : chosen.filter(id => id !== part.id))}
            />
          ))}
        </div>
      )}
      {parts && (
        <p className="dirty-ui-field-help">
          What you choose is replaced by the backup. A copy of today&apos;s database is saved first and appears in this
          list.
        </p>
      )}
      {error && (
        <p className="dirty-ui-text-error" role="alert">
          {error}
        </p>
      )}
      <div className="dirty-ui-control-row">
        <ui.Button disabled={busy} onClick={close}>
          Cancel
        </ui.Button>
        <ui.Button tone="primary" busy={busy} disabled={busy || !picked.length} onClick={start}>
          {busy ? "Importing…" : "Import"}
        </ui.Button>
      </div>
    </ui.Dialog>
  );
}
