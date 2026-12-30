import { catalogPageCount, findOwnPage } from "../catalog";
import { clearChoices, closedScreens, screenOrder } from "../domain/session";
import { DEFAULT_ASPECT, type FitPlan, fitLayout, fitPlan, placeFitPlan, videoAspect } from "../domain/layout";
import {
  customRectangles,
  dockScreen,
  layoutFromFitted,
  layoutFromLanes,
  leaves,
  normalizeLayout,
  openBeside,
  readingOrder,
  sameArrangement,
  swapCells,
} from "../domain/custom";
import type { CustomLayout, Edge } from "../domain/custom";
import { dropTargetAt, dropTargets, sameGuideBounds } from "../domain/dropGuide";
import type { DropPointer, DropTarget } from "../domain/dropGuide";
import type { Rectangle } from "../domain/layout";
import { createHistory, sameShownView } from "../domain/history";
import { trackSeen } from "../domain/playlists";
import { useSessionSaver } from "../hooks";
import { DirtyPlugins, React } from "../runtime";
import type {
  AbLoop,
  AudioState,
  CatalogQueue,
  DragAction,
  DropZone,
  GridProps,
  GridSize,
  Item,
  PaneView,
  QueueHandle,
  QueuePlace,
  SavedPane,
  ScreenOffer,
  ScreensState,
  SwapControls,
} from "../types";
import { Dividers } from "./Dividers";
import { DockingGuide, labelPlace } from "./DockingGuide";
import type { DockingGuideState } from "./DockingGuide";
import { dropProblem, NOTHING_TO_PLAY, reportMoved } from "./Drops";
import { NativePlayerPane } from "./PlayerPane";
import { trackScreenDrags } from "./ScreenControls";
import { SoundNote, useSoundOffer } from "./SoundNote";

/** Beside a screen or along the grid's edge, where a drop opens a new screen. */
type SideZone = Exclude<DropZone, { side: "center" }>;
/** A link that opens a new screen once it is read. */
interface Opening {
  id: number;
  uriList: string;
  zone: SideZone;
  box: Rectangle | undefined;
}
type ScreenChoices = Pick<PaneView, "loop" | "fill">;
/** Where the screens are: their places, the custom rows and the closed screens. */
interface Arrangement {
  order: number[];
  layout: CustomLayout | null;
  closed: number[];
  /** What the screens held, for those that open or close: a screen dropped here can take a closed one's place. */
  panes?: Array<SavedPane | null>;
}
/** One screen's place in its queue, and the time and A/B loop of what it played there. */
interface QueueStep {
  pane: number;
  place: QueuePlace;
  saved: SavedPane | null;
}
/**
 * What Ctrl+Z gives back: the arrangement, with the grid size before + or a layout grew it, one screen's picture, the
 * queue a drop replaced, or all that a screen held before another took its place.
 */
type UndoStep =
  | { arrangement: Arrangement; grid?: GridSize }
  | { pane: number; view: PaneView }
  | { queue: QueueStep }
  | { held: { pane: number; saved: SavedPane | null } };
/** Wheel notches this close together on one picture are one zoom for Ctrl+Z. */
const ZOOM_RUN_MS = 500;
interface GuideCache {
  pointer: DropPointer;
  base: CustomLayout;
  closed: readonly number[];
  action: DragAction;
  targets: DropTarget[];
  /** Where a link goes between the targets: it plays on the screen under it. */
  rest?: DropTarget;
}

