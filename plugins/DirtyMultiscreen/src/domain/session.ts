import { isMultiscreenLaunchContext, isRecord } from "./context";
import { isCustomLayout } from "./custom";
import { MAX_ZOOM } from "./layout";
import { GRID_LIMITS } from "./settings";
import type {
  AbLoop,
  AbLoopOptions,
  AudioState,
  GridSize,
  PaneView,
  SavedPane,
  SavedSession,
  ScreenResets,
  SeenItems,
  Settings,
} from "../types";

const SESSION_STORAGE_KEY = "multiscreen.session";
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isAudio = (value: unknown): value is AudioState =>
  isRecord(value) && typeof value.muted === "boolean" && isFiniteNumber(value.volume);
const isOptionalBoolean = (value: unknown) => value === undefined || typeof value === "boolean";
const isPercent = (value: unknown) => isFiniteNumber(value) && value >= 0 && value <= 100;
const isView = (value: unknown): value is PaneView =>
  isRecord(value) &&
  isOptionalBoolean(value.fill) &&
  isOptionalBoolean(value.loop) &&
  (value.rotation === undefined ||
    (isRecord(value.rotation) &&
      typeof value.rotation.itemId === "string" &&
      (value.rotation.turns === 1 || value.rotation.turns === 2 || value.rotation.turns === 3))) &&
  (value.flip === undefined ||
    (isRecord(value.flip) &&
      typeof value.flip.itemId === "string" &&
      typeof value.flip.x === "boolean" &&
      typeof value.flip.y === "boolean")) &&
  (value.crop === undefined ||
    (isRecord(value.crop) &&
      typeof value.crop.itemId === "string" &&
      isPercent(value.crop.x) &&
      isPercent(value.crop.y) &&
      (value.crop.zoom === undefined ||
        (isFiniteNumber(value.crop.zoom) && value.crop.zoom > 1 && value.crop.zoom <= MAX_ZOOM))));
/** A screen's view without its own loop or fill once the menu has reset that option since `seen`. */
export function clearChoices<View extends Pick<PaneView, "loop" | "fill">>(
  view: View,
  seen: ScreenResets,
  resets: ScreenResets,
): View {
  let next = view;
  for (const option of ["loop", "fill"] as const)
    if (seen[option] !== resets[option] && next[option] !== undefined) next = { ...next, [option]: undefined };
  return next;
}
const isAbLoop = (value: unknown): value is AbLoop =>
  isRecord(value) &&
  isFiniteNumber(value.start) &&
  value.start >= 0 &&
  (value.end === undefined || (isFiniteNumber(value.end) && value.end > value.start)) &&
  typeof value.enabled === "boolean";
/** The native A/B loop worth keeping: one with its start or end set. */
export function savedAbLoop(options: AbLoopOptions): AbLoop | undefined {
  const start = isFiniteNumber(options.start) && options.start > 0 ? options.start : 0;
  const end = isFiniteNumber(options.end) && options.end > start ? options.end : undefined;
  if (!start && end === undefined) return undefined;
  return { start, ...(end === undefined ? {} : { end }), enabled: !!options.enabled };
}
/** The server's whitespace: Go's unicode.IsSpace. */
const SPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;
/** Saved names match like the server's: whitespace runs as one space, and ASCII letters in either case. */
const nameKey = (name: string) =>
  name
    .split(SPACE)
    .filter(Boolean)
    .join(" ")
    .replace(/[A-Z]/g, letter => letter.toLowerCase());
export const sameSavedName = (first: string, second: string) => nameKey(first) === nameKey(second);

export const isGridSize = (value: unknown): value is GridSize =>
  isRecord(value) &&
  Number.isInteger(value.rows) &&
  Number.isInteger(value.columns) &&
  (value.rows as number) > 0 &&
  (value.columns as number) > 0;
const isSearchQueue = (value: Record<string, unknown>) =>
  isRecord(value.condition) &&
  isRecord(value.condition.find) &&
  isRecord(value.condition.scene) &&
  (value.condition.shuffleSeed === undefined || Number.isSafeInteger(value.condition.shuffleSeed));
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;
/** A queue taken over from another session. */
const isSessionQueue = ({ session }: Record<string, unknown>) =>
  isRecord(session) &&
  typeof session.marker === "boolean" &&
  isFiniteNumber(session.markerDuration) &&
  isRecord(session.scope) &&
  isRecord(session.scope.filter) &&
  isCount(session.scope.filter.per_page) &&
  (session.scope.list === undefined ||
    (Array.isArray(session.scope.list) && session.scope.list.every(id => typeof id === "string"))) &&
  isRecord(session.deal) &&
  isRecord(session.deal.ordering) &&
  typeof session.deal.split === "boolean" &&
  isFiniteNumber(session.deal.seed) &&
  isCount(session.deal.screens) &&
  session.deal.screens <= GRID_LIMITS.rows * GRID_LIMITS.columns &&
  Number.isInteger(session.deal.screen) &&
  (session.deal.screen as number) >= 0 &&
  (session.deal.screen as number) < session.deal.screens;
