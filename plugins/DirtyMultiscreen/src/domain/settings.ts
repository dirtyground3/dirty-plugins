import { defaults as DEFAULT_SETTINGS, limits as LIMITS, options as OPTIONS } from "@generated/multiscreen.settings";
import { clampInteger, coerceBoolean } from "../../../DirtyPlugins/src/shared/values";
import type {
  CornerButton,
  GridSize,
  PlaybackSettings,
  SavedGridSettings,
  SceneOrder,
  ScreenButton,
  Settings,
} from "../types";

const MAX_SCENE_PAGE_SIZE = 240;
export const NON_RANDOM_SCENE_SORT = "title";
const SCENE_ORDERS = new Set<string>(OPTIONS.sceneOrder.map(option => option.value));
export { DEFAULT_SETTINGS };
/** The largest grid the edit-mode picker offers. */
export const GRID_LIMITS = { rows: LIMITS.rows.max, columns: LIMITS.columns.max };

/** How many recent grids Saved grids keeps; 0 saves none. */
export const normalizeRecentGrids = (rawSettings: Record<string, unknown>) =>
  clampInteger(rawSettings.recentGrids, DEFAULT_SETTINGS.recentGrids, LIMITS.recentGrids.min, LIMITS.recentGrids.max);

/** Layout is independent of query settings: toggling it must never reload the playing queues. */
export const normalizeFitVideos = (rawSettings: Record<string, unknown>) =>
  coerceBoolean(rawSettings.fitVideos, DEFAULT_SETTINGS.fitVideos);
/** Whether dragged dividers stick at eighths, chosen in the grid picker. */
export const normalizeSnapDividers = (rawSettings: Record<string, unknown>) =>
  coerceBoolean(rawSettings.snapDividers, DEFAULT_SETTINGS.snapDividers);
/** Whether screens move and resize outside edit mode. */
export const normalizeMoveWithoutEditing = (rawSettings: Record<string, unknown>) =>
  coerceBoolean(rawSettings.moveWithoutEditing, DEFAULT_SETTINGS.moveWithoutEditing);
/** Whether a right-click shows a screen's edit controls outside edit mode. */
export const normalizeRightClickOptions = (rawSettings: Record<string, unknown>) =>
  coerceBoolean(rawSettings.rightClickOptions, DEFAULT_SETTINGS.rightClickOptions);

/** A row of the player's buttons: the setting that shows each one, in their first order, and the one for their order. */
export interface ButtonRow<Key extends string> {
  settings: Record<Key, keyof typeof DEFAULT_SETTINGS>;
  order: keyof typeof DEFAULT_SETTINGS;
  /** The button that lines set apart from its neighbours. */
  apart?: Key;
}
/** The buttons at the top left of every screen. */
export const SCREEN_BUTTONS: ButtonRow<ScreenButton> = {
  settings: {
    sceneLink: "showSceneLink",
    performers: "showPerformerNavigation",
    studio: "showStudioNavigation",
    search: "showSceneSearch",
    oCounter: "showOCounter",
  },
  order: "screenButtonOrder",
  apart: "oCounter",
};
/** The buttons in the player's top-right corner. */
export const CORNER_BUTTONS: ButtonRow<CornerButton> = {
  settings: {
    oCounter: "showVisibleOCounter",
    menu: "showMainMenu",
    pause: "showPauseAll",
    close: "showClose",
  },
  order: "cornerButtonOrder",
};
/** Every setting a row's control edits. */
export const buttonSettings = ({ settings, order }: ButtonRow<string>): string[] => [...Object.values(settings), order];
/** Every button of a row in the saved order; one the order does not name comes last. */
export function buttonOrder<Key extends string>(row: ButtonRow<Key>, rawSettings: Record<string, unknown>): Key[] {
  const known = Object.keys(row.settings) as Key[];
  const saved = String(rawSettings[row.order] ?? "").split(",");
  return Array.from(new Set([...saved.filter((key): key is Key => known.includes(key as Key)), ...known]));
}
/**
 * The buttons a row shows, in order. Like Fit videos, they stay out of the query settings, so changing them never
 * reloads the queues.
 */
export const shownButtons = <Key extends string>(row: ButtonRow<Key>, rawSettings: Record<string, unknown>): Key[] =>
  buttonOrder(row, rawSettings).filter(key => {
    const name = row.settings[key];
    return coerceBoolean(rawSettings[name], DEFAULT_SETTINGS[name] as boolean);
  });

