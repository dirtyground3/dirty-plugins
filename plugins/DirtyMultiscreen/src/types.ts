import type * as R from "react";
import type { HubApi, SceneCondition } from "../../DirtyPlugins/src/types";
import type { CustomLayout, Edge } from "./domain/custom";
import type { DropPointer } from "./domain/dropGuide";
import type { Crop } from "./domain/layout";
import type { Ordering } from "./domain/order";
export type SceneOrder = "random" | "fresh" | "unwatched" | "favorites" | "newest" | "mix" | "list";
export type Hub = Pick<HubApi, "graphql" | "react" | "native" | "getPluginSettings" | "captureEnabled" | "debugLog">;
export interface Settings {
  totalScreens: number;
  rows: number;
  columns: number;
  sceneOrder: SceneOrder;
  spreadScenes: boolean;
  avoidDuplicates: boolean;
  splitScenes: boolean;
  markerDuration: number;
  moveWithoutEditing: boolean;
}
/** The buttons a screen can show at its top left. */
export type ScreenButton = "sceneLink" | "performers" | "studio" | "search" | "oCounter";
/** The buttons the player can show at the top right. */
export type CornerButton = "oCounter" | "menu" | "pause" | "close";
export interface PlaybackSettings {
  startMuted: boolean;
  /** Turning on a screen's sound turns off the others'. */
  oneAudio: boolean;
  randomStart: boolean;
  loop: boolean;
  /** Next skips what the other screens have played in this session. */
  skipSeen: boolean;
  pauseWhenHidden: boolean;
  tvMode: boolean;
  tvModeDuration: number;
  /** The most seconds a video stays on show while the next one loads; 0 replaces it at once. */
  nextVideoWait: number;
}
/** Whether the open screens loop or fill: all of them, none, or "mixed" when some have a choice of their own. */
export type ScreensState = boolean | "mixed";
/** Raised by the menu's Loop scenes and Fit videos: every screen drops its own choice of that option. */
export type ScreenResets = Record<"loop" | "fill", number>;
export interface Performer {
  id: string;
  name?: string | null;
  image_path?: string | null;
}
export interface Studio {
  id: string;
  name?: string | null;
  image_path?: string | null;
}
/** The performer or studio that the next scene a button asks for shares with the playing one. */
export interface Related {
  kind: "performer" | "studio";
  id: string;
}
export interface Scene {
  id: string;
  title?: string | null;
  resume_time?: number | null;
  paths?: { stream?: string | null; vtt?: string | null };
  sceneStreams?: { url: string; mime_type?: string; label?: string }[];
  files?: { basename?: string; duration?: number; width?: number | null; height?: number | null }[];
  play_count?: number | null;
  last_played_at?: string | null;
  o_counter?: number | null;
  rating100?: number | null;
  created_at?: string | null;
  performers?: Performer[];
  studio?: Studio | null;
}
export interface Marker {
  id: string;
  title: string;
  seconds: number;
  end_seconds?: number | null;
  primary_tag: { name: string };
  scene: Scene;
}
export interface Item {
  id: string;
  title: string;
  scene: Scene;
  playbackRange?: { start: number; end: number };
  /** Added to a pane from outside its page, so the saved session keeps it. */
  outsidePage?: boolean;
}
export interface SessionSearchResult {
  count: number;
  items: Item[];
}
/** Native search and filters, with an optional shuffle of their results. */
export type SearchCondition = Pick<SceneCondition, "find" | "scene"> & { shuffleSeed?: number };
/** A session's queue as one of its screens plays it, so that screen plays on the same way in another session. */
export interface SessionQueue {
  scope: QueryVariables;
  marker: boolean;
  markerDuration: number;
  /** How each page was dealt to the session's screens, and which of them this is. */
  deal: { ordering: Ordering; split: boolean; seed: number; screens: number; screen: number };
}
/** What a screen's own queue plays: a search's filters, sort and page size, or the session its screen came from. */
export type OwnQueue =
  { condition: SearchCondition; session?: undefined } | { session: SessionQueue; condition?: undefined };
