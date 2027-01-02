import type * as R from "react";
import { CONNECTION_HELP, sharesConnection, streamLimit } from "../domain/connections";
import { isMarkerLaunchContext } from "../domain/context";
import { getMarkerItem, getSceneItem, isRelated } from "../domain/items";
import { growPlaylists, pagePlaylists, pagesHolding } from "../domain/playlists";
import {
  CONTROLS_IDLE_MS,
  useClickAwayFinish,
  useConnectionsFull,
  useIdle,
  useMarkerQuery,
  useNativePlayerComponent,
  useSceneQuery,
} from "../hooks";
import { closedScreens, queueKey, readSession, writeSession } from "../domain/session";
import {
  CORNER_BUTTONS,
  dealtSettings,
  getSceneLimit,
  GRID_LIMITS,
  growGrid,
  normalizeFitVideos,
  normalizeMoveWithoutEditing,
  normalizePlayback,
  normalizeRightClickOptions,
  normalizeSnapDividers,
  normalizeRecentGrids,
  normalizeSettings,
  savedGridSettings,
  SCREEN_BUTTONS,
  shownButtons,
} from "../domain/settings";
import { loadGridSize, storeGridSize, useRecentGrid } from "../savedGrids";
import { saveScreenshot } from "../screenshot";
import { contexts, DirtyPlugins, PLUGIN_ID, PluginApi, React } from "../runtime";
import { icon, PluginIconButton, StateView } from "./Controls";
import { VisibleOCounterButton } from "./Counter";
import { refuseLink, useDrops } from "./Drops";
import { NativeMultiscreenGrid } from "./Grid";
import { GridChangeDialog } from "./GridPicker";
import { MainMenu } from "./MainMenu";
import type { PlaybackOption } from "./MainMenu";
import { PauseAllButton } from "./PauseAllButton";
import { useBlockedSound } from "./SoundNote";
import { usePresentation } from "./usePresentation";
import { fillShape, layoutShape, leaves, readingOrder } from "../domain/custom";
import type { CustomLayout } from "../domain/custom";
import type {
  CornerButton,
  FindPage,
  FindRelated,
  GridProps,
  GridSize,
  GridSnapshot,
  Item,
  LaunchContext,
  PlaceScreen,
  SavedGrid,
  SavedGridSummary,
  SavedSession,
  SceneOrder,
  ScreensHandle,
  ScreenResets,
  ScreensState,
  SeenHistory,
  SessionSearch,
} from "../types";
const closeRoute = () => {
  if (window.history.length > 1) window.history.back();
  else window.location.assign("/scenes");
};
const keepsOrder = (context: LaunchContext | null) => context?.source === "plugin-list" && context.keepOrder;
/** A list launched with keepOrder plays in its own order whatever the Scene order setting says. */
const playSettings = (data: Record<string, unknown>, keepOrder: boolean) =>
  normalizeSettings(keepOrder ? { ...data, sceneOrder: "list" } : data);
