import type * as R from "react";
import { findOwnPage, searchCatalog } from "../catalog";
import { getSceneItem } from "../domain/items";
import { holdsQuery, parseLink } from "../domain/links";
import { nextFreeIndex } from "../domain/playlists";
import { isPane } from "../domain/session";
import { DirtyPlugins, PLUGIN_ID, queries, React } from "../runtime";
import { screenPicture } from "../screenshot";
import type { SceneCondition } from "../../../DirtyPlugins/src/types";
import type { LaunchContext, ReadDrop, Related, SavedPane, ScreenOffer, SearchCondition, Settings } from "../types";

const LINK = "text/uri-list";
/** Marks a link as a whole screen and carries it: Multiscreens show where it can go instead of playing the link. */
const SCREEN = "application/x-dirty-multiscreen-screen";
/** Where a Multiscreen, in this window or another, says that it has taken a screen by moving it. */
const MOVED_CHANNEL = "multiscreen.screenMoved";
const READ_TIMEOUT_MS = 10000;
/** Windows fades out the edges of a drag picture much larger than this. */
const DRAGGED_PICTURE_PX = 260;
export const carriesLink = (event: { dataTransfer: DataTransfer | null }) =>
  !!event.dataTransfer && Array.from(event.dataTransfer.types).includes(LINK);
export const droppedLink = (event: DragEvent) => event.dataTransfer?.getData(LINK) ?? "";

/**
 * Stash cancels every drag of its cards unless it selects or sorts them, which it marks as draggable. Keeping the
 * others from it leaves the browser's own drag of the link, which a Multiscreen in another tab can take.
 */
export function letCardsDrag(event: DragEvent) {
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(".grid-card a[href]") : null;
  if (link && !link.closest('[draggable="true"]') && parseLink(link.href, window.location.origin))
    event.stopPropagation();
}

/** Drags a performer or studio like its card in Stash, so a screen it is dropped on plays all its scenes. */
export function carryRelated(event: R.DragEvent, { kind, id }: Related) {
  event.dataTransfer.setData(LINK, new URL(`/${kind}s/${id}`, window.location.origin).href);
}