export type CatalogQueue = OwnQueue & { pageCount: number };
export interface CatalogChoice {
  condition: SearchCondition;
  page: number;
  result: SessionSearchResult;
}
/** What a dropped link plays: one item, its new queue when it brings one, and the second it starts at. */
export interface Drop {
  item: Item;
  choice?: CatalogChoice;
  time?: number;
}
/** Reads a dropped link; null when it holds nothing to play. A new queue starts past the `taken` items. */
export type ReadDrop = (uriList: string, taken: ReadonlySet<string>, signal: AbortSignal) => Promise<Drop | null>;
export type SessionSearch = (
  condition: SearchCondition,
  page: number,
  signal: AbortSignal,
) => Promise<SessionSearchResult>;
/** The queue pages that hold the related items, in order, and a performer's items the queue does not hold. */
export type FindRelated = (related: Related, signal: AbortSignal) => Promise<{ pages: number[]; outside: Item[] }>;
/** The queue page that holds an item. */
export type FindPage = (item: Item, signal: AbortSignal) => Promise<number | undefined>;
export type ListKind = "scenes" | "markers";
/** One `stash-scenes:context` event after validation; `ids: null` withdraws the plugin's list for the path. */
export interface Announcement {
  source: string;
  path: string;
  kind: ListKind;
  ids: string[] | null;
  keepOrder: boolean;
  label: string;
}
/** A list another plugin announced, launched as IDs in its own order. */
export interface PluginList {
  source: "plugin-list";
  kind: ListKind;
  ids: string[];
  keepOrder: boolean;
  label: string;
}
type SelectionSource =
  "selection" | "marker-selection" | "performer-selection" | "studio-selection" | "tag-selection" | "group-selection";
export type LaunchContext =
  | PluginList
  | { source: SelectionSource; selectedIds: string[] }
  | { source: "filter"; filter: Record<string, unknown>; sceneFilter: Record<string, unknown> }
  | { source: "marker-filter"; filter: Record<string, unknown>; markerFilter: Record<string, unknown> }
  | { source: "performer-filter"; filter: Record<string, unknown>; performerFilter: Record<string, unknown> }
  | { source: "studio-filter"; filter: Record<string, unknown>; studioFilter: Record<string, unknown> }
  | { source: "tag-filter"; filter: Record<string, unknown>; tagFilter: Record<string, unknown> }
  | { source: "group-filter"; filter: Record<string, unknown>; groupFilter: Record<string, unknown> }
  | { source: "performer-detail"; performerId: string }
  | { source: "studio-detail"; studioId: string }
  | { source: "tag-detail"; tagId: string }
  | { source: "group-detail"; groupId: string };
export type MarkerContext =
  | Extract<LaunchContext, { source: "marker-filter" }>
  | { source: "marker-selection"; selectedIds: string[] }
  | (PluginList & { kind: "markers" });
