import type * as R from "react";
import { leaves } from "../domain/custom";
import type { CustomLayout } from "../domain/custom";
import { sameSavedName } from "../domain/session";
import { DirtyPlugins, React } from "../runtime";
import {
  deleteGrid,
  deleteLayout,
  keepGrid,
  listGrids,
  listLayouts,
  loadGrid,
  renameGrid,
  renameLayout,
  saveGrid,
  saveLayout,
} from "../savedGrids";
import type { SavedGrid, SavedGridSummary, SavedLayout } from "../types";
import { icon, PluginIconButton } from "./Controls";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const played = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString();
const screens = (count: number) => `${count} ${count === 1 ? "screen" : "screens"}`;
/** The search appears once there are more saved grids or layouts than this. */
const SEARCH_AFTER = 5;
/** Every word of the search appears somewhere in the label, in any order and case. */
const matches = (label: string, words: readonly string[]) => {
  const text = label.toLocaleLowerCase();
  return words.every(word => text.includes(word));
};

type Tab = "grids" | "layouts";
const TABS: ReadonlyArray<[Tab, string]> = [
  ["grids", "Grids"],
  ["layouts", "Layouts"],
];
/** The dialog opens on the tab shown last on this page. */
let lastTab: Tab = "grids";

/** What a layout's screen count asks before it opens, or null when every open screen has a place in it. */
export function layoutQuestion(name: string, places: number, open: number) {
  if (places === open) return null;
  const has = `"${name}" has ${screens(places)}, and ${open} ${open === 1 ? "is" : "are"} open.`;
  if (places > open) return `${has} Add ${screens(places - open)}? The open screens keep playing.`;
  const closing = open - places === 1 ? "the last screen" : `the last ${open - places} screens`;
  return `${has} Close ${closing}? Add a screen brings closed screens back.`;
}

/**
 * Save the current screens or their layout, or open, rename and delete saved grids and layouts, one tab for each. The
 * main menu opens it.
 */