/** A link dropped between the screens would open in this tab and end the session. Text fields still take one. */
export function refuseLink(event: R.DragEvent) {
  if (event.defaultPrevented || !carriesLink(event) || (event.target as Element).closest?.("input, textarea")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "none";
}

const readScreen = (data: string): ScreenOffer | null => {
  if (!data) return null;
  try {
    const { id, pane } = JSON.parse(data);
    return typeof id === "string" && isPane(pane) && pane.catalog ? { id, pane } : null;
  } catch {
    return null;
  }
};

/** Whether a drag carries a whole screen. What it holds can only be read once it is dropped. */
export const carriesScreen = (event: DragEvent) => !!event.dataTransfer?.types.includes(SCREEN);
export const droppedScreen = (event: DragEvent) => readScreen(event.dataTransfer?.getData(SCREEN) ?? "");

/**
 * Drags a screen by its scene button or picture, within this Multiscreen or to one in another window. The other window
 * can only answer after the drop, so the screen listens until it is taken or dragged again.
 */
export function useScreenCarry(
  index: number,
  /** The screen of this window that is being dragged. */
  dragged: R.MutableRefObject<number | null>,
  carried: () => { sceneId: string; title: string; pane: SavedPane } | null,
  onMoved: (swapped: SavedPane | null) => void,
) {
  const channel = React.useRef<BroadcastChannel | null>(null);
  const moved = React.useRef(onMoved);
  moved.current = onMoved;
  const stop = () => {
    channel.current?.close();
    channel.current = null;
  };
  React.useEffect(
    () => () => {
      stop();
      // A screen that leaves the page while it is dragged never hears how the drag ends.
      if (dragged.current === index) dragged.current = null;
    },
    [],
  );
  return {
    onDragStart(event: R.DragEvent<HTMLElement>) {
      const source = carried();
      if (!source) return;
      const id = `${Date.now()}-${Math.random()}`;
      // Anywhere else it is an ordinary link to the scene.
      const url = new URL(`/scenes/${source.sceneId}`, window.location.origin);
      if (source.pane.time) url.searchParams.set("t", source.pane.time.toFixed(2));
      event.dataTransfer.setData(LINK, url.href);
      event.dataTransfer.setData(SCREEN, JSON.stringify({ id, pane: source.pane }));
      dragged.current = index;
      stop();
      channel.current = new BroadcastChannel(MOVED_CHANNEL);
      channel.current.onmessage = ({ data }) => {
        if (data.id !== id) return;
        stop();
        // The screen may leave the page before its drag ends, which then goes unreported.
        dragged.current = null;
        moved.current(data.swapped);
      };
      showDraggedScreen(event, source.title);
    },
    onDragEnd(event: R.DragEvent<HTMLElement>) {
      dragged.current = null;
      if (event.dataTransfer.dropEffect === "none") stop();
    },
  };
}
/** Tells the Multiscreen a screen came from to close it, or to play the one it was swapped with in its place. */
export function reportMoved(id: string, swapped: SavedPane | null) {
  const channel = new BroadcastChannel(MOVED_CHANNEL);
  channel.postMessage({ id, swapped });
  channel.close();
}

/**
 * The browser would drag a picture of the whole screen or of the button, so a small one of what the screen shows, over
 * its title, follows the pointer instead. Its styles keep it below and right of the pointer, clear of the drop targets.
 */
function showDraggedScreen(event: R.DragEvent<HTMLElement>, title: string) {
  const cell = event.currentTarget.closest<HTMLElement>("[data-ms-screen]");
  if (!cell) return;
  const picture = screenPicture(cell, DRAGGED_PICTURE_PX);
  const card = document.createElement("div");
  card.className = "ms-dragged-screen";
  const label = document.createElement("span");
  label.textContent = title;
  const content = document.createElement("div");
  content.append(...(picture ? [picture] : []), label);
  card.append(content);
  // The browser only takes an element that is in the page, and has done so once this event is over.
  document.body.append(card);
  event.dataTransfer.setDragImage(card, 0, 0);
  window.setTimeout(() => card.remove(), 0);
}
export const NOTHING_TO_PLAY = "That holds no scenes a screen can play.";
export const dropProblem = (error: unknown) =>
  `Could not play what you dropped: ${error instanceof Error ? error.message : String(error)}`;

interface Reading {
  query: string;
  resolve(condition: SceneCondition): void;
  reject(error: Error): void;
}

/** Only Stash can turn the filter in its links into a query, so its own scene list reads it, out of sight. */
function FilterReader({ query, resolve, reject }: Reading) {
  React.useEffect(() => {
    const timer = window.setTimeout(() => reject(new Error("Stash did not read the list's filter.")), READ_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div hidden={true}>
      <DirtyPlugins.react.NativeSceneFilter
        // The reader's own list shows nothing, so it loads one scene.
        value={{ query: `${query}&perPage=1` }}
        onChange={condition => {
          if (holdsQuery(condition.query ?? "", query)) resolve(condition);
        }}
      />
    </div>
  );
}

/** Turns dropped links into what a screen plays. `reader` must be rendered for links that carry a filter. */
export function useDrops(settings: Settings): { readDrop: ReadDrop; reader: R.ReactNode } {
  // One at a time: the hub hands the filter to the reader mounted last.
  const [readings, setReadings] = React.useState<Array<Reading & { id: number }>>([]);
  const lastId = React.useRef(0);
  const current = React.useRef(settings);
  current.current = settings;
  const readDrop = React.useCallback<ReadDrop>(async (uriList, taken, signal) => {
    const readFilter = (query: string) =>
      new Promise<SceneCondition>((resolve, reject) => {
        const id = ++lastId.current;
        const done = () => setReadings(pending => pending.filter(reading => reading.id !== id));
        const reading = {
          id,
          query,
          resolve: (condition: SceneCondition) => (done(), resolve(condition)),
          reject: (error: Error) => (done(), reject(error)),
        };
        // A drop given up on makes way for the next.
        signal.addEventListener("abort", () => reading.reject(new Error("The drop was replaced.")), { once: true });
        setReadings(pending => [...pending, reading]);
      });
    /** The scenes a launch from the same place would play, in the order the Scene order setting gives them. */
    const dealt = async (context: LaunchContext): Promise<SearchCondition | null> => {
      const variables = await queries.getSceneQueryVariables(current.current, context);
      if (!variables) return null;
      const { page: _page, per_page: _perPage, direction = "ASC", ...find } = variables.filter;
      return { find: { ...find, direction }, scene: variables.scene_filter ?? {} };
    };
    const load = async (condition: SearchCondition, page: number) => {
      const result = await searchCatalog(condition, page, signal);
      return { condition, page, result };
    };
    const link = parseLink(uriList, window.location.origin);
    if (!link) return null;
    if (link.kind !== "scene") {
      let context: LaunchContext;
      if (link.kind === "context") context = link.context;
      else {
        const { find = {}, scene = {} } = await readFilter(link.query);
        context = { source: "filter", filter: find, sceneFilter: scene };
      }
      const condition = await dealt(context);
      if (!condition) return null;
      const choice = await load(condition, 1);
      const { items } = choice.result;
      const item = items[Math.max(0, nextFreeIndex(items, 0, taken))];
      return item ? { item, choice } : null;
    }
    const { id, query, time } = link;
    if (query !== undefined) {
      try {
        const { find = {}, scene = {} } = await readFilter(query);
        const page = await findOwnPage({ condition: { find, scene } }, id, signal);
        const choice = page === undefined ? undefined : await load({ find, scene }, page);
        const item = choice?.result.items.find(found => found.id === id);
        if (item) return { item, choice, time };
      } catch (error) {
        if (signal.aborted) throw error;
        // The scene still plays, in the screen's current queue.
        DirtyPlugins.debugLog(PLUGIN_ID, "Could not read a dropped scene's list", { error: String(error) });
      }
    }
    const [scene] = (await queries.findListed(false, [id], signal)).findScenes.scenes;
    const item = scene && getSceneItem(scene);
    return item ? { item, time } : null;
  }, []);
  const [next] = readings;
  return { readDrop, reader: next ? <FilterReader key={next.id} {...next} /> : null };
}