export interface ListContext {
  filter: { makeFindFilter(): Record<string, unknown>; makeFilter(): Record<string, unknown> };
  selectedIds: Set<string>;
}
export interface QueryVariables extends Record<string, unknown> {
  filter: Record<string, unknown>;
  ids?: string[];
  /** A whole ID list, loaded `filter.per_page` IDs at a time. Never sent to Stash. */
  list?: string[];
  scene_filter?: Record<string, unknown>;
  scene_marker_filter?: Record<string, unknown>;
}
export interface QueryResult {
  findScenes: { count: number; scenes: Scene[] };
  findSceneMarkers: { count: number; scene_markers: Marker[] };
  findPerformers: { performers: { id: string }[] };
  findStudios: { studios: { id: string }[] };
  findTags: { tags: { id: string }[] };
  findGroups: { groups: { id: string }[] };
}
export interface Player {
  currentTime(): number;
  currentTime(value: number): void;
  duration(): number;
  play(): Promise<unknown> | undefined;
  readyState(): number;
  seeking(): boolean;
  volume(): number;
  volume(value: number): void;
  muted(): boolean;
  muted(value: boolean): void;
  isDisposed?(): boolean;
  persistVolume?(): { enabled: boolean; ready(): void };
  abLoopPlugin?: AbLoopPlugin;
  on(event: string, listener: () => void): void;
  off?(event: string, listener: () => void): void;
  ready(listener: () => void): void;
}
/** The native player's A/B loop. An unset start is 0 and an unset end is false. */
export interface AbLoopOptions {
  start: number | false;
  end: number | false;
  enabled: boolean;
}
/** Stash's A/B loop plugin (videojs-abloop), which calls `onOptionsChange` after every change. */
export interface AbLoopPlugin {
  getOptions(): AbLoopOptions;
  setOptions(options: Partial<AbLoopOptions>): void;
  onOptionsChange?: () => void;
}
/** A screen's A/B loop: its start, its end once set, and whether it plays. */
export interface AbLoop {
  start: number;
  end?: number;
  enabled: boolean;
}
export interface VideoPlayerElement extends Element {
  player?: Player;
}
export interface AudioState {
  muted: boolean;
  volume: number;
}
/** Fill and loop stay with the screen; flips, rotation and crop belong to the item they name. */
export interface PaneView {
  /** Absent follows Fit videos, which fills every screen. */
  fill?: boolean;
  /** Absent follows the Loop scenes setting. */
  loop?: boolean;
  flip?: { itemId: string; x: boolean; y: boolean };
  rotation?: { itemId: string; turns: 1 | 2 | 3 };
  /** The part of a cropped picture on show and its zoom; absent shows its centre. */
  crop?: { itemId: string } & Crop;
}
/** Where one pane was; absent time and audio fall back to the pane's normal start. */
export interface SavedPane {
  page: number;
  itemId: string;
  /** The scene itself when no page of the session holds it for this pane. */
  item?: Item;
  catalog?: CatalogQueue;
  time?: number;
  /** Like the time, it belongs to this visit of the item. */
  abLoop?: AbLoop;
  audio?: AudioState;
  view?: PaneView;
}
/** Where a screen is in its queue, whole, so Ctrl+Z gives it back at once. It lives only as long as the grid. */
export interface QueuePlace {
  items: Item[];
  cursor: number;
  page: number;
  catalog?: CatalogQueue;
  /** The item an unsplit or searched page was placed around. */
  inserted: { page: number; item: Item } | null;
  /** The grid's own list for the screen at that time: another one since means the session was dealt again. */
  playlist: Item[];
}
/** A screen's queue as the grid's Ctrl+Z sees it. */
export interface QueueHandle {
  /** Null while the screen plays nothing. */
  read(): QueuePlace | null;
  restore(place: QueuePlace, saved: SavedPane | null): void;
  /** Plays a dropped link once it is read. */
  play(uriList: string): void;
}
/** Every item played in a session with the screen that played it last, in that order. */
export type SeenItems = Array<[itemId: string, screen: number]>;
/** What the screens of a session have played, and where each of them last started its list over. */
export interface SeenHistory {
  seen: SeenItems;
  /** By screen, how many of the seen items had played when it last started over; absent while none has. */
  restarts?: number[];
}
/** Enough to deal the same queue again: playlists are rebuilt from these seeds, never stored. */
export interface SavedSession {
  context: LaunchContext | null;
  queue: string;
  sort?: string;
  seed: number;
  now: number;
  panes: Array<SavedPane | null>;
  /** The grid place of each pane; absent is the dealt order. */
  order?: number[];
  /** Panes closed in edit mode, in the order they closed; absent when every screen plays. */
  closed?: number[];
  /** The layout made by resizing or docking; absent when the preset grid is on show. */
  layout?: CustomLayout;
  /** The grid the queue was dealt for, when + has grown the grid since; absent when it is the current grid. */
  deal?: GridSize;
  /**
   * The grid on show when the session was saved, in which it goes on. Without it the layout and closed screens are
   * dropped. Absent in saved grids, whose own settings carry it.
   */
  grid?: GridSize;
  /** What the screens have played; absent in saved grids, which open with nothing seen. */
  seen?: SeenItems;
  /** Where each screen last started its list over, as in SeenHistory. */
  restarts?: number[];
  /** The autosave this session keeps up to date, once it has one. */
  recent?: number;
}
/** The grid's side of the changes the route makes to the screens. */
export interface ScreensHandle {
  /**
   * Ctrl+Z takes back changes to the screens; the route records its own before making them. With `grownTo`, the change
   * also grows the grid to that size, which Ctrl+Z takes back with it.
   */
  record(grownTo?: GridSize): void;
  /** The screens as they are shown, closed ones included: the custom layout, else the preset's rows. */
  structure(): CustomLayout;
  /** Puts the screens in this layout with these screens closed, first growing the grid to `grownTo`, as one step for Ctrl+Z. */
  arrange(layout: CustomLayout, closed: number[], grownTo?: GridSize): void;
}
/** What a grid's pane holds at one moment, with every pane's item so a saved grid can return to it. */
export interface GridSnapshot {
  panes: Array<SavedPane | null>;
  order: number[];
  closed?: number[];
  layout?: CustomLayout;
}
/** The settings that deal a saved grid's queue; opening the grid makes them the current settings. */
export type SavedGridSettings = Pick<
  Settings,
  "rows" | "columns" | "sceneOrder" | "spreadScenes" | "avoidDuplicates" | "splitScenes"