export function SavedGridsDialog({
  capture,
  keepRecent,
  layout,
  onClose,
  onOpen,
  onOpenLayout,
  openerRef,
  snapshot,
}: {
  capture: boolean;
  /** How many recent grids the settings keep; listing trims them to it. */
  keepRecent: number;
  /** The current screens' layout, or null while no grid is playing. */
  layout(): CustomLayout | null;
  onClose(): void;
  /** Replaces the current screens with a saved grid. */
  onOpen(grid: SavedGrid, summary: SavedGridSummary): Promise<void>;
  /** Puts the playing screens in a saved layout; the dialog asks first when screens open or close. */
  onOpenLayout(layout: CustomLayout): void;
  /** Takes focus back when the dialog closes. */
  openerRef?: R.RefObject<HTMLElement>;
  /** The current screens, or null while no grid is playing. */
  snapshot(): SavedGrid | null;
}) {
  const closeRef = React.useRef<HTMLButtonElement>(null);
  const [tab, setTab] = React.useState<Tab>(lastTab);
  const [grids, setGrids] = React.useState<SavedGridSummary[] | null>(null);
  const [layouts, setLayouts] = React.useState<SavedLayout[] | null>(null);
  const [error, setError] = React.useState("");
  const [pending, setPending] = React.useState(0);
  const busy = pending > 0;
  const [name, setName] = React.useState("");
  const [query, setQuery] = React.useState("");
  // Renaming a recent grid keeps it as a named one.
  const [renaming, setRenaming] = React.useState<{ id: number; name: string; keep: boolean } | null>(null);
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const grid = tab === "grids";
  /** One request at a time per tab; its list is read again after each change. */
  const act = async (work: () => Promise<unknown>, reload = true) => {
    const shown = tab;
    setPending(count => count + 1);
    setError("");
    try {
      await work();
      if (!reload) return;
      if (shown === "grids") {
        const next = await listGrids(keepRecent);
        if (mounted.current) setGrids(next);
      } else {
        const next = await listLayouts();
        if (mounted.current) setLayouts(next);
      }
    } catch (cause) {
      if (mounted.current) setError(message(cause));
      // Another tab may have changed the list, so show what the server has now.
      if (reload && shown === "grids")
        await listGrids(keepRecent).then(
          next => mounted.current && setGrids(next),
          () => undefined,
        );
    } finally {
      if (mounted.current) setPending(count => count - 1);
    }
  };
  // Each list loads the first time its tab shows.
  const list = grid ? grids : layouts;
  React.useEffect(() => {
    if (!list) void act(async () => undefined);
  }, [tab]);
  const switchTab = (next: Tab) => {
    if (next === tab) return;
    lastTab = next;
    setTab(next);
    setName("");
    setQuery("");
    setRenaming(null);
    setError("");
  };
  const kind = grid ? "grid" : "layout";
  const current = grid ? "the current screens" : "the current layout";
  const recent = grid ? (grids ?? []).filter(entry => entry.recent) : [];
  const saved: Array<SavedGridSummary | SavedLayout> = grid
    ? (grids ?? []).filter(entry => !entry.recent)
    : (layouts ?? []);
  // A search that hides with its field would go on hiding entries, so it applies only while shown.
  const searching = saved.length > SEARCH_AFTER;
  const words = searching ? query.toLocaleLowerCase().split(/\s+/).filter(Boolean) : [];
  const shownSaved = saved.filter(entry => matches(entry.name, words));
  // The named grids get a heading of their own only below autosaves.
  const savedHeading = recent.length > 0 && saved.length > 0 && <h3 className="ms-saved-heading">Saved</h3>;
  const shape = layout();
  const canSave = grid ? !!snapshot() : !!shape;
  /** Saves under a name, or replaces the entry with this ID; false when there is nothing to save. */
  const store = (as: string, id?: number) => {
    if (grid) {
      const screens = snapshot();
      return screens && (() => saveGrid(as, screens, id));
    }
    const places = layout();
    return places && (() => saveLayout(as, places, id));
  };
  const existing = saved.find(entry => sameSavedName(entry.name, name));
  const save = (event: R.FormEvent) => {
    event.preventDefault();
    const write = store(existing?.name ?? name, existing?.id);
    if (!write || !name.trim() || busy) return;
    if (existing && !window.confirm(`Replace "${existing.name}" with ${current}?`)) return;
    void act(async () => {
      await write();
      if (mounted.current) setName("");
    });
  };
  /** A saved entry takes the current screens or layout and keeps its name. */
  const overwrite = (entry: { id: number; name: string }) => {
    const write = store(entry.name, entry.id);
    if (!write || busy || !window.confirm(`Replace "${entry.name}" with ${current}?`)) return;
    void act(write);
  };
  const rename = (event: R.FormEvent) => {
    event.preventDefault();
    if (!renaming || !renaming.name.trim() || busy) return;
    const replaced = renaming.keep && saved.find(entry => sameSavedName(entry.name, renaming.name));
    if (replaced && !window.confirm(`Replace "${replaced.name}" with this autosave?`)) return;
    void act(async () => {
      if (renaming.keep) await keepGrid(renaming.id, renaming.name, replaced ? replaced.id : undefined);
      else await (grid ? renameGrid : renameLayout)(renaming.id, renaming.name);
      if (mounted.current) setRenaming(null);
    });
  };
  /** The playing screens take a layout's places, after asking when screens would open or close. */
  const openLayout = (saved: SavedLayout) => {
    if (busy || !shape) return;
    if (!saved.layout) {
      setError("This saved layout cannot be read.");
      return;
    }
    const question = layoutQuestion(saved.name, leaves(saved.layout).length, leaves(shape).length);
    if (question && !window.confirm(question)) return;
    onOpenLayout(saved.layout);
    onClose();
  };
  /** Autosaves are numbered newest first; named grids and layouts show their name. */
  const row = (entry: SavedGridSummary | SavedLayout, label: string) => {
    const autosave = "recent" in entry && entry.recent;
    if (renaming?.id === entry.id)
      return (
        <li key={entry.id}>
          <form className="ms-saved-form" onSubmit={rename}>
            <input
              type="text"
              className="form-control"
              aria-label={renaming.keep ? `Name to keep ${label} under` : `New name for ${label}`}
              value={renaming.name}
              maxLength={80}
              placeholder={`Name for this ${kind}`}
              onChange={event => setRenaming({ ...renaming, name: event.target.value })}
            />
            <DirtyPlugins.react.Button tone="primary" type="submit" disabled={busy || !renaming.name.trim()}>
              {renaming.keep ? "Keep" : "Rename"}
            </DirtyPlugins.react.Button>
            <DirtyPlugins.react.Button onClick={() => setRenaming(null)}>Cancel</DirtyPlugins.react.Button>
          </form>
        </li>
      );
    return (
      <li key={entry.id}>
        <DirtyPlugins.react.Button
          className="ms-saved-open"
          ariaLabel={`Open ${label}`}
          title={(autosave ? "Played " : "Saved ") + played(entry.updatedAt)}
          // A layout needs playing screens to put in its places.
          disabled={busy || (!grid && !shape)}
          onClick={() =>
            "screens" in entry
              ? openLayout(entry)
              : void act(async () => onOpen(await loadGrid(entry.id), entry), false)
          }
        >
          <span className="ms-saved-name">{label}</span>
          <small>
            {"screens" in entry ? screens(entry.screens) : `${entry.columns} × ${entry.rows}`} ·{" "}
            {autosave ? played(entry.updatedAt) : day(entry.updatedAt)}
          </small>
        </DirtyPlugins.react.Button>
        {autosave ? (
          <PluginIconButton
            ariaLabel={`Keep ${label} as a saved grid`}
            fallback="★"
            icon={icon("saved")}
            disabled={busy}
            onClick={() => setRenaming({ id: entry.id, name: "", keep: true })}
          />
        ) : (
          <PluginIconButton
            ariaLabel={`Rename ${entry.name}`}
            fallback="✎"
            icon={icon("rename")}
            disabled={busy}
            onClick={() => setRenaming({ id: entry.id, name: entry.name, keep: false })}
          />
        )}
        {canSave && !autosave && (
          <PluginIconButton
            ariaLabel={`Overwrite ${entry.name} with ${current}`}
            fallback="⭳"
            icon={icon("overwrite")}
            disabled={busy}
            onClick={() => overwrite(entry)}
          />
        )}
        <PluginIconButton
          ariaLabel={`Delete ${label}`}
          fallback="🗑"
          icon={icon("remove")}
          disabled={busy}
          onClick={() => {
            const question = autosave ? `Delete ${label}?` : `Delete the saved ${kind} "${label}"?`;
            if (window.confirm(question)) void act(() => (grid ? deleteGrid : deleteLayout)(entry.id));
          }}
        />
      </li>
    );
  };
  const moveTab = (event: R.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const other = grid ? "layouts" : "grids";
    switchTab(other);
    document.getElementById("ms-saved-tab-" + other)?.focus();
  };
  return (
    <DirtyPlugins.react.Dialog
      className={"dirty-ui-dialog ms-saved-grids" + (capture ? " ms-docs-capture" : "")}
      backdropClassName="dirty-ui-backdrop ms-saved-grids-backdrop"
      ariaLabel="Saved grids"
      initialFocusRef={closeRef}
      openerRef={openerRef}
      onClose={onClose}
    >
      <div className="ms-scene-search-heading">
        <h2>Saved grids</h2>
        <PluginIconButton
          ariaLabel="Close saved grids"
          fallback="x"
          icon={icon("close")}
          buttonRef={closeRef}
          onClick={onClose}
        />
      </div>
      <div className="nav nav-tabs dirty-plugins-tabs ms-saved-tabs" role="tablist" aria-label="Saved grids or layouts">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={"ms-saved-tab-" + id}
            aria-controls="ms-saved-panel"
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            className={"nav-link dirty-plugins-tab" + (tab === id ? " active" : "")}
            onClick={() => switchTab(id)}
            onKeyDown={moveTab}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="ms-saved-panel" id="ms-saved-panel" role="tabpanel" aria-labelledby={"ms-saved-tab-" + tab}>
        {canSave && (
          <form className="ms-saved-form" onSubmit={save}>
            <input
              type="text"
              className="form-control"
              aria-label={`Save ${current} as`}
              title={
                grid
                  ? "Keeps the grid and every screen's place, scene, position, sound and picture."
                  : "Keeps where the screens are and their sizes, without their scenes."
              }
              value={name}
              maxLength={80}
              placeholder={`Name for this ${kind}`}
              onChange={event => setName(event.target.value)}
            />
            <DirtyPlugins.react.Button tone="primary" type="submit" disabled={busy || !name.trim()}>
              {existing ? "Replace" : "Save"}
            </DirtyPlugins.react.Button>
          </form>
        )}
        <div className="ms-saved-results" aria-busy={busy}>
          {error && <p role="alert">{error}</p>}
          {!list && !error && <p role="status">Loading saved {kind}s…</p>}
          {!list && error && (
            <DirtyPlugins.react.Button onClick={() => void act(async () => undefined)}>Retry</DirtyPlugins.react.Button>
          )}
          {list?.length === 0 && <p role="status">No saved {kind}s yet.</p>}
          {recent.length > 0 && (
            <>
              <h3 className="ms-saved-heading">Autosaves</h3>
              <ul className="ms-saved-list">{recent.map((entry, index) => row(entry, `Autosave ${index + 1}`))}</ul>
            </>
          )}
          {savedHeading}
          {searching && (
            // A search form of its own: themes such as Refract turn the list around a bare search field into a toolbar.
            <form className="ms-saved-search" role="search" onSubmit={event => event.preventDefault()}>
              <input
                type="search"
                className="form-control"
                aria-label={`Search saved ${kind}s`}
                placeholder={`Search saved ${kind}s`}
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
            </form>
          )}
          {searching && !shownSaved.length && <p role="status">No saved {kind}s match this search.</p>}
          {/* Only this list scrolls, so everything above it, the search included, stays in view. */}
          <ul className="ms-saved-list ms-saved-named">{shownSaved.map(entry => row(entry, entry.name))}</ul>
        </div>
      </div>
    </DirtyPlugins.react.Dialog>
  );
}