export function NativeMultiscreenGrid({
  avoidDuplicates,
  closed: closedPanes,
  columns,
  continuation,
  editing,
  fitVideos,
  findPage,
  readDrop,
  findRelated,
  screensRef,
  layout,
  moveWithoutEditing,
  rightClickOptions,
  snapDividers,
  nativePlayer,
  onAddScreen,
  onResize,
  onClosedChange,
  onCloseScreen,
  onEmptied,
  onFinishEditing,
  onFillChange,
  onLayoutChange,
  onLoopChange,
  onSessionChange,
  onVisibleSceneIdsChange,
  resets,
  playback,
  playlists,
  savedOrder,
  savedPanes,
  savedSeen,
  searchSession,
  sessionQueue,
  snapshotRef,
  screenButtons,
  holdVideos,
  soundBlocked,
  onTurnOnSound,
  rows,
  totalScreens,
  useFindScene,
}: GridProps) {
  const gridRef = React.useRef<HTMLDivElement | null>(null);
  const videosToResumeRef = React.useRef(new Set<HTMLVideoElement>());
  const [visibleByPane, setVisibleByPane] = React.useState<Array<string | null>>([]);
  // A screen has no entry until its first video.
  const [aspects, setAspects] = React.useState<number[]>([]);
  const [rotations, setRotations] = React.useState<number[]>([]);
  // Each screen's own loop and fill, which override Loop scenes and Fit videos; undefined follows the setting.
  const [choices, setChoices] = React.useState<Array<ScreenChoices | undefined>>(
    () => savedPanes?.map(pane => pane?.view && { loop: pane.view.loop, fill: pane.view.fill }) ?? [],
  );
  const updateAspect = React.useCallback((index: number, aspect: number) => {
    setAspects(current => {
      if (current[index] === aspect) return current;
      const next = current.slice();
      next[index] = aspect;
      return next;
    });
  }, []);
  React.useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    // Metadata can arrive after the scene query, and a source change can update it again.
    const readSize = (event: Event) => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement) || !video.videoWidth || !video.videoHeight) return;
      const cell = video.closest<HTMLElement>("[data-ms-screen]");
      // The screen keeps its shape until the video loading behind the one on show takes its place.
      if (cell && !video.closest(".ms-next-video"))
        updateAspect(Number(cell.dataset.msScreen), videoAspect(video.videoWidth, video.videoHeight));
    };
    grid.addEventListener("loadedmetadata", readSize, true);
    grid.addEventListener("resize", readSize, true);
    return () => {
      grid.removeEventListener("loadedmetadata", readSize, true);
      grid.removeEventListener("resize", readSize, true);
    };
  }, [updateAspect]);
  // Browser zoom and display scaling change the device pixel ratio, and with it the window's size in CSS pixels.
  const windowSize = () => ({
    width: window.innerWidth,
    height: window.innerHeight,
    ratio: window.devicePixelRatio || 1,
  });
  const [size, setSize] = React.useState(windowSize);
  React.useEffect(() => {
    const resize = () => setSize(windowSize());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  // Read when a pane advances, so it never waits for a render to see the others.
  const playingByPane = React.useRef<Array<string | null>>([]);
  // Kept while Skip seen videos is off too, so turning it on covers the whole session.
  const [seen] = React.useState(() => trackSeen(savedSeen));
  // A resumed screen first reports the video it played before the reload, which the seen history already holds.
  const resumed = React.useRef(
    savedSeen ? (savedPanes ?? []).map((pane, index) => (closedPanes.includes(index) ? null : pane?.itemId)) : [],
  );
  // A pane still restoring keeps its saved entry until it reports its scene.
  const panes = React.useRef<Array<SavedPane | null>>(savedPanes?.slice() ?? []);
  // The item each pane plays, which a saved grid stores so it can return to it under any later queue.
  const playing = React.useRef<Array<Item | null>>([]);
  // Each screen's place in the layout. Moving one changes only its CSS, so its video is never touched.
  const [order, setOrder] = React.useState(() => screenOrder(savedOrder, totalScreens));
  const places = React.useRef(order);
  places.current = order.length === totalScreens ? order : screenOrder(order, totalScreens);
  const closedKey = closedScreens(closedPanes, totalScreens).join();
  const closed = React.useMemo(() => (closedKey ? closedKey.split(",").map(Number) : []), [closedKey]);
  const closedRef = React.useRef(closed);
  closedRef.current = closed;
  // The open panes in place order. A closed pane leaves no gap: the others close up behind it.
  const open = places.current
    .map((place, index) => ({ place, index }))
    .filter(({ index }) => !closed.includes(index))
    .sort((first, second) => first.place - second.place)
    .map(({ index }) => index);
  // The screen whose sound was turned on last. Keep one audio on mutes every other one.
  const [turnedOn, setTurnedOn] = React.useState<number | null>(null);
  const { oneAudio, startMuted } = playback;
  const heard =
    turnedOn !== null && open.includes(turnedOn)
      ? turnedOn
      : (open.find(index => !(panes.current[index]?.audio?.muted ?? startMuted)) ?? null);
  const keepsMuted = (index: number) => oneAudio && index !== heard;
  const keepsMutedRef = React.useRef(keepsMuted);
  keepsMutedRef.current = keepsMuted;
  React.useEffect(() => {
    if (oneAudio && heard !== null) setTurnedOn(heard);
  }, [oneAudio, heard]);
  const startedMuted = React.useRef(startMuted);
  React.useEffect(() => {
    if (startedMuted.current === startMuted) return;
    startedMuted.current = startMuted;
    // Turning off Start muted turns on the sound at once: here of the first screen, unless one is heard already.
    if (oneAudio && !startMuted && heard === null) setTurnedOn(open[0] ?? null);
  }, [startMuted]);
  // Every pane in place order, closed ones too.
  const placeOrder = places.current
    .map((place, index) => ({ place, index }))
    .sort((first, second) => first.place - second.place)
    .map(({ index }) => index);
  const aspectOf = React.useCallback(
    (index: number) => {
      const aspect = aspects[index] ?? DEFAULT_ASPECT;
      return rotations[index] % 2 ? 1 / aspect : aspect;
    },
    [aspects, rotations],
  );
  // The layout a drag starts from: the saved tree, else the fitted lanes, else the grid's rows.
  const custom = React.useMemo(() => (layout ? normalizeLayout(layout, totalScreens) : null), [layout, totalScreens]);
  // Another scene's shape keeps every screen in its place unless that fits clearly worse. Other screens, places or
  // window sizes, and a screen's first video, arrange them afresh.
  const keptPlan = React.useRef<{ key: string; plan: FitPlan } | null>(null);
  const fittedPlan = React.useMemo(() => {
    if (!fitVideos || custom || !open.length) return (keptPlan.current = null);
    const key = JSON.stringify([open, open.map(index => aspects[index] !== undefined), size.width, size.height]);
    const kept = keptPlan.current?.key === key ? keptPlan.current.plan : null;
    const plan = fitPlan(open.map(aspectOf), size.width, size.height, kept);
    keptPlan.current = { key, plan };
    return plan;
  }, [fitVideos, custom, aspects, aspectOf, size, order, closed, totalScreens]);
  const fitted = React.useMemo(
    () => fittedPlan && placeFitPlan(fittedPlan, size.width, size.height, size.ratio),
    [fittedPlan, size],
  );
  const structure = React.useMemo(() => {
    if (custom) return custom;
    if (fittedPlan && fitted) return layoutFromFitted(open, placeOrder, fittedPlan.ends, fittedPlan.transposed, fitted);
    const lanes = Array.from({ length: Math.ceil(open.length / columns) }, (_, at) =>
      open.slice(at * columns, (at + 1) * columns),
    );
    return layoutFromLanes(lanes, placeOrder);
  }, [custom, fittedPlan, fitted, order, closed, totalScreens, columns]);
  const [draft, setDraft] = React.useState<CustomLayout | null>(null);
  // Screens move and resize in edit mode, or anytime when the setting allows it.
  const arranging = editing || moveWithoutEditing;
  const resizing = arranging && draft !== null;
  const shownLayout = resizing ? draft : custom;
  const rectangles = React.useMemo(() => {
    if (shownLayout) return customRectangles(shownLayout, closed, size.width, size.height, size.ratio);
    if (!fitted) return [];
    const placed: typeof fitted = [];
    open.forEach((index, rank) => {
      placed[index] = fitted[rank];
    });
    return placed;
  }, [shownLayout, fitted, order, closed, totalScreens, size]);
  const shown = Array<number>(totalScreens).fill(-1);
  (shownLayout ? readingOrder(shownLayout, closed) : open).forEach((index, rank) => {
    shown[index] = rank;
  });
  const layoutRef = React.useRef(custom);
  layoutRef.current = custom;
  // Ctrl+Z takes back changes to the screens one at a time.
  const [history] = React.useState(() => createHistory<UndoStep>());
  const arrangement = (): Arrangement => ({
    order: places.current,
    layout: layoutRef.current,
    closed: closedRef.current,
    panes: panes.current.slice(),
  });
  const sizeRef = React.useRef<GridSize>({ rows, columns });
  sizeRef.current = { rows, columns };
  // The size + or a layout grows the grid to, or Ctrl+Z and Ctrl+Y move it to, which keeps the steps.
  const keptSize = React.useRef<GridSize | null>(null);
  // It reads only refs, so the callbacks that keep it stay current. With `grownTo`, Ctrl+Z also shrinks the grid back.
  const recordArrangement = React.useCallback(
    (grownTo?: GridSize) => {
      if (grownTo) keptSize.current = grownTo;
      history.record({ arrangement: arrangement(), ...(grownTo ? { grid: sizeRef.current } : {}) });
    },
    [history],
  );
  // Another grid size, chosen in the menu, starts over.
  React.useEffect(() => {
    const kept = keptSize.current;
    keptSize.current = null;
    if (kept?.rows !== rows || kept.columns !== columns) history.clear();
  }, [history, rows, columns, totalScreens]);
  // Leaving the custom rows keeps the screens in the order they had there, unless Ctrl+Z gives back an order.
  const previousLayout = React.useRef(custom);
  const keepOrder = React.useRef(false);
  React.useEffect(() => {
    const previous = previousLayout.current;
    previousLayout.current = custom;
    if (!previous || custom) return;
    if (keepOrder.current) {
      keepOrder.current = false;
      return;
    }
    const next = Array<number>(totalScreens);
    leaves(previous).forEach((index, rank) => {
      next[index] = rank;
    });
    places.current = screenOrder(next, totalScreens);
    setOrder(places.current);
    scheduleSave();
  }, [custom]);
  const scheduleSave = useSessionSaver(() =>
    onSessionChange({
      panes: panes.current.slice(0, totalScreens),
      order: places.current,
      ...(closedRef.current.length ? { closed: closedRef.current } : {}),
      ...(layoutRef.current ? { layout: layoutRef.current } : {}),
      ...seen.save(),
    }),
  );
  const savedLayout = React.useRef(layout);
  React.useEffect(() => {
    if (savedLayout.current === layout) return;
    savedLayout.current = layout;
    scheduleSave();
  }, [layout, scheduleSave]);
  const savedClosed = React.useRef(closedKey);
  React.useEffect(() => {
    if (savedClosed.current === closedKey) return;
    savedClosed.current = closedKey;
    scheduleSave();
  }, [closedKey, scheduleSave]);
  const [swapping, setSwapping] = React.useState<{ source: number | null; guide?: DockingGuideState } | null>(null);
  const swappingRef = React.useRef(swapping);
  swappingRef.current = swapping;
  const drag = React.useRef<{ from: number | null; guide?: GuideCache } | null>(null);
  // The screen the browser is dragging out of this grid, which can also end here.
  const dragged = React.useRef<number | null>(null);
  const take = React.useRef<(dropped: ScreenOffer | string, action: DragAction, zone: DropZone) => void>(
    () => undefined,
  );
  const canAdd = React.useRef(false);
  canAdd.current = !!onAddScreen;
  const afterDrag = React.useRef(false);
  const structureRef = React.useRef(structure);
  structureRef.current = structure;
  const swap = React.useMemo<SwapControls>(() => {
    const exchange = (first: number, second: number) => {
      recordArrangement();
      const next = places.current.slice();
      [next[first], next[second]] = [next[second], next[first]];
      places.current = next;
      setOrder(next);
      // Screens in custom rows trade their cells.
      if (layoutRef.current) onLayoutChange(swapCells(layoutRef.current, first, second));
      scheduleSave();
    };
    return {
      toggle(index) {
        // The click that ends a drag chooses nothing.
        if (afterDrag.current) return;
        const picked = swappingRef.current?.source ?? null;
        if (picked !== null && picked !== index) exchange(picked, index);
        setSwapping(picked === null ? { source: index } : null);
      },
      dragStart(index) {
        drag.current = { from: index };
      },
      dragOver(pointer, action = "move") {
        const current = drag.current;
        if (!current) return;
        const { from } = current;
        const base = structureRef.current;
        const closed = closedRef.current;
        let guide = current.guide;
        if (
          !guide ||
          guide.base !== base ||
          guide.closed !== closed ||
          guide.action !== action ||
          !sameGuideBounds(guide.pointer, pointer)
        ) {
          const targets = dropTargets(pointer, zone => {
            if (zone.side === "center") return zone.target !== from;
            // A full grid can only exchange its screens.
            if (action !== "move" || from === null) return canAdd.current;
            const next = dockScreen(base, from, zone.target, zone.side, closed);
            // A dock that only trades places with its screen is already the Swap target.
            return (
              next !== base &&
              (zone.target === "grid" || !sameArrangement(next, swapCells(base, from, zone.target), closed))
            );
          });
          const { pane } = pointer;
          const rest: DropTarget | undefined =
            action === "play" && pane ? { zone: { target: pane.index, side: "center" }, box: pane.box } : undefined;
          current.guide = guide = { pointer, base, closed, action, targets, rest };
        }
        const { targets } = guide;
        const over = guide.pointer.pane?.box;
        const active = dropTargetAt(targets, pointer) ?? guide.rest;
        setSwapping(previous =>
          previous?.source === from && previous.guide?.targets === targets && previous.guide.active === active
            ? previous
            : { source: from, guide: { targets, active, action, over } },
        );
      },
      dragEnd(pointer, dropped) {
        const current = drag.current;
        drag.current = null;
        if (!current || !pointer) return;
        const guide = current.guide;
        // A release can arrive after the pointer has left the last rendered guide.
        const shownTargets = swappingRef.current?.guide?.targets;
        const zone = shownTargets && (dropTargetAt(shownTargets, pointer) ?? guide?.rest)?.zone;
        if (
          zone &&
          guide?.base === structureRef.current &&
          guide.closed === closedRef.current &&
          (zone.target === "grid" || zone.target === pointer.pane?.index)
        ) {
          if (current.from === null || guide.action !== "move") {
            if (typeof dropped === "string" || dropped) take.current(dropped, guide.action, zone);
          } else if (zone.side === "center") exchange(current.from, zone.target);
          else {
            const next = dockScreen(guide.base, current.from, zone.target, zone.side, guide.closed);
            if (next !== guide.base) {
              recordArrangement();
              onLayoutChange(next);
            }
          }
        }
        setSwapping(null);
        afterDrag.current = true;
        window.setTimeout(() => {
          afterDrag.current = false;
        }, 0);
      },
      cancel() {
        drag.current = null;
        setSwapping(null);
      },
    };
  }, [scheduleSave, onLayoutChange, recordArrangement]);
  // A screen picked up by a click in edit mode is put down when edit mode opens or closes.
  React.useEffect(() => swap.cancel(), [editing, arranging, swap]);
  React.useEffect(() => setDraft(null), [editing, fitVideos, structure, closed]);
  const mayMove = React.useRef(arranging);
  mayMove.current = arranging;
  React.useEffect(() => trackScreenDrags(gridRef.current!, swap, dragged, () => mayMove.current), [swap]);
  // The screen + would open: the one closed last, or a new one.
  const opened = closed.length ? closed[closed.length - 1] : totalScreens;
  const dropPreviews = React.useMemo(() => {
    const zone = swapping?.guide?.active?.zone;
    if (!zone || !swapping?.guide) return [];
    const { source } = swapping;
    if (source === null || swapping.guide.action !== "move") {
      const boxesOf = (layout: CustomLayout, shut: number[]) =>
        customRectangles(layout, shut, size.width, size.height, size.ratio);
      let box: Rectangle | undefined;
      if (zone.side === "center") box = boxesOf(structure, closed)[zone.target];
      else {
        const layout = openBeside(structure, opened, zone.target, zone.side, closed);
        box = boxesOf(layout, closed.slice(0, -1))[opened];
      }
      return box ? [box] : [];
    }
    const moved = zone.side === "center" ? [source, zone.target] : [source];
    if (zone.side === "center" && fitVideos && !custom) {
      const swapped = open.map(pane => (pane === source ? zone.target : pane === zone.target ? source : pane));
      const fitted = fitLayout(swapped.map(aspectOf), size.width, size.height, size.ratio);
      return moved.map(pane => fitted[swapped.indexOf(pane)]);
    }
    const next =
      zone.side === "center"
        ? swapCells(structure, source, zone.target)
        : dockScreen(structure, source, zone.target, zone.side, closed);
    if (next === structure) return [];
    const boxes = customRectangles(next, closed, size.width, size.height, size.ratio);
    return moved.map(pane => boxes[pane]).filter((box): box is Rectangle => !!box);
  }, [swapping, fitVideos, custom, structure, aspectOf, size, closed, order]);
  React.useEffect(() => {
    snapshotRef.current = () => ({
      panes: panes.current.slice(0, totalScreens).map((pane, index) => {
        const item = playing.current[index];
        return pane && item?.id === pane.itemId ? { ...pane, item: { ...item, outsidePage: true } } : pane;
      }),
      order: places.current,
      ...(closedRef.current.length ? { closed: closedRef.current } : {}),
      ...(layoutRef.current ? { layout: layoutRef.current } : {}),
    });
    return () => {
      snapshotRef.current = null;
    };
  }, [snapshotRef, totalScreens]);
  const onSceneChange = React.useCallback(
    (
      index: number,
      item: Item | null,
      played: Item | null,
      page: number,
      rotation: number,
      catalog?: SavedPane["catalog"],
    ) => {
      setRotations(current => {
        if (current[index] === rotation) return current;
        const next = current.slice();
        next[index] = rotation;
        return next;
      });
      const resumedId = resumed.current[index];
      resumed.current[index] = null;
      if (item && item.id !== playingByPane.current[index] && item.id !== resumedId) seen.add(item.id, index);
      playingByPane.current[index] = item?.id ?? null;
      playing.current[index] = item;
      const file = item?.scene.files?.[0];
      // A cached/native source may already have metadata before this scene's effect runs.
      const video = gridRef.current?.querySelector<HTMLVideoElement>(`[data-ms-screen="${index}"] video`);
      if (item) {
        updateAspect(
          index,
          video?.videoWidth && video.videoHeight
            ? videoAspect(video.videoWidth, video.videoHeight)
            : videoAspect(file?.width, file?.height),
        );
        const previous = panes.current[index];
        panes.current[index] = {
          ...previous,
          page,
          itemId: item.id,
          item: item.outsidePage || catalog ? item : undefined,
          catalog,
          audio: previous?.audio ?? (keepsMutedRef.current(index) ? { muted: true, volume: 1 } : undefined),
          time: previous?.itemId === item.id ? previous.time : undefined,
          abLoop: previous?.itemId === item.id ? previous.abLoop : undefined,
        };
        scheduleSave();
      }
      const id = played?.scene.id ?? null;
      setVisibleByPane(current => {
        if (current[index] === id) return current;
        const next = current.slice();
        next[index] = id;
        return next;
      });
    },
    [scheduleSave, seen, updateAspect],
  );
  const updatePane = React.useCallback(
    (index: number, change: Partial<SavedPane>) => {
      const pane = panes.current[index];
      if (!pane) return;
      panes.current[index] = { ...pane, ...change };
      scheduleSave();
    },
    [scheduleSave],
  );
  const onPositionChange = React.useCallback(
    (index: number, time: number) => updatePane(index, { time }),
    [updatePane],
  );
  const onAbLoopChange = React.useCallback(
    (index: number, abLoop: AbLoop | undefined) => updatePane(index, { abLoop }),
    [updatePane],
  );
  const onAudioChange = React.useCallback(
    (index: number, audio: AudioState) => {
      updatePane(index, { audio });
      setTurnedOn(current => (audio.muted ? (current === index ? null : current) : index));
    },
    [updatePane],
  );
  const applyView = React.useCallback(
    (index: number, view: PaneView) => {
      setChoices(current => {
        if (current[index]?.loop === view.loop && current[index]?.fill === view.fill) return current;
        const next = current.slice();
        next[index] = { loop: view.loop, fill: view.fill };
        return next;
      });
      updatePane(index, { view });
    },
    [updatePane],
  );
  // Every change is a step of its own, except the notches of one turn of the wheel, which make one zoom.
  const lastCrop = React.useRef({ pane: -1, at: -Infinity, run: 0 });
  const onViewChange = React.useCallback(
    (index: number, view: PaneView) => {
      const before = panes.current[index]?.view ?? {};
      const cropOnly =
        !!view.crop &&
        view.fill === before.fill &&
        view.loop === before.loop &&
        view.flip === before.flip &&
        view.rotation === before.rotation;
      const now = performance.now();
      const last = lastCrop.current;
      const run = cropOnly && last.pane === index && now - last.at < ZOOM_RUN_MS ? last.run : last.run + 1;
      lastCrop.current = { pane: cropOnly ? index : -1, at: now, run };
      history.record({ pane: index, view: before }, cropOnly ? `crop ${index} ${run}` : undefined);
      applyView(index, view);
    },
    [applyView, history],
  );
  const queues = React.useRef(new Map<number, QueueHandle>());
  const registerQueue = React.useCallback((index: number, handle: QueueHandle) => {
    queues.current.set(index, handle);
    return () => {
      if (queues.current.get(index) === handle) queues.current.delete(index);
    };
  }, []);
  const onQueueChange = React.useCallback(
    (index: number, place: QueuePlace) =>
      history.record({ queue: { pane: index, place, saved: panes.current[index] ?? null } }),
    [history],
  );
  // The picture Ctrl+Z gives back to each screen; a screen opened later starts from its saved view instead.
  const [restoredViews, setRestoredViews] = React.useState<Array<PaneView | undefined>>([]);
  // The menu's Loop scenes and Fit videos put every screen, closed ones too, back on the setting; each open pane
  // clears its own.
  const seenResets = React.useRef(resets);
  React.useEffect(() => {
    const seen = seenResets.current;
    if (seen === resets) return;
    seenResets.current = resets;
    panes.current.forEach((pane, index) => {
      if (pane?.view) panes.current[index] = { ...pane, view: clearChoices(pane.view, seen, resets) };
    });
    setChoices(current => current.map(choice => choice && clearChoices(choice, seen, resets)));
    scheduleSave();
  }, [resets, scheduleSave]);
  const stateOf = (values: boolean[]): ScreensState =>
    values.every(Boolean) ? true : values.some(Boolean) ? "mixed" : false;
  const loopState = stateOf(open.map(index => choices[index]?.loop ?? playback.loop));
  const fillState = stateOf(open.map(index => choices[index]?.fill ?? fitVideos));
  React.useEffect(() => onLoopChange(loopState), [onLoopChange, loopState]);
  React.useEffect(() => () => onLoopChange(null), [onLoopChange]);
  React.useEffect(() => onFillChange(fillState), [onFillChange, fillState]);
  React.useEffect(() => () => onFillChange(null), [onFillChange]);
  /** Closed panes stop playing and count as no scene, but keep their saved state and item for reopening. */
  const stopScreens = (indexes: number[]) => {
    indexes.forEach(index => {
      playingByPane.current[index] = null;
    });
    setVisibleByPane(current =>
      indexes.some(index => current[index])
        ? current.map((id, index) => (indexes.includes(index) ? null : id))
        : current,
    );
  };
  const closeScreen = (index: number) => {
    if (closedRef.current.includes(index) || closedRef.current.length + 1 >= totalScreens) return;
    recordArrangement();
    swap.cancel();
    setDraft(null);
    stopScreens([index]);
    onCloseScreen(index);
  };
  /**
   * The right-click menu's Add screen puts the screen + opens on the clicked side of the clicked one, which gives it
   * half its room. The rows become custom, so the new screen stays there whatever its video's shape.
   */
  const addBeside = (target: number, side: Edge) => onAddScreen?.(pane => openBeside(structure, pane, target, side));
  /** A screen as it plays now, with its queue even when that is the session's own. */
  const carryScreen = (index: number): SavedPane | null => {
    const pane = panes.current[index],
      item = playing.current[index],
      catalog = pane?.catalog ?? sessionQueue(index);
    if (!pane || !catalog || item?.id !== pane.itemId) return null;
    return { ...pane, item: { ...item, outsidePage: true }, catalog };
  };
  // Counts how often each open screen was given something else to hold, which starts it over.
  const [refills, setRefills] = React.useState<number[]>([]);
  /** Puts what a screen holds in place before it opens. */
  const fillPane = (index: number, pane: SavedPane | null) => {
    panes.current[index] = pane;
    setChoices(current => {
      const next = current.slice();
      next[index] = pane?.view && { loop: pane.view.loop, fill: pane.view.fill };
      return next;
    });
  };
  /** Starts an open screen over with what it is given. */
  const refillPane = (index: number, pane: SavedPane | null) => {
    fillPane(index, pane);
    setRefills(current => {
      const next = current.slice();
      next[index] = (next[index] ?? 0) + 1;
      return next;
    });
    scheduleSave();
  };
  const replaceScreen = (index: number, pane: SavedPane) => {
    history.record({ held: { pane: index, saved: panes.current[index] ?? null } });
    refillPane(index, pane);
  };
  // Links dropped on an arrow, each with the place it keeps. They open one at a time, so each finds the last one's screen.
  const [opening, setOpening] = React.useState<Opening[]>([]);
  const lastOpening = React.useRef(0);
  // The screens can change while a link is read, so these are always the last render's.
  const adding = React.useRef({} as { queue(): CatalogQueue | null; open(pane: SavedPane, zone: SideZone): boolean });
  adding.current = {
    /** The session's queue as the next new screen would play it. */
    queue: () => sessionQueue(opened),
    /** Opens a screen that holds `pane` where the guide showed; false when the grid is full. */
    open(pane, { target, side }) {
      if (!onAddScreen) return false;
      onAddScreen(index => {
        fillPane(index, pane);
        // The screen it was dropped beside can be gone by now.
        return openBeside(structure, index, target === "grid" || shown[target] >= 0 ? target : "grid", side, closed);
      });
      return true;
    },
  };
  /** What a new screen that plays a dropped link starts from; null when the link holds nothing to play. */
  const readLink = async (uriList: string, signal: AbortSignal): Promise<SavedPane | null> => {
    const taken = takenElsewhere(opened);
    // A screen that is still loading does not play its video yet.
    if (avoidDuplicates || skipSeen) open.forEach(index => taken.add(panes.current[index]?.itemId ?? ""));
    const drop = await readDrop(uriList, taken, signal);
    if (!drop) return null;
    const { item, choice, time } = drop;
    const held = { itemId: item.id, item: { ...item, outsidePage: true }, time };
    if (choice) {
      const { condition, page, result } = choice;
      return { ...held, page, catalog: { condition, pageCount: catalogPageCount(result.count) } };
    }
    // A scene without a list plays from its place in the queue the screen would have had, or before it.
    const catalog = adding.current.queue();
    if (!catalog) return null;
    const page = await findOwnPage(catalog, item.id, signal).catch(() => undefined);
    return { ...held, page: page ?? 1, catalog };
  };
  const [nextOpening] = opening;
  // The screen opens once its link is read, so it never starts on something else.
  React.useEffect(() => {
    if (!nextOpening) return undefined;
    const { id, uriList, zone } = nextOpening;
    const reading = new AbortController();
    const finish = (problem: string) => {
      setOpening(current => current.filter(place => place.id !== id));
      if (problem) DirtyPlugins.ui.notify(problem, "error");
    };
    readLink(uriList, reading.signal).then(
      pane => {
        if (reading.signal.aborted) return;
        if (!pane) finish(NOTHING_TO_PLAY);
        else finish(adding.current.open(pane, zone) ? "" : "The grid has no room for another screen.");
      },
      error => {
        if (!reading.signal.aborted) finish(dropProblem(error));
      },
    );
    return () => reading.abort();
  }, [nextOpening?.id]);
  /** Puts a screen that was dropped here where the guide showed, and answers the Multiscreen it left. */
  take.current = (dropped, action, zone) => {
    if (typeof dropped === "string") {
      if (zone.side === "center") queues.current.get(zone.target)?.play(dropped);
      else {
        const place = { id: ++lastOpening.current, uriList: dropped, zone, box: dropPreviews[0] };
        setOpening(current => [...current, place]);
      }
      return;
    }
    const { id, pane } = dropped;
    const copy = action === "copy";
    // Two screens playing the same thing are not both heard.
    const taken = copy ? { ...pane, audio: { muted: true, volume: pane.audio?.volume ?? 1 } } : pane;
    let swapped: SavedPane | null = null;
    if (zone.side === "center") {
      if (!copy) {
        swapped = carryScreen(zone.target);
        if (!swapped) return DirtyPlugins.ui.notify("That screen has no video to swap yet.", "error");
      }
      replaceScreen(zone.target, taken);
    } else if (!adding.current.open(taken, zone)) return;
    if (!copy) reportMoved(id, swapped);
  };
  const screenTaken = (index: number, swapped: SavedPane | null) => {
    if (swapped) replaceScreen(index, swapped);
    else if (open.length > 1) closeScreen(index);
    else onEmptied();
  };
  /** Each drag of a divider or corner is a step of its own for Ctrl+Z. */
  const commitResize = (next: CustomLayout) => {
    recordArrangement();
    onLayoutChange(next);
  };
  const restore = (step: UndoStep) => {
    if ("pane" in step) {
      const view = { ...step.view };
      setRestoredViews(current => {
        const next = current.slice();
        next[step.pane] = view;
        return next;
      });
      applyView(step.pane, view);
      return;
    }
    if ("queue" in step) {
      const { pane, place, saved } = step.queue;
      // Known at once, so another step before the video reports its time does not lose it.
      if (saved) {
        const { audio, view } = panes.current[pane] ?? saved;
        updatePane(pane, { ...saved, audio, view });
      }
      queues.current.get(pane)?.restore(place, saved);
      return;
    }
    if ("held" in step) return refillPane(step.held.pane, step.held.saved);
    const { order: placed, layout: shape, closed: shut, panes: held } = step.arrangement;
    const count = step.grid ? step.grid.rows * step.grid.columns : totalScreens;
    // A screen that had never opened held nothing, so its next one starts on the session's own queue again.
    for (let index = 0; held && index < Math.max(totalScreens, count); index++) {
      const isOpen = index < totalScreens && !closedRef.current.includes(index);
      if (isOpen !== (index < count && !shut.includes(index))) fillPane(index, held[index] ?? null);
    }
    if (step.grid && (step.grid.rows !== rows || step.grid.columns !== columns)) {
      keptSize.current = step.grid;
      const total = step.grid.rows * step.grid.columns;
      stopScreens(Array.from({ length: Math.max(0, totalScreens - total) }, (_, index) => total + index));
      onResize(step.grid);
    }
    swap.cancel();
    setDraft(null);
    keepOrder.current = !!layoutRef.current && !shape;
    stopScreens(shut.filter(index => !closedRef.current.includes(index)));
    places.current = placed;
    setOrder(placed);
    onLayoutChange(shape);
    onClosedChange(shut);
    // Another step may come before the next render.
    closedRef.current = shut;
    scheduleSave();
  };
  const readQueue = (kept: QueueStep): QueueStep => {
    const place = queues.current.get(kept.pane)?.read();
    return place ? { pane: kept.pane, place, saved: panes.current[kept.pane] ?? null } : kept;
  };
  // Each step is taken whole; a picture step that looks the same, because its screen plays another video now, is passed.
  const travel = (back: boolean) => {
    // A link that is still being read has changed nothing yet, so it is only given up.
    if (back && opening.length) return setOpening(opening.slice(0, -1));
    const current = (step: UndoStep): UndoStep =>
      "pane" in step
        ? { pane: step.pane, view: panes.current[step.pane]?.view ?? {} }
        : "queue" in step
          ? { queue: readQueue(step.queue) }
          : "held" in step
            ? { held: { pane: step.held.pane, saved: panes.current[step.held.pane] ?? null } }
            : { arrangement: arrangement(), ...(step.grid ? { grid: { rows, columns } } : {}) };
    for (;;) {
      const step = back ? history.undo(current) : history.redo(current);
      if (!step) return;
      const shows =
        !("pane" in step) ||
        !sameShownView(
          step.view,
          panes.current[step.pane]?.view ?? {},
          // A screen that is still loading knows only what it is about to play.
          playing.current[step.pane]?.id ?? panes.current[step.pane]?.itemId,
        );
      restore(step);
      if (shows) return;
    }
  };
  const travelRef = React.useRef(travel);
  travelRef.current = travel;
  const restoreRef = React.useRef(restore);
  restoreRef.current = restore;
  React.useEffect(() => {
    screensRef.current = {
      record: recordArrangement,
      structure: () => structureRef.current,
      arrange(layout, closed, grownTo) {
        recordArrangement(grownTo);
        restoreRef.current({
          arrangement: { order: places.current, layout, closed },
          ...(grownTo ? { grid: grownTo } : {}),
        });
      },
    };
    return () => {
      screensRef.current = null;
    };
  }, [screensRef, recordArrangement]);
  React.useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
      const letter = event.key.toLowerCase();
      if (letter !== "z" && letter !== "y") return;
      // Text fields keep their own undo.
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || target?.closest?.("input, textarea, select")) return;
      event.preventDefault();
      travelRef.current(letter === "z" && !event.shiftKey);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  // Skip seen videos covers what is playing too: starting a list over never repeats a video on show.
  const { skipSeen } = playback;
  const takenElsewhere = React.useCallback(
    (screen: number) => {
      const taken = new Set(skipSeen ? seen.elsewhere(screen) : []);
      if (avoidDuplicates || skipSeen)
        playingByPane.current.slice(0, totalScreens).forEach((id, index) => {
          if (id && index !== screen) taken.add(id);
        });
      return taken;
    },
    [avoidDuplicates, seen, skipSeen, totalScreens],
  );
  const visibleSceneIds = React.useMemo(
    () => Array.from(new Set(visibleByPane.slice(0, totalScreens).filter((id): id is string => !!id))),
    [visibleByPane, totalScreens],
  );
  React.useEffect(() => {
    onVisibleSceneIdsChange(visibleSceneIds);
  }, [onVisibleSceneIdsChange, visibleSceneIds]);
  React.useEffect(() => () => onVisibleSceneIdsChange([]), [onVisibleSceneIdsChange]);
  React.useEffect(() => {
    const grid = gridRef.current;
    if (!grid || !playback.pauseWhenHidden) {
      videosToResumeRef.current.clear();
      return;
    }
    const pauseVideo = (video: HTMLVideoElement) => {
      if (video.paused || video.ended) return;
      videosToResumeRef.current.add(video);
      video.pause();
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        videosToResumeRef.current.clear();
        grid.querySelectorAll("video").forEach(pauseVideo);
        return;
      }
      const videosToResume = Array.from(videosToResumeRef.current);
      videosToResumeRef.current.clear();
      videosToResume.forEach((video: HTMLVideoElement) => {
        if (!video.isConnected || !grid.contains(video) || video.ended) return;
        void video.play().catch(() => undefined);
      });
    };
    const handlePlay = (event: Event) => {
      if (!document.hidden || !(event.target instanceof HTMLVideoElement)) return;
      pauseVideo(event.target);
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    grid.addEventListener("play", handlePlay, true);
    handleVisibilityChange();
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      grid.removeEventListener("play", handlePlay, true);
      videosToResumeRef.current.clear();
    };
  }, [playback.pauseWhenHidden]);
  // The open screens that would play with sound. One still loading counts as the session saved it.
  const silenced = soundBlocked
    ? open.filter(index => {
        const pane = panes.current[index];
        return pane && !keepsMuted(index) && !(pane.audio?.muted ?? startMuted);
      })
    : [];
  const soundNote = useSoundOffer(silenced.length > 0) ? <SoundNote onTurnOn={onTurnOnSound} /> : null;
  // A partial last row shares the full width, just like its lane in the tree.
  const last = open.length % columns;
  const tracks = last || 1;
  const full = open.length - last;
  const gridStyle = {
    gridTemplateColumns: `repeat(${columns * tracks}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${closed.length ? Math.max(1, Math.ceil(open.length / columns)) : rows}, minmax(0, 1fr))`,
  };
  return (
    <div
      className={`ms-grid ms-native-grid${fitVideos ? " ms-fit" : ""}${shownLayout ? " ms-custom" : ""}${resizing ? " ms-resizing" : ""}${swapping?.guide ? " ms-moving" : ""}`}
      ref={gridRef}
      style={gridStyle}
    >
      {Array.from({ length: totalScreens }, (_, screenIndex) =>
        shown[screenIndex] < 0 ? null : (
          <NativePlayerPane
            key={`ms-native-${screenIndex}-${refills[screenIndex] ?? 0}`}
            screenIndex={screenIndex}
            position={shown[screenIndex]}
            rectangle={rectangles[screenIndex]}
            columnSpan={last ? (shown[screenIndex] < full ? tracks : columns) : undefined}
            fitVideos={fitVideos}
            onClose={open.length > 1 ? () => closeScreen(screenIndex) : undefined}
            onAdd={onAddScreen ? side => addBeside(screenIndex, side) : undefined}
            swap={swap}
            swapSource={swapping?.source ?? null}
            playlist={playlists[screenIndex] ?? []}
            continuation={continuation}
            editing={editing}
            onFinishEditing={onFinishEditing}
            moveWithoutEditing={moveWithoutEditing}
            rightClickOptions={rightClickOptions}
            findPage={findPage}
            readDrop={readDrop}
            findRelated={findRelated}
            nativePlayer={nativePlayer}
            holdVideos={holdVideos}
            soundBlocked={soundBlocked}
            keepMuted={keepsMuted(screenIndex)}
            soundNote={silenced.length === 1 && silenced[0] === screenIndex ? soundNote : null}
            playback={playback}
            resets={resets}
            useFindScene={useFindScene}
            onAbLoopChange={onAbLoopChange}
            onAudioChange={onAudioChange}
            onPositionChange={onPositionChange}
            onSceneChange={onSceneChange}
            onViewChange={onViewChange}
            onQueueChange={onQueueChange}
            carryScreen={carryScreen}
            dragged={dragged}
            onScreenTaken={screenTaken}
            registerQueue={registerQueue}
            restoredView={restoredViews[screenIndex]}
            takenElsewhere={takenElsewhere}
            onStartOver={seen.startOver}
            // A reopened pane returns to what it played when it closed.
            saved={panes.current[screenIndex]}
            searchSession={searchSession}
            screenButtons={screenButtons}
          />
        ),
      )}
      {silenced.length > 1 && soundNote}
      {arranging && (
        <Dividers
          quiet={!editing}
          snap={snapDividers}
          base={structure}
          shown={shownLayout ?? structure}
          closed={closed}
          size={size}
          onDraft={setDraft}
          onCommit={commitResize}
        />
      )}
      {opening.map(
        ({ id, box }) =>
          box && (
            <div key={id} className="ms-docking-guide">
              <div className="ms-drop-preview" style={box} aria-hidden="true" />
              <div className="ms-drop-status" role="status" style={labelPlace(box, [])}>
                Loading what you dropped…
              </div>
            </div>
          ),
      )}
      {swapping?.guide && (
        <DockingGuide guide={swapping.guide} previews={dropPreviews} source={swapping.source} positions={shown} />
      )}
    </div>
  );
}