> & { fitVideos?: boolean };
/** A grid kept in the shared database: its screens as a session, and the settings that session was dealt under. */
export interface SavedGrid {
  settings: SavedGridSettings;
  session: SavedSession;
}
export interface SavedGridSummary {
  id: number;
  name: string;
  rows: number;
  columns: number;
  /** Seconds since the epoch. */
  updatedAt: number;
  /** Saved automatically while it played; only the newest few stay. */
  recent: boolean;
}
/** Where the screens were, without their scenes: places numbered 0, 1, 2… in reading order. */
export interface SavedLayout {
  id: number;
  name: string;
  screens: number;
  /** Seconds since the epoch. */
  updatedAt: number;
  /** Null when the stored layout cannot be read. */
  layout: CustomLayout | null;
}
export interface GridSize {
  columns: number;
  rows: number;
}
export type DropZone = { target: number; side: "center" } | { target: number | "grid"; side: Edge };

/** What a drag does where it ends: move or copy its screen, or play its link. */
export type DragAction = "move" | "copy" | "play";
/** A screen on its way to another Multiscreen: its queue, and what it plays there and how. */
export interface ScreenOffer {
  /** The drag's ID, by which the screen it came from knows it was taken. */
  id: string;
  pane: SavedPane;
}
/** Moves screens in the grid. A screen keeps its index, queue and player; only its place changes. */
export interface SwapControls {
  /** A click picks the screen up, or swaps it with the one picked up before. */
  toggle(index: number): void;
  /** null for a link or a screen of another Multiscreen. */
  dragStart(index: number | null): void;
  /** Called once a drag has lifted its screen. The grid resolves the visible target under the pointer. */
  dragOver(pointer: DropPointer, action?: DragAction): void;
  /** `dropped` is the link to play, or the whole screen, which a copy or a screen of another Multiscreen needs. */
  dragEnd(pointer: DropPointer | null, dropped?: ScreenOffer | string | null): void;
  cancel(): void;
}
/** One screen's picture choices, shown by edit mode's controls and by the right-click menu. */
export interface PictureControls {
  fill: boolean;
  flipX: boolean;
  flipY: boolean;
  loop: boolean;
  rotation: number;
  /** Absent while this is the only open screen. */
  onClose?(): void;
  onFill(fill: boolean): void;
  onFlip(x: boolean, y: boolean): void;
  onLoop(loop: boolean): void;
  onRotate(): void;
}
export interface NativePlayerProps {
  scene: Scene;
  autoplay: boolean;
  hideScrubberOverride: boolean;
  initialTimestamp: number;
  permitLoop: boolean;
  onComplete(): void;
  onNext(): void;
  onPrevious(): void;
  sendSetTimestamp(callback: (seconds: number) => void): void;
}
export type NativePlayer = R.ComponentType<NativePlayerProps>;
export type UseFindScene = (id: string) => { loading: boolean; error?: Error; data?: { findScene?: Scene | null } };
// Native Stash patch props are host-owned and vary by version. This is the
// sole permissive boundary; domains, effects and component props stay typed.
export interface LoadedPlayerProps {
  audioState: AudioState;
  /** Whether Next and Previous work: not while the screen's video loads. */
  canSkip: boolean;
  item: Item;
  nativePlayer: NativePlayer;
  nextItem(): void;
  previousItem(): void;
  onAudioStateChange(value: AudioState): void;
  onPositionChange(seconds: number): void;
  onAbLoopChange(value: AbLoop | undefined): void;
  /** The video can play from its start. */
  onReady(): void;
  /** Whether people see this video, or see the one before it (`held`) while this one is `waiting`. */
  phase: "shown" | "held" | "waiting";
  playback: PlaybackSettings;
  /** Takes precedence over every other start of this item. */
  resumeTime?: number;
  resumeAbLoop?: AbLoop;
  scene: Scene;
  /** The browser refuses sound until the first press, so the video plays muted. */
  soundBlocked: boolean;
}
/** One video of a screen. The same item can load again, so each load has its own ID. */
export interface ScreenVideo {
  id: number;
  item: Item;
  /** Changes when the item already playing must start again at another time. */
  replay: number;
}
export interface TileProps {
  /** The audio this tile starts with instead of the start-muted setting. */
  audio?: AudioState;
  /** With Keep one audio on, only another screen can be heard until this one is turned on. */
  keepMuted: boolean;
  canSkip: boolean;
  /** The video still on show while `next` loads. */
  held: ScreenVideo | null;
  next: ScreenVideo;
  nativePlayer: NativePlayer;
  nextItem(): void;
  onAudioChange(value: AudioState): void;
  onPositionChange(seconds: number): void;
  onAbLoopChange(value: AbLoop | undefined): void;
  /** The video with this ID can play, so it takes the held one's place, and Next and Previous work again. */
  onShow(id: number): void;
  previousItem(): void;
  playback: PlaybackSettings;
  resumeTime?: number;
  resumeAbLoop?: AbLoop;
  soundBlocked: boolean;
  useFindScene: UseFindScene;
}
/** The custom layout with `pane` moved to where an added screen goes. */
export type PlaceScreen = (pane: number) => CustomLayout | null;
export interface GridProps {
  avoidDuplicates: boolean;
  /** Panes closed in edit mode. They keep their place, queue and saved state while closed. */
  closed: number[];
  /** The custom rows once an edge has been dragged; null while the grid is on show. */
  layout: CustomLayout | null;
  onLayoutChange(layout: CustomLayout | null): void;
  /** Ctrl+Z gives back the screens closed before a change. */
  onClosedChange(closed: number[]): void;
  continuation?: {
    initialPage: number;
    pageCount: number;
    /** The screens split each page, so a screen's own list holds only its part. */
    split: boolean;
    loadPage(page: number): Promise<Item[][]>;
  };
  /** Edit mode shows every screen's own picture controls. */
  editing: boolean;
  /** Leaves edit mode for every screen. */
  onFinishEditing(): void;
  /** Outside edit mode, pictures and edges still drag; only the pointer shows it. */
  moveWithoutEditing: boolean;
  /** Outside edit mode, a right-click opens that screen's picture options as a menu. */
  rightClickOptions: boolean;
  /** Dragged dividers stick at eighths of their split; Shift resizes freely. */
  snapDividers: boolean;
  fitVideos: boolean;
  findRelated: FindRelated;
  findPage: FindPage;
  readDrop: ReadDrop;
  /** The session's queue as this screen plays it, to go on with elsewhere. */
  sessionQueue(screen: number): CatalogQueue | null;
  columns: number;
  rows: number;
  totalScreens: number;
  nativePlayer: NativePlayer;
  /** Whether the connection to Stash has room to load a screen's next video while the current one plays. */
  holdVideos: boolean;
  /** Whether the browser refuses sound until the first press; every screen then plays muted. */
  soundBlocked: boolean;
  /** A press, after which the browser allows sound. */
  onTurnOnSound(): void;
  /** Closes a pane in edit mode; the grid never closes its last open one. */
  onCloseScreen(index: number): void;
  /** Another Multiscreen has taken the last open screen. */
  onEmptied(): void;
  /** Opens the screen + would open, in the layout `place` gives it; absent while the grid is full. */
  onAddScreen?(place: PlaceScreen): void;
  /** Ctrl+Z and Ctrl+Y move between a grid that + or a layout grew and its size before, without dealing the queue again. */
  onResize(grid: GridSize): void;
  onSessionChange(snapshot: GridSnapshot & SeenHistory): void;
  onVisibleSceneIdsChange(ids: string[]): void;
  /** Reports whether the open screens loop, and null when the grid leaves. */
  onLoopChange(loop: ScreensState | null): void;
  /** Reports whether the open screens fill, and null when the grid leaves. */
  onFillChange(fill: ScreensState | null): void;
  playback: PlaybackSettings;
  /** Every screen drops its own loop or fill and follows Loop scenes or Fit videos again. */
  resets: ScreenResets;
  playlists: Item[][];
  /** Pane positions of a resumed session, read when the grid mounts. */
  savedPanes?: Array<SavedPane | null>;
  /** Grid places of a resumed session, read when the grid mounts. */
  savedOrder?: number[];
  /** What a resumed session has played, read when the grid mounts. */
  savedSeen?: SeenHistory;
  /** Filled by the grid while it is mounted: the screens as they are now. */
  snapshotRef: R.MutableRefObject<(() => GridSnapshot) | null>;
  /** Filled by the grid while it is mounted, for the changes to the screens that the route makes. */
  screensRef: R.MutableRefObject<ScreensHandle | null>;
  searchSession: SessionSearch;
  /** The buttons every screen shows, in order. */
  screenButtons: ScreenButton[];
  useFindScene: UseFindScene;
}
export interface CounterAction {
  busy: boolean;
  done: boolean;
  pendingIds: string[] | null;
}