export function normalizeSettings(rawSettings: Record<string, unknown>): Settings {
  const rows = clampInteger(rawSettings.rows, DEFAULT_SETTINGS.rows, LIMITS.rows.min, LIMITS.rows.max);
  const columns = clampInteger(rawSettings.columns, DEFAULT_SETTINGS.columns, LIMITS.columns.min, LIMITS.columns.max);
  return {
    // Every cell of the grid plays.
    totalScreens: rows * columns,
    rows,
    columns,
    sceneOrder: (typeof rawSettings.sceneOrder === "string" && SCENE_ORDERS.has(rawSettings.sceneOrder)
      ? rawSettings.sceneOrder
      : DEFAULT_SETTINGS.sceneOrder) as SceneOrder,
    spreadScenes: coerceBoolean(rawSettings.spreadScenes, DEFAULT_SETTINGS.spreadScenes),
    avoidDuplicates: coerceBoolean(rawSettings.avoidDuplicates, DEFAULT_SETTINGS.avoidDuplicates),
    splitScenes: coerceBoolean(rawSettings.splitScenes, DEFAULT_SETTINGS.splitScenes),
    markerDuration: clampInteger(
      rawSettings.markerDuration,
      DEFAULT_SETTINGS.markerDuration,
      LIMITS.markerDuration.min,
      LIMITS.markerDuration.max,
    ),
  };
}
/** The settings the queue was dealt under: a grid grown by + keeps the queue of the grid it grew from. */
export const dealtSettings = (settings: Settings, deal: GridSize | null | undefined): Settings =>
  deal ? { ...settings, rows: deal.rows, columns: deal.columns, totalScreens: deal.rows * deal.columns } : settings;
/** The grid one screen larger: a column while it is no wider than tall, else a row; null at the largest grid. */
export function growGrid({ columns, rows }: GridSize): GridSize | null {
  const wider = columns < GRID_LIMITS.columns,
    taller = rows < GRID_LIMITS.rows;
  if (wider && (columns <= rows || !taller)) return { columns: columns + 1, rows };
  return taller ? { columns, rows: rows + 1 } : null;
}
/** The settings a saved grid keeps: the grid itself and what deals its queue. */
export function savedGridSettings(settings: Settings, fitVideos: boolean): SavedGridSettings {
  return {
    fitVideos,
    rows: settings.rows,
    columns: settings.columns,
    sceneOrder: settings.sceneOrder,
    spreadScenes: settings.spreadScenes,
    avoidDuplicates: settings.avoidDuplicates,
    splitScenes: settings.splitScenes,
  };
}
/**
 * The Playback settings, which the main menu also switches. Like Fit videos they stay out of the query settings, so
 * switching one never reloads the playing queues.
 */
export function normalizePlayback(rawSettings: Record<string, unknown>): PlaybackSettings {
  return {
    startMuted: coerceBoolean(rawSettings.startMuted, DEFAULT_SETTINGS.startMuted),
    oneAudio: coerceBoolean(rawSettings.oneAudio, DEFAULT_SETTINGS.oneAudio),
    randomStart: coerceBoolean(rawSettings.randomStart, DEFAULT_SETTINGS.randomStart),
    loop: coerceBoolean(rawSettings.loopScenes, DEFAULT_SETTINGS.loopScenes),
    skipSeen: coerceBoolean(rawSettings.skipSeen, DEFAULT_SETTINGS.skipSeen),
    pauseWhenHidden: coerceBoolean(rawSettings.pauseWhenHidden, DEFAULT_SETTINGS.pauseWhenHidden),
    tvMode: coerceBoolean(rawSettings.tvMode, DEFAULT_SETTINGS.tvMode),
    tvModeDuration: clampInteger(
      rawSettings.tvModeDuration,
      DEFAULT_SETTINGS.tvModeDuration,
      LIMITS.tvModeDuration.min,
      LIMITS.tvModeDuration.max,
    ),
    nextVideoWait: clampInteger(
      rawSettings.nextVideoWait,
      DEFAULT_SETTINGS.nextVideoWait,
      LIMITS.nextVideoWait.min,
      LIMITS.nextVideoWait.max,
    ),
  };
}
export function getSceneLimit(settings: Pick<Settings, "splitScenes" | "totalScreens">) {
  const multiplier = settings.splitScenes ? 8 : 12;
  return Math.min(MAX_SCENE_PAGE_SIZE, Math.max(settings.totalScreens, settings.totalScreens * multiplier));
}