export const isPane = (value: unknown): value is SavedPane =>
  isRecord(value) &&
  typeof value.itemId === "string" &&
  (value.item === undefined ||
    (isRecord(value.item) && value.item.id === value.itemId && isRecord(value.item.scene))) &&
  isFiniteNumber(value.page) &&
  value.page >= 1 &&
  (value.catalog === undefined ||
    (isRecord(value.catalog) &&
      (isSearchQueue(value.catalog) || isSessionQueue(value.catalog)) &&
      isCount(value.catalog.pageCount))) &&
  (value.time === undefined || (isFiniteNumber(value.time) && value.time >= 0)) &&
  (value.abLoop === undefined || isAbLoop(value.abLoop)) &&
  (value.audio === undefined || isAudio(value.audio)) &&
  (value.view === undefined || isView(value.view));
const isSeen = (value: unknown): value is SeenItems =>
  Array.isArray(value) &&
  value.every(entry => Array.isArray(entry) && typeof entry[0] === "string" && isFiniteNumber(entry[1]));
const isRestarts = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(count => Number.isSafeInteger(count) && count >= 0);
export const isSession = (value: unknown): value is SavedSession =>
  isRecord(value) &&
  (value.context === null || isMultiscreenLaunchContext(value.context)) &&
  typeof value.queue === "string" &&
  (value.sort === undefined || typeof value.sort === "string") &&
  isFiniteNumber(value.seed) &&
  isFiniteNumber(value.now) &&
  Array.isArray(value.panes) &&
  value.panes.every(pane => pane === null || isPane(pane)) &&
  (value.order === undefined || (Array.isArray(value.order) && value.order.every(isFiniteNumber))) &&
  (value.closed === undefined || (Array.isArray(value.closed) && value.closed.every(isFiniteNumber))) &&
  (value.layout === undefined || isCustomLayout(value.layout)) &&
  (value.deal === undefined || isGridSize(value.deal)) &&
  (value.grid === undefined || isGridSize(value.grid)) &&
  (value.seen === undefined || isSeen(value.seen)) &&
  (value.restarts === undefined || isRestarts(value.restarts)) &&
  (value.recent === undefined || isFiniteNumber(value.recent));

/** The closed screens that exist among `count`, once each and in the order they closed. One screen stays open. */
export function closedScreens(saved: readonly number[] | undefined, count: number) {
  const closed = Array.from(new Set(saved ?? [])).filter(
    index => Number.isInteger(index) && index >= 0 && index < count,
  );
  return closed.length < count ? closed : [];
}

/**
 * Every screen's place in the grid: the saved places while they still hold each screen once, else the dealt order.
 * Screens added to a grown grid take the new places after them.
 */
export function screenOrder(saved: number[] | undefined, count: number) {
  const known = saved?.length ?? 0;
  const kept =
    saved &&
    known <= count &&
    new Set(saved).size === known &&
    saved.every(place => Number.isInteger(place) && place >= 0 && place < known);
  return kept
    ? [...saved, ...Array.from({ length: count - known }, (_, index) => known + index)]
    : Array.from({ length: count }, (_, index) => index);
}

/** The settings that deal the queue. Under any others a saved page and seed name different scenes. */
export const queueKey = (settings: Settings) =>
  JSON.stringify([
    settings.sceneOrder,
    settings.spreadScenes,
    settings.avoidDuplicates,
    settings.splitScenes,
    settings.totalScreens,
  ]);

function read(storage: "sessionStorage" | "localStorage"): SavedSession | null {
  try {
    const session = JSON.parse(window[storage].getItem(SESSION_STORAGE_KEY) ?? "null");
    return isSession(session) ? session : null;
  } catch {
    return null;
  }
}
/**
 * The session this tab saved itself, which a reload returns to whatever other tabs have saved since. A tab that has
 * none yet continues the one any tab saved last.
 */
export const readSession = () => read("sessionStorage") ?? read("localStorage");
export function writeSession(session: SavedSession) {
  const text = JSON.stringify(session);
  let saved = false;
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, text);
    saved = true;
  } catch {
    // An older copy would hide the session saved below.
    try {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {}
  }
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, text);
    saved = true;
  } catch {}
  return saved;
}
