import type * as R from "react";
import { findOwnPage, searchCatalog } from "../catalog";
import { getSceneItem } from "../domain/items";
import { holdsQuery, parseLink } from "../domain/links";
import { nextFreeIndex } from "../domain/playlists";
import { isPane } from "../domain/session";
import { DirtyPlugins, PLUGIN_ID, queries, React } from "../runtime";
import type { SceneCondition } from "../../../DirtyPlugins/src/types";
import type { LaunchContext, ReadDrop, SavedPane, ScreenOffer, SearchCondition, Settings } from "../types";

const LINK = "text/uri-list";
/** Marks a link as a whole screen and carries it: Multiscreens show where it can go instead of playing the link. */
const SCREEN = "application/x-dirty-multiscreen-screen";
/** Where a Multiscreen, in this window or another, says that it has taken a screen by moving it. */
const MOVED_CHANNEL = "multiscreen.screenMoved";
const READ_TIMEOUT_MS = 10000;
const DRAGGED_VIDEO_PX = 180;
const carriesLink = (event: R.DragEvent) => Array.from(event.dataTransfer.types).includes(LINK);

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
  carried: () => { sceneId: string; pane: SavedPane } | null,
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

/** The browser would drag a picture of the whole screen, so a small one of its video follows the pointer instead. */
export function showDraggedVideo(event: R.DragEvent<HTMLElement>) {
  const video = event.currentTarget.querySelector("video");
  if (!video?.videoWidth || !video.videoHeight) return;
  const scale = DRAGGED_VIDEO_PX / Math.max(video.videoWidth, video.videoHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  // The browser only takes an element that is in the page, and has done so once this event is over.
  canvas.className = "ms-dragged-video";
  document.body.append(canvas);
  event.dataTransfer.setDragImage(canvas, canvas.width / 2, canvas.height / 2);
  window.setTimeout(() => canvas.remove(), 0);
}
/** A screen's side of a dragged link: whether one is over it, and the handlers that take it. */
export function useLinkDrop(onDrop: (uriList: string) => void) {
  const [over, setOver] = React.useState(false);
  // React also bubbles events from the pane's search dialog, which is rendered in a portal.
  const takes = (event: R.DragEvent<HTMLElement>) =>
    carriesLink(event) && event.currentTarget.contains(event.target as Node);
  return {
    over,
    handlers: {
      onDragOver(event: R.DragEvent<HTMLElement>) {
        if (!takes(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver(true);
      },
      onDragLeave(event: R.DragEvent<HTMLElement>) {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop(event: R.DragEvent<HTMLElement>) {
        if (!takes(event)) return;
        event.preventDefault();
        setOver(false);
        onDrop(event.dataTransfer.getData(LINK));
      },
    },
  };
}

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