/** The most screens a grid holds: added screens take their lanes from a deal this wide. */
const WIDEST_DEAL = GRID_LIMITS.rows * GRID_LIMITS.columns;
/** Opening a saved grid starts the player over, so it reads that grid as the session to resume. */
export function MultiscreenRoute() {
  const [generation, setGeneration] = React.useState(0);
  return <MultiscreenSession key={generation} onRestart={() => setGeneration(value => value + 1)} />;
}
function MultiscreenSession({ onRestart }: { onRestart(): void }) {
  DirtyPlugins.react.usePageTitle("DirtyMultiscreen");
  const snapshotRef = React.useRef<(() => GridSnapshot) | null>(null);
  const screensRef = React.useRef<ScreensHandle | null>(null);
  // Set once a saved grid has replaced this session, whose own last save must not overwrite it.
  const replaced = React.useRef(false);
  const [visibleNativeSceneIds, setVisibleNativeSceneIds] = React.useState<string[]>([]);
  const [editing, setEditing] = React.useState(false);
  // The top-right buttons stay visible in edit mode and otherwise show while the mouse is near them.
  const floatingRef = React.useRef<HTMLDivElement | null>(null);
  const routeRef = React.useRef<HTMLDivElement | null>(null);
  const controlsIdle = useIdle(floatingRef, CONTROLS_IDLE_MS, editing);
  const { presenting, resting, present } = usePresentation();
  const sound = useBlockedSound();
  const [pendingGrid, setPendingGrid] = React.useState<GridSize | null>(null);
  // Stash serves the page and its videos alike, so the protocol that brought the page is the videos' too.
  const [protocol] = React.useState(
    () => (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol,
  );
  const streams = streamLimit(protocol);
  const [streamsSeen, setStreamsSeen] = React.useState(false);
  // A launch context means the header button just chose a scope; without one the saved session continues.
  const [launch] = React.useState(() => {
    const context = contexts.readLaunchContext();
    // An empty list never mounts the grid, so it is used once and the saved session stays for the next launch.
    if (context?.source === "plugin-list" && !context.ids.length) contexts.storeLaunchContext(null);
    const saved = context ? null : readSession();
    return { context: context ?? saved?.context ?? null, saved };
  });
  // A session goes on in the grid it was saved under, whatever another tab chose for this address since.
  const sessionGrid = React.useRef<GridSize | undefined>(launch.saved?.grid);
  // Choosing another order in the shuffle menu ends a list's own order.
  const [launchContext, setLaunchContext] = React.useState(launch.context);
  const keepOrder = keepsOrder(launchContext);
  const resume = React.useRef<SavedSession | null>(launch.saved);
  // Screens closed in edit mode stay closed through reshuffles; another grid opens them all. Closed screens and a
  // layout saved without their grid may not fit this one.
  const [closed, setClosed] = React.useState<number[]>(() => (launch.saved?.grid && launch.saved.closed) ?? []);
  // Resizing a divider or docking a screen makes a custom grid until a preset is chosen again.
  const [layout, setLayout] = React.useState<CustomLayout | null>(
    () => (launch.saved?.grid && launch.saved.layout) ?? null,
  );
  // The grid the queue was dealt for. + grows the grid without dealing again, so the playing screens go on.
  const [dealtGrid, setDealtGrid] = React.useState<GridSize | null>(() => launch.saved?.deal ?? null);
  const markerMode = isMarkerLaunchContext(launchContext);
  const [settingsQuery, setSettingsQuery] = React.useState<{
    loading: boolean;
    error: Error | null;
    data: Record<string, unknown>;
  }>({ loading: true, error: null, data: {} });
  const request = React.useRef(0);
  React.useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  // One settings write at a time, so each carries the revision the one before it returned.
  const settingsWrites = React.useRef<Promise<unknown>>(Promise.resolve());
  const queueWrite = <T,>(write: () => Promise<T>) => {
    const next = settingsWrites.current.then(write);
    settingsWrites.current = next.catch(() => undefined);
    return next;
  };
  // The settings as last read or saved here. A change is saved on top of them, so it never undoes another's.
  const storedSettings = React.useRef<Record<string, unknown>>({});
  const readSettings = () =>
    DirtyPlugins.getPluginSettings(PLUGIN_ID).then(stored => {
      storedSettings.current = stored;
      return stored;
    });
  /**
   * Saves a change. A grid chosen here is also saved as this address's own, so another address keeps its grid;
   * other settings never touch it.
   */
  const writeSettings = (change: Record<string, unknown>, grid?: GridSize) => {
    if (grid) sessionGrid.current = grid;
    return queueWrite(async () => {
      const save = async (stored: Record<string, unknown>) => {
        const data = { ...stored, ...change };
        const saved = await DirtyPlugins.configurePlugin(PLUGIN_ID, data);
        storedSettings.current = data;
        return saved;
      };
      // Refused when another tab saved since: the change goes on top of what it saved.
      const saved = await save(storedSettings.current).catch(async () => save(await readSettings()));
      if (grid) await storeGridSize(grid);
      return saved;
    });
  };
  const reloadSettings = React.useCallback(() => {
    const revision = ++request.current;
    setSettingsQuery(current => ({ ...current, loading: true, error: null }));
    // Both read after the changes still being saved, so neither misses one.
    return queueWrite(() =>
      Promise.all([
        readSettings(),
        // Unread, the grid chosen last at any address applies, and only a grid chosen here replaces this address's.
        loadGridSize().catch(error => {
          DirtyPlugins.debugLog(PLUGIN_ID, "Could not read this address's grid", { error: String(error) });
          return undefined;
        }),
      ]),
    )
      .then(([stored, grid]) => {
        if (request.current !== revision) return;
        const data = { ...stored, ...(sessionGrid.current ?? grid) };
        // An address seen for the first time keeps the grid it opens with, whatever another address chooses later.
        if (grid === null) {
          const { rows, columns } = normalizeSettings(data);
          void queueWrite(() => storeGridSize({ rows, columns })).catch(error =>
            DirtyPlugins.debugLog(PLUGIN_ID, "Could not keep this address's grid", { error: String(error) }),
          );
        }
        const current = playSettings(data, keepsOrder(launch.context));
        // The scope stays, but seeds and pages only name the same scenes under the same queue settings.
        if (resume.current?.queue !== queueKey(dealtSettings(current, launch.saved?.deal))) {
          resume.current = null;
          setDealtGrid(null);
        }
        setSettingsQuery({ loading: false, error: null, data });
      })
      .catch(error => {
        if (request.current === revision)
          setSettingsQuery({
            loading: false,
            error: error instanceof Error ? error : new Error(String(error)),
            data: {},
          });
      });
  }, []);
  React.useEffect(() => {
    void reloadSettings();
  }, [reloadSettings]);
  const rawSettings = settingsQuery.data;
  const fitVideos = normalizeFitVideos(rawSettings);
  const snapDividers = normalizeSnapDividers(rawSettings);
  const moveWithoutEditing = normalizeMoveWithoutEditing(rawSettings);
  const rightClickOptions = normalizeRightClickOptions(rawSettings);
  // Nothing is saved before the settings say how many autosaves to keep.
  const recentGrids = settingsQuery.loading ? 0 : normalizeRecentGrids(rawSettings);
  // A launch is a new autosave; a resumed session goes on updating its own.
  const recent = useRecentGrid(recentGrids, launch.saved?.recent, id => {
    const stored = replaced.current ? null : readSession();
    if (stored) writeSession({ ...stored, recent: id });
  });
  const settings = React.useMemo(() => playSettings(rawSettings, keepOrder), [rawSettings, keepOrder]);
  // Only a grid grown past its deal plays a queue dealt for fewer screens.
  const deal = dealtGrid && dealtGrid.rows * dealtGrid.columns < settings.totalScreens ? dealtGrid : null;
  const queue = React.useMemo(() => dealtSettings(settings, deal), [settings, deal]);
  const grown = settings.totalScreens > queue.totalScreens;
  const grownRef = React.useRef(grown);
  grownRef.current = grown;
  const playbackSettings = React.useMemo(() => normalizePlayback(rawSettings), [rawSettings]);
  const screenButtons = React.useMemo(() => shownButtons(SCREEN_BUTTONS, rawSettings), [rawSettings]);
  // Whether the open screens loop and fill, which the grid reports while it plays. The menu's Loop scenes and Fit
  // videos raise their reset, which puts every screen back on the setting.
  const [screensLoop, setScreensLoop] = React.useState<ScreensState | null>(null);
  const [screensFill, setScreensFill] = React.useState<ScreensState | null>(null);
  const [resets, setResets] = React.useState<ScreenResets>({ loop: 0, fill: 0 });
  const resetScreens = (option: keyof ScreenResets) =>
    setResets(current => ({ ...current, [option]: current[option] + 1 }));
  const nativePlayerQuery = useNativePlayerComponent();
  const scenesQuery = useSceneQuery(queue, launchContext, !settingsQuery.loading && !markerMode, resume);
  const markersQuery = useMarkerQuery(queue, launchContext, !settingsQuery.loading && markerMode, resume);
  const sceneItems = React.useMemo(
    () => scenesQuery.result.scenes.map(getSceneItem).filter(item => item !== null),
    [scenesQuery.result.scenes],
  );
  const markerItems = React.useMemo(
    () =>
      markersQuery.result.scene_markers
        .map(marker => getMarkerItem(marker, settings.markerDuration))
        .filter(item => item !== null),
    [markersQuery.result.scene_markers, settings.markerDuration],
  );
  const items = markerMode ? markerItems : sceneItems;
  const activeQuery = markerMode ? markersQuery : scenesQuery;
  const explicitSelection = launchContext?.source === "selection" || launchContext?.source === "marker-selection";
  const searchSession = React.useCallback<SessionSearch>(
    async (condition, page, signal) => {
      if (markerMode) {
        const data = await markersQuery.search(condition, page, signal);
        return {
          count: data.count,
          items: data.scene_markers
            .map(marker => getMarkerItem(marker, settings.markerDuration))
            .filter(item => item !== null),
        };
      }
      const data = await scenesQuery.search(condition, page, signal);
      return { count: data.count, items: data.scenes.map(getSceneItem).filter(item => item !== null) };
    },
    [markerMode, markersQuery.search, scenesQuery.search, settings.markerDuration],
  );
  const pageSize = getSceneLimit(queue);
  const findQueued = activeQuery.findRelated;
  const findRelated = React.useCallback<FindRelated>(
    async (related, signal) => {
      if (explicitSelection) {
        const matches = items.filter(item => isRelated(item.scene, related));
        const ids = (list: Item[]) => list.map(item => item.id);
        return { pages: pagesHolding(ids(items), ids(matches), pageSize), outside: [] };
      }
      const { pages, outside } = await findQueued(related, signal);
      return { pages, outside: outside.map(getSceneItem).filter(item => item !== null) };
    },
    [explicitSelection, items, pageSize, findQueued],
  );
  const { readDrop, reader } = useDrops(settings);
  const findQueuedPage = activeQuery.findPage;
  const findPage = React.useCallback<FindPage>(
    async (item, signal) =>
      explicitSelection
        ? pagesHolding(
            items.map(({ id }) => id),
            [item.id],
            pageSize,
          )[0]
        : findQueuedPage(item.id.replace(/^marker-/, ""), signal),
    [explicitSelection, items, pageSize, findQueuedPage],
  );
  const [seed, now] = React.useMemo(
    () =>
      resume.current ? [resume.current.seed, resume.current.now] : [Math.floor(Math.random() * 4294967296), Date.now()],
    [items],
  );
  // Split lanes never share a scene, so only unsplit panes avoid duplicates.
  const avoidDuplicates = settings.avoidDuplicates && !settings.splitScenes;
  const ordering = React.useMemo(
    () => ({ order: settings.sceneOrder, spread: settings.spreadScenes, now, distinct: avoidDuplicates }),
    [settings.sceneOrder, settings.spreadScenes, now, avoidDuplicates],
  );
  const initialPage = explicitSelection ? 1 : activeQuery.page;
  const initialItems = React.useMemo(
    () => (explicitSelection ? items.slice(0, pageSize) : items),
    [items, explicitSelection, pageSize],
  );
  const dealtPlaylists = React.useMemo(
    () => pagePlaylists(initialItems, queue.totalScreens, ordering, settings.splitScenes, seed, initialPage),
    [initialItems, queue.totalScreens, ordering, settings.splitScenes, seed, initialPage],
  );
  // Added screens take lanes of the widest deal, so growing again never changes a lane that is playing.
  const playlists = React.useMemo(
    () =>
      grown ? growPlaylists(dealtPlaylists, initialItems, WIDEST_DEAL, ordering, seed, initialPage) : dealtPlaylists,
    [grown, dealtPlaylists, initialItems, ordering, seed, initialPage],
  );
  // Seeded sorts keep pages disjoint, so every launch continues through its whole scope.
  const pageCount = Math.ceil((explicitSelection ? items.length : activeQuery.result.count) / pageSize);
  const continuation = React.useMemo(
    () =>
      pageCount > 0
        ? {
            initialPage,
            pageCount,
            split: settings.splitScenes,
            loadPage: async (page: number) => {
              let nextItems;
              if (explicitSelection) nextItems = items.slice((page - 1) * pageSize, page * pageSize);
              else if (page === initialPage) nextItems = items;
              else if (markerMode) {
                const data = await markersQuery.loadPage(page);
                nextItems = data.scene_markers
                  .map(marker => getMarkerItem(marker, settings.markerDuration))
                  .filter(item => item !== null);
              } else {
                const data = await scenesQuery.loadPage(page);
                nextItems = data.scenes.map(getSceneItem).filter(item => item !== null);
              }
              const lanes = pagePlaylists(nextItems, queue.totalScreens, ordering, settings.splitScenes, seed, page);
              return grownRef.current ? growPlaylists(lanes, nextItems, WIDEST_DEAL, ordering, seed, page) : lanes;
            },
          }
        : undefined,
    [
      pageCount,
      initialPage,
      explicitSelection,
      items,
      pageSize,
      markerMode,
      markersQuery.loadPage,
      scenesQuery.loadPage,
      queue.totalScreens,
      ordering,
      settings.splitScenes,
      settings.markerDuration,
      seed,
    ],
  );
  const queueScope = activeQuery.scope;
  const sessionQueue = React.useCallback<GridProps["sessionQueue"]>(
    screen => {
      const scope = explicitSelection
        ? { filter: { page: 1, per_page: pageSize }, list: items.map(({ id }) => id.replace(/^marker-/, "")) }
        : queueScope();
      if (!scope || pageCount < 1) return null;
      // A screen added since the deal has a list of its own from a wider one.
      const added = screen >= queue.totalScreens;
      const deal = {
        ordering,
        seed,
        screen,
        split: settings.splitScenes && !added,
        screens: added ? screen + 1 : queue.totalScreens,
      };
      return { pageCount, session: { scope, marker: markerMode, markerDuration: settings.markerDuration, deal } };
    },
    [
      explicitSelection,
      pageSize,
      items,
      queueScope,
      pageCount,
      queue.totalScreens,
      ordering,
      seed,
      settings.splitScenes,
      markerMode,
      settings.markerDuration,
    ],
  );
  const loading = settingsQuery.loading || activeQuery.loading || nativePlayerQuery.loading;
  const error = settingsQuery.error ?? activeQuery.error ?? nativePlayerQuery.error;
  /** Settings chosen in the player apply at once and are saved; a failed save keeps them for this session only. */
  const saveSettings = (change: Record<string, unknown>, what: string) => {
    const data = { ...rawSettings, ...change };
    setSettingsQuery(current => ({ ...current, data }));
    const { rows, columns } = normalizeSettings(data);
    writeSettings(change, "rows" in change || "columns" in change ? { rows, columns } : undefined).catch(() =>
      DirtyPlugins.ui.notify(`Could not save ${what}. It applies to this session only.`, "error"),
    );
  };
  /** The same order loads a fresh random sample; another order also becomes the saved Scene order. */
  const reshuffle = (order: SceneOrder) => {
    resume.current = null;
    if (order === settings.sceneOrder) {
      void activeQuery.refresh();
      return;
    }
    if (launchContext?.source === "plugin-list" && launchContext.keepOrder)
      setLaunchContext({ ...launchContext, keepOrder: false });
    saveSettings({ sceneOrder: order }, "the scene order");
  };
  const playbackLoop = screensLoop ?? playbackSettings.loop;
  /**
   * Loop scenes, when off or mixed, makes every screen loop and, when on, stops them all; the screens' own loops
   * give way to the setting.
   */
  const togglePlayback = (option: PlaybackOption) => {
    if (option === "loop") {
      saveSettings({ loopScenes: playbackLoop !== true }, "the playback settings");
      resetScreens("loop");
    } else saveSettings({ [option]: !playbackSettings[option] }, "the playback settings");
  };
  /** Another grid becomes the saved grid and deals a new queue for every screen. */
  const changeGrid = ({ columns, rows }: GridSize) => {
    setPendingGrid(null);
    resume.current = null;
    setClosed([]);
    setLayout(null);
    setDealtGrid(null);
    saveSettings({ rows, columns }, "the grid");
  };
  /**
   * + brings back the screen closed last. With none closed it grows the grid by a row or a column and opens one
   * new screen; the queue is not dealt again, so every playing screen goes on. `place` moves the opened screen.
   */
  const addable = closedScreens(closed, settings.totalScreens);
  const grownGrid = addable.length ? null : growGrid(settings);
  /** Grows or shrinks the grid as + does, without dealing the queue again. */
  const resizeGrid = (size: GridSize) => {
    setDealtGrid(deal ?? { rows: settings.rows, columns: settings.columns });
    saveSettings({ ...size }, "the grid");
  };
  const addScreen = (place?: PlaceScreen) => {
    let pane: number, next: number[];
    // Ctrl+Z closes the screen again, and shrinks a grid this grew.
    if (addable.length) screensRef.current?.record();
    if (addable.length) {
      pane = addable[addable.length - 1];
      next = addable.slice(0, -1);
    } else if (grownGrid) {
      const size = grownGrid.rows * grownGrid.columns;
      pane = settings.totalScreens;
      next = Array.from({ length: size - pane - 1 }, (_, index) => size - 1 - index);
      screensRef.current?.record(grownGrid);
      resizeGrid(grownGrid);
    } else return;
    setClosed(next);
    if (place) setLayout(place(pane));
  };
  const fillState = screensFill ?? fitVideos;
  /** Like Loop scenes, Fit videos when off or mixed makes every screen fill and, when on, stops them all. */
  const changeFitVideos = () => {
    saveSettings({ fitVideos: fillState !== true }, "the layout");
    resetScreens("fill");
  };
  /** The current screens as a saved grid: this session, and the stored settings its queue was dealt under. */
  const snapshot = (): SavedGrid | null => {
    const current = snapshotRef.current?.();
    if (!current) return null;
    return {
      // The stored Scene order, not the order a list imposes: opening the grid must not change that setting.
      settings: savedGridSettings(normalizeSettings(rawSettings), fitVideos),
      session: {
        context: launchContext,
        queue: queueKey(queue),
        sort: activeQuery.sort,
        seed,
        now,
        ...current,
        ...(deal ? { deal } : {}),
      },
    };
  };
  /**
   * A saved grid's settings become the current ones, so its session resumes under the queue it was dealt from.
   * An autosave goes on being updated; a named grid starts an autosave of its own.
   */
  const openGrid = async (grid: SavedGrid, summary: SavedGridSummary) => {
    recent.update(snapshot());
    const opened = savedGridSettings(
      normalizeSettings({ ...rawSettings, ...grid.settings }),
      grid.settings.fitVideos === undefined ? fitVideos : normalizeFitVideos(grid.settings),
    );
    await writeSettings(opened, { rows: opened.rows, columns: opened.columns });
    replaced.current = true;
    const session = {
      ...grid.session,
      grid: { rows: opened.rows, columns: opened.columns },
      recent: summary.recent ? summary.id : undefined,
    };
    if (!writeSession(session)) {
      replaced.current = false;
      throw new Error("This browser could not store the grid to open it.");
    }
    contexts.storeLaunchContext(null);
    onRestart();
  };
  /** Where the open screens are and their sizes, without their scenes, as Saved grids keeps a layout. */
  const currentLayout = () => {
    const structure = screensRef.current?.structure();
    return structure ? layoutShape(structure, addable) : null;
  };
  /**
   * The playing screens take a saved layout's places in reading order, so nothing restarts. Screens it has no place
   * for close; extra places open closed screens, then grow the grid as + does, without dealing the queue again.
   */
  const openLayout = (shape: CustomLayout) => {
    const screens = screensRef.current;
    if (!screens) return;
    const places = leaves(shape).length;
    let size: GridSize | null = { rows: settings.rows, columns: settings.columns };
    while (size && size.rows * size.columns < places) size = growGrid(size);
    if (!size) return;
    const grows = size.rows !== settings.rows || size.columns !== settings.columns;
    const next = fillShape(shape, readingOrder(screens.structure(), addable), addable, size.rows * size.columns);
    // One step for Ctrl+Z, which also shrinks a grid the layout grew.
    screens.arrange(next.layout, next.closed, grows ? size : undefined);
  };
  const saveSession = (screens: GridSnapshot & SeenHistory) => {
    if (replaced.current) return;
    const saved = writeSession({
      context: launchContext,
      queue: queueKey(queue),
      sort: activeQuery.sort,
      seed,
      now,
      ...screens,
      ...(deal ? { deal } : {}),
      grid: { rows: settings.rows, columns: settings.columns },
      recent: recent.id(),
    });
    // The launch has become this session, so a reload resumes it instead of dealing a new one.
    if (saved) contexts.storeLaunchContext(null);
    recent.update(snapshot());
  };
  const itemType = markerMode ? "markers" : "scenes";
  const emptyList =
    launchContext?.source === "plugin-list" && !launchContext.ids.length
      ? `No ${itemType}${launchContext.label ? " in " + launchContext.label : ""}`
      : "";
  const docsCapture = DirtyPlugins.captureEnabled(window.location.search);
  const hasPlayableScreens = items.length > 0 || resume.current?.panes.some(pane => pane?.catalog);
  // Edit mode, the Grid submenu and + need screens that play.
  const playing = !loading && !error && hasPlayableScreens;
  // Screenshots for the documentation are taken over plain HTTP; the check stays out of them.
  const connectionsFull = useConnectionsFull(
    playing && !docsCapture ? streams : null,
    settings.totalScreens - addable.length,
  );
  useClickAwayFinish(editing, () => setEditing(false));
  const takeScreenshot = () => {
    const grid = routeRef.current?.querySelector<HTMLElement>(".ms-native-grid");
    if (!grid) return;
    saveScreenshot(grid).then(
      saved => {
        if (!saved) DirtyPlugins.ui.notify("No screen shows a picture yet.", "error");
      },
      (error: unknown) =>
        DirtyPlugins.ui.notify(
          `Could not take the screenshot: ${error instanceof Error ? error.message : String(error)}.`,
          "error",
        ),
    );
  };
  const startPresenting = () => {
    setEditing(false);
    present().catch((error: unknown) =>
      DirtyPlugins.ui.notify(
        `Could not go full screen: ${error instanceof Error ? error.message : String(error)}.`,
        "error",
      ),
    );
  };
  const retryAll = () => {
    void reloadSettings();
    void activeQuery.refresh();
    nativePlayerQuery.refresh();
  };
  const cornerViews: Record<CornerButton, () => R.ReactNode> = {
    oCounter: () => <VisibleOCounterButton sceneIds={visibleNativeSceneIds} />,
    menu: () => (
      <MainMenu
        editing={playing ? editing : null}
        onToggleEditing={() => setEditing(value => !value)}
        grid={
          playing
            ? {
                columns: settings.columns,
                rows: settings.rows,
                custom: !!layout,
                fill: fillState,
                onToggleFit: changeFitVideos,
                onPick: size => {
                  // The same grid returns from custom rows without dealing again.
                  if (size.columns !== settings.columns || size.rows !== settings.rows) setPendingGrid(size);
                  else if (layout) {
                    screensRef.current?.record();
                    setLayout(null);
                  }
                },
              }
            : null
        }
        canAdd={addable.length > 0 || !!grownGrid}
        onAdd={() => addScreen()}
        onScreenshot={playing ? takeScreenshot : null}
        onPresent={playing ? startPresenting : null}
        order={!error && items.length > 0 ? settings.sceneOrder : null}
        onShuffle={reshuffle}
        savedGrids={
          !settingsQuery.loading && !settingsQuery.error
            ? {
                capture: docsCapture,
                keepRecent: recentGrids,
                snapshot,
                onOpen: openGrid,
                layout: currentLayout,
                onOpenLayout: openLayout,
              }
            : null
        }
        playback={
          !settingsQuery.loading && !settingsQuery.error
            ? { ...playbackSettings, loop: playbackLoop, onToggle: togglePlayback }
            : null
        }
      />
    ),
    pause: () => playing && <PauseAllButton route={routeRef} screens={settings.totalScreens - addable.length} />,
    close: () => (
      <PluginIconButton ariaLabel="Close DirtyMultiscreen" fallback="x" icon={icon("close")} onClick={closeRoute} />
    ),
  };
  return (
    <div
      className={`ms-route${docsCapture ? " ms-docs-capture" : ""}${presenting ? " ms-presenting" : ""}${resting ? " ms-cursor-resting" : ""}`}
      ref={routeRef}
      onDragOver={refuseLink}
    >
      {reader}
      {loading && <StateView title={`Loading ${itemType}`} />}
      {!loading && error && (
        <StateView title="Could not load DirtyMultiscreen" detail={error.message} onRetry={retryAll} />
      )}
      {!loading && !error && emptyList && <StateView title={emptyList} />}
      {!loading && !error && !emptyList && !hasPlayableScreens && (
        <StateView
          title={`No playable ${itemType} found`}
          detail={
            markerMode
              ? "Add markers to scenes with streamable video files, then reload this plugin page."
              : "Add scenes with streamable video files, then reload this plugin page."
          }
          onRetry={activeQuery.refresh}
        />
      )}
      {!loading && !error && hasPlayableScreens && nativePlayerQuery.component && (
        <NativeMultiscreenGrid
          rows={settings.rows}
          columns={settings.columns}
          avoidDuplicates={avoidDuplicates}
          closed={closed}
          layout={layout}
          onLayoutChange={setLayout}
          editing={editing}
          onFinishEditing={() => setEditing(false)}
          moveWithoutEditing={moveWithoutEditing}
          snapDividers={snapDividers}
          rightClickOptions={rightClickOptions}
          fitVideos={fitVideos}
          totalScreens={settings.totalScreens}
          playlists={playlists}
          searchSession={searchSession}
          findPage={findPage}
          readDrop={readDrop}
          sessionQueue={sessionQueue}
          findRelated={findRelated}
          screenButtons={screenButtons}
          continuation={continuation}
          playback={playbackSettings}
          nativePlayer={nativePlayerQuery.component}
          holdVideos={sharesConnection(protocol)}
          soundBlocked={sound.blocked}
          onTurnOnSound={sound.turnOn}
          onCloseScreen={index => setClosed(current => [...current, index])}
          onEmptied={closeRoute}
          onClosedChange={setClosed}
          onAddScreen={addable.length || grownGrid ? addScreen : undefined}
          onResize={resizeGrid}
          onSessionChange={saveSession}
          onVisibleSceneIdsChange={setVisibleNativeSceneIds}
          onLoopChange={setScreensLoop}
          onFillChange={setScreensFill}
          resets={resets}
          savedPanes={resume.current?.panes}
          savedOrder={resume.current?.order}
          savedSeen={resume.current?.seen && { seen: resume.current.seen, restarts: resume.current.restarts }}
          snapshotRef={snapshotRef}
          screensRef={screensRef}
          useFindScene={PluginApi.utils!.StashService!.useFindScene}
        />
      )}
      {connectionsFull && !streamsSeen && streams !== null && (
        <div className="ms-streams-warning" role="alert">
          <p>
            This browser has run out of connections to Stash. Over plain HTTP it opens at most {streams + 1}, and each
            playing screen keeps one, so only {streams} screens can play at once and the rest of Stash waits too. Close
            screens, or open Stash through a reverse proxy with HTTP/2.{" "}
            <a href={CONNECTION_HELP} target="_blank" rel="noreferrer">
              Why, and how to fix it
            </a>
          </p>
          <PluginIconButton
            ariaLabel="Dismiss"
            fallback="×"
            icon={icon("close")}
            onClick={() => setStreamsSeen(true)}
          />
        </div>
      )}
      {pendingGrid && (
        <GridChangeDialog
          size={pendingGrid}
          onCancel={() => setPendingGrid(null)}
          onConfirm={() => changeGrid(pendingGrid)}
        />
      )}
      {/* The main buttons in the corner, in the order the settings give them and always visible while editing. */}
      <div className={"ms-floating" + (controlsIdle ? " ms-floating-idle" : "")} ref={floatingRef}>
        {shownButtons(CORNER_BUTTONS, rawSettings).map(button => (
          <React.Fragment key={button}>{cornerViews[button]()}</React.Fragment>
        ))}
      </div>
    </div>
  );
}
