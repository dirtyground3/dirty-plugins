import { runHubOperation } from "../../DirtyPlugins/src/shared/hubOperations";
import { isRecord } from "./domain/context";
import { isLayoutShape, leaves } from "./domain/custom";
import type { CustomLayout } from "./domain/custom";
import { isGridSize, isSession } from "./domain/session";
import { GRID_LIMITS } from "./domain/settings";
import { DirtyPlugins, PLUGIN_ID, React } from "./runtime";
import type { GridSize, SavedGrid, SavedGridSummary, SavedLayout } from "./types";

const run = <T>(args: Record<string, unknown>) => runHubOperation<T>(DirtyPlugins, args);

/**
 * Each address of Stash, such as a reverse proxy and localhost, keeps its own grid size in the shared database:
 * its browser keeps the session played there, whose screens belong to that grid.
 */
export async function loadGridSize(): Promise<GridSize | null> {
  const { grid } = await run<{ grid: unknown }>({ mode: "gridSizeGet", address: window.location.origin });
  return isGridSize(grid) ? { rows: grid.rows, columns: grid.columns } : null;
}
export const storeGridSize = ({ rows, columns }: GridSize) =>
  run({ mode: "gridSizeSave", address: window.location.origin, rows, columns });
/** A playing grid is saved at most this often; leaving the page or hiding the tab saves it at once. */
const RECENT_SAVE_MS = 30000;

/** The session travels as JSON text, so Stash passes it on without touching a number or a key. */
function parseGrid(text: unknown): SavedGrid | null {
  try {
    const grid: unknown = JSON.parse(String(text));
    return isRecord(grid) && isRecord(grid.settings) && isSession(grid.session) ? (grid as unknown as SavedGrid) : null;
  } catch {
    return null;
  }
}

/** Every request trims the recent grids to the number the settings keep. */
export const listGrids = (keepRecent: number) =>
  run<{ grids: SavedGridSummary[] }>({ mode: "gridList", keepRecent }).then(result => result.grids);
export async function loadGrid(id: number) {
  const grid = parseGrid((await run<{ data: unknown }>({ mode: "gridGet", id })).data);
  if (!grid) throw new Error("This saved grid cannot be read.");
  return grid;
}
/** Adds a grid, or replaces the screens of the one with this ID. */
export const saveGrid = (name: string, grid: SavedGrid, id?: number) =>
  run<SavedGridSummary>({
    mode: "gridSave",
    id,
    name,
    rows: grid.settings.rows,
    columns: grid.settings.columns,
    data: JSON.stringify(grid),
  });
export const renameGrid = (id: number, name: string) => run<SavedGridSummary>({ mode: "gridRename", id, name });
export const deleteGrid = (id: number) => run<{ deleted: boolean }>({ mode: "gridDelete", id });
/** Keeps a recent grid under a name. A saved grid of that name is replaced only when its ID is given. */
export const keepGrid = (id: number, name: string, replaceId?: number) =>
  run<SavedGridSummary>({ mode: "gridKeep", id, name, replaceId });

/** A layout has at most one screen for each cell of the largest grid. */
const MOST_SCREENS = GRID_LIMITS.rows * GRID_LIMITS.columns;
function parseLayout(text: unknown): CustomLayout | null {
  try {
    const data: unknown = JSON.parse(String(text));
    return isRecord(data) && isLayoutShape(data.layout, MOST_SCREENS) ? data.layout : null;
  } catch {
    return null;
  }
}
type StoredLayout = Omit<SavedLayout, "layout"> & { data: unknown };
/** Saved layouts are small, so the list brings each one's places with it. */
export const listLayouts = () =>
  run<{ layouts: StoredLayout[] }>({ mode: "layoutList" }).then(result =>
    result.layouts.map(({ data, ...layout }): SavedLayout => ({ ...layout, layout: parseLayout(data) })),
  );
/** Adds a layout, or replaces the places of the one with this ID. */
export const saveLayout = (name: string, layout: CustomLayout, id?: number) =>
  run<StoredLayout>({
    mode: "layoutSave",
    id,
    name,
    screens: leaves(layout).length,
    data: JSON.stringify({ layout }),
  });
export const renameLayout = (id: number, name: string) => run<StoredLayout>({ mode: "layoutRename", id, name });
export const deleteLayout = (id: number) => run<{ deleted: boolean }>({ mode: "layoutDelete", id });

/**
 * Keeps this session's recent grid up to date in the shared database. `update` takes the screens as they are
 * now; they are written at most every 30 seconds, at once when the tab is hidden or the player closes, one
 * request at a time. `onSaved` hears the recent grid's ID whenever a save creates one.
 */
export function useRecentGrid(keep: number, initialId: number | undefined, onSaved: (id: number) => void) {
  const id = React.useRef(initialId);
  const pending = React.useRef<SavedGrid | null>(null);
  const timer = React.useRef<number | null>(null);
  const queue = React.useRef<Promise<void>>(Promise.resolve());
  const latest = React.useRef({ keep, onSaved });
  latest.current = { keep, onSaved };
  // The grid's own last save can arrive after the player has closed or the page has gone; it is written at once.
  const closed = React.useRef(false);
  const flush = React.useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    const grid = pending.current;
    pending.current = null;
    const { keep } = latest.current;
    if (!grid || keep < 1) return;
    queue.current = queue.current
      .then(() =>
        run<{ grid: SavedGridSummary | null }>({
          mode: "gridRecent",
          id: id.current,
          keep,
          // The dialog numbers autosaves by age; the stored name is only shown once one is kept.
          name: "Autosave",
          rows: grid.settings.rows,
          columns: grid.settings.columns,
          data: JSON.stringify(grid),
        }),
      )
      .then(
        ({ grid: saved }) => {
          if (!saved || saved.id === id.current) return;
          id.current = saved.id;
          latest.current.onSaved(saved.id);
        },
        error => {
          DirtyPlugins.debugLog(PLUGIN_ID, "Could not save recent grid", { error: String(error) });
        },
      );
  }, []);
  const enabled = keep > 0;
  React.useEffect(() => {
    if (!enabled) return;
    const hidden = () => {
      if (document.hidden) flush();
    };
    // The grid's own last save follows the page leaving, so from then on every save is written at once.
    const leave = () => {
      closed.current = true;
      flush();
    };
    const back = () => {
      closed.current = false;
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", back);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", back);
    };
  }, [enabled, flush]);
  React.useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      flush();
    };
  }, [flush]);
  const update = React.useCallback(
    (grid: SavedGrid | null) => {
      if (!grid || latest.current.keep < 1) return;
      pending.current = grid;
      if (closed.current) flush();
      else if (timer.current === null) timer.current = window.setTimeout(flush, RECENT_SAVE_MS);
    },
    [flush],
  );
  return { update, flush, id: () => id.current };
}
