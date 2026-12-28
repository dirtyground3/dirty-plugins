import type { Key } from "react";
import { BESIDE, BETWEEN } from "./cardWidth";
import { returningTo } from "./goingBack";
import type { CardKind } from "./layout";
import { columnsFor, masonryColumns, PICTURES, placeCards, widthOf, type Columns, type Place } from "./masonryPlaces";
import { remember, remembered } from "./remembered";
import { React } from "./runtime";

/** What has the picture's height in a card, the picture itself, and under what this browser keeps the shapes. */
const PARTS: Record<CardKind, { frame: string; picture: string; stored: string }> = {
  performer: { frame: ".performer-card-image", picture: ".performer-card-image", stored: "dirtyUIShapes" },
  // The strip of small pictures that a scene shows while it is pointed at has the same class.
  scene: { frame: ".scene-card-preview", picture: "img.scene-card-preview-image", stored: "dirtyUISceneShapes" },
};
/** Shapes are learned this many windows ahead, and a new list waits this long for those it starts with. */
const AHEAD = 4;
const PATIENCE = 700;
/** How often to look whether a picture that is being loaded has a size. */
const LOOK = 30;

/** The height of a picture for its width, and which picture of its performer or scene that was. */
type Known = [shape: number, version: string];
/** The shapes of the pictures that this browser has loaded, so that a list has its final places from the start. */
const shapes: Partial<Record<CardKind, Map<string, Known>>> = {};
const saving: Partial<Record<CardKind, number>> = {};

/** Stash's address of a picture tells when its performer or scene was changed last. */
const versionOf = (path = "") => /[?&]t=([^&]*)/.exec(path)?.[1] || "";

function knownShapes(kind: CardKind) {
  if (shapes[kind]) return shapes[kind]!;
  let stored: Record<string, number | Known> = {};
  try {
    stored = JSON.parse(remembered(PARTS[kind].stored) || "{}");
  } catch {
    // The shapes are learned again.
  }
  // DirtyUI 1.0.0 stored a shape without its version.
  const known = Object.entries(stored).map(([key, value]): [string, Known] => [
    key,
    typeof value === "number" ? [value, ""] : value,
  ]);
  return (shapes[kind] = new Map(known.filter(([, [shape]]) => shape > 0)));
}

function learnShape(kind: CardKind, key: string, version: string, { naturalWidth, naturalHeight }: HTMLImageElement) {
  const known = knownShapes(kind);
  const shape = Math.round((naturalHeight / naturalWidth) * 1000) / 1000;
  if (!(shape > 0) || shape === Infinity || String(known.get(key)) === String([shape, version])) return false;
  known.set(key, [shape, version]);
  window.clearTimeout(saving[kind]);
  const save = () => remember(PARTS[kind].stored, JSON.stringify(Object.fromEntries(known)));
  saving[kind] = window.setTimeout(save, 1000);
  return true;
}

/** The pictures that are being loaded for their shape, or were. The browser keeps them for the cards. */
const asked = new Map<string, Promise<void> | null>();
/** Those without a size so far. A browser has it from the start of the file, but does not tell. */
const loading = new Map<HTMLImageElement, () => void>();
let looking = 0;

function look() {
  loading.forEach((done, image) => image.naturalWidth && done());
  looking = loading.size ? window.setTimeout(look, LOOK) : 0;
}

/** Answers once the shape is known or there is none, and with nothing where that is so already. */
function askShape(kind: CardKind, key: string, path: string) {
  if (asked.has(path)) return asked.get(path);
  const answer = new Promise<void>(answered => {
    const image = new Image();
    const done = () => {
      if (!loading.delete(image)) return;
      // Without a picture the card keeps the shape it has.
      learnShape(kind, key, versionOf(path), image);
      asked.set(path, null);
      answered();
    };
    loading.set(image, done);
    image.fetchPriority = "low";
    image.onload = image.onerror = done;
    image.src = path;
  });
  asked.set(path, answer);
  looking ||= window.setTimeout(look, LOOK);
  return answer;
}

interface Wanted {
  kind: CardKind;
  keys: Key[];
  /** Where the picture of each card comes from. */
  pictures: Array<string | undefined>;
  /** The most columns there may be; without a chosen number, as many as fit cards of `width`, if Stash gave one. */
  most: number;
  width?: number;
  gap: number;
  rowGap: number;
}

/** The columns that were on the page last, for going back to them. */
let left: {
  kind: CardKind;
  keys: Key[];
  columns: Columns;
  last: Place[];
  seen: number;
  belows: Map<Key, number>;
  usualBelow?: number;
  drawn: Map<Key, string>;
} | null = null;

/** Keeps the cards of a row in columns. Stash's cards stay where they are in the page and only get a position. */
function startMasonry(row: HTMLElement, kind: CardKind) {
  const { frame, picture } = PARTS[kind];
  let wanted: Wanted = { kind, keys: [], pictures: [], most: 1, gap: 0, rowGap: 0 };
  let columns: Columns = { count: 0, width: 0, gap: 0, rowGap: 0 };
  /** The room that the columns share. */
  let room = 0;
  /** Where the cards are, in the order they were placed. */
  let last: Place[] = [];
  /** How far down the window has been: the cards up to there stay where they are. */
  let seen = 0;
  /** Until when a new list may wait for the shapes of the pictures it starts with. */
  let patience = 0;
  let growing = 0;
  let soon = 0;
  let isRunning = true;
  /** What each card has under its picture, and what one that is not built yet most likely has. */
  const belows = new Map<Key, number>();
  let usualBelow: number | undefined;
  /** The version of the picture that each card got its place for. */
  const drawn = new Map<Key, string>();
  const known = new WeakMap<Element, { key: Key; place: Place }>();
  const written = new WeakMap<Element, string>();
  // Stash leaves some room beside the cards of a grid, but on phones they fill the window.
  const roomNow = () => row.getBoundingClientRect().width / scaleNow() - (wanted.width ? BESIDE : 0);
  /** How large the row is drawn: the settings show a list smaller than it is laid out. */
  function scaleNow() {
    const scale = row.getBoundingClientRect().width / row.offsetWidth;
    return Math.abs(scale - 1) > 0.01 ? scale : 1;
  }
  const forget = () => {
    last = [];
    seen = 0;
  };

  /** On the way back to a list its cards go where they were, also while only its first ones have been read. */
  function recall(keys: Key[]) {
    if (left?.kind !== kind || !returningTo() || JSON.stringify(left.columns) !== JSON.stringify(columns)) return;
    if (keys.some((key, index) => index < left!.keys.length && key !== left!.keys[index])) return;
    last = left.last.filter(({ index }) => index < keys.length);
    seen = left.seen;
    left.belows.forEach((below, key) => belows.has(key) || belows.set(key, below));
    usualBelow ??= left.usualBelow;
    left.drawn.forEach((version, key) => drawn.set(key, version));
    patience = 0;
  }

  function show(card: HTMLElement, { column, span, top, picture: height, below }: Place, start: number) {
    const isEmpty = card.classList.contains("dui-later");
    // An empty place gets its height from React as well, which knows nothing of columns.
    const whole = Math.round(height + below) + "px";
    if (isEmpty && card.style.height !== whole) card.style.height = whole;
    const left = start + column * (columns.width + columns.gap);
    const values = [left, top, span, columns.width, height].join(" ");
    if (written.get(card) === values) return;
    written.set(card, values);
    card.style.left = left + "px";
    card.style.top = top + "px";
    if (span > 1) card.style.setProperty("--dui-brick", widthOf(span, columns) + "px");
    else card.style.removeProperty("--dui-brick");
    const shown = isEmpty ? null : card.querySelector<HTMLElement>(frame);
    if (shown) shown.style.height = height + "px";
  }

  /** While sizes are being told, the row must not get another one itself. */
  function arrange(isTold = false) {
    const { keys, pictures, gap, rowGap } = wanted;
    const cards = Array.from(row.children) as HTMLElement[];
    room = roomNow();
    if (room <= 0 || !cards.length) return;
    // Where another plugin added something to the list, places are told by their number.
    const isWhole = cards.length === keys.length;
    const keyOf = (index: number): Key => (isWhole ? keys[index] : "place " + index);
    const most = wanted.most || (wanted.width ? Math.round(room / (wanted.width + BETWEEN)) : Infinity);
    const count = masonryColumns(room, most, PICTURES[kind]);
    const next = { count, width: room / count - gap, gap, rowGap };
    if (JSON.stringify(next) !== JSON.stringify(columns)) {
      forget();
      belows.clear();
      usualBelow = undefined;
      columns = next;
      row.style.setProperty("--dui-brick", next.width + "px");
    }
    if (isWhole) recall(keys);
    seen = Math.max(seen, window.innerHeight - row.getBoundingClientRect().top);
    const shapes = cards.map((_, index) => knownShapes(kind).get(String(keyOf(index))));
    const versions = cards.map((_, index) => versionOf(isWhole ? pictures[index] : ""));
    const isKnown = (index: number) => shapes[index]?.[1] === versions[index];
    const isScrolled = seen > window.innerHeight;
    // A picture that was replaced gets a place for its new shape, and so does what was placed after it. Until the list
    // is scrolled, so does a late one that takes another number of columns.
    const misplaced = last.findIndex(({ index, shape }) => {
      if (!isKnown(index) || shapes[index]![0] === shape) return false;
      if (drawn.get(keyOf(index)) !== versions[index]) return true;
      return !isScrolled && columnsFor(shapes[index]![0], PICTURES[kind]) !== columnsFor(shape, PICTURES[kind]);
    });
    const fixed = misplaced < 0 ? seen : Math.min(seen, last[misplaced].top);
    if (misplaced >= 0) last = last.slice(0, misplaced);
    // Once the list is scrolled, what was in view keeps the shape it was given: a late picture must not move the others.
    const kept = isScrolled ? last.filter(({ top }) => top < seen) : [];
    const given = new Map(kept.map(({ index, shape }) => [index, shape]));
    const bricks = shapes.map((shape, index) => ({
      shape: given.get(index) || shape?.[0] || PICTURES[kind].usual,
      below: belows.get(keyOf(index)) ?? usualBelow ?? 0,
    }));
    const { places, height } = placeCards(bricks, columns, PICTURES[kind], last, fixed);
    last = places;
    // Few cards that leave columns free stand in the middle, as in a grid.
    const used = Math.max(...places.map(({ column, span }) => column + span));
    const start = (row.clientWidth - widthOf(used, columns)) / 2;
    for (const place of places) {
      const card = cards[place.index];
      show(card, place, start);
      // The first time, its size is told before anything is drawn.
      if (!known.has(card) && !card.classList.contains("dui-later")) sizes.observe(card);
      const key = keyOf(place.index);
      known.set(card, { key, place });
      if (!drawn.has(key) || isKnown(place.index)) drawn.set(key, versions[place.index]);
    }
    const grow = () => (row.style.height = height + "px");
    window.cancelAnimationFrame(growing);
    if (isTold) growing = window.requestAnimationFrame(grow);
    else grow();

    let isWaiting = false;
    for (const { index, top } of places) {
      if (!isWhole || !pictures[index] || isKnown(index) || top > seen + window.innerHeight * AHEAD) continue;
      const answer = askShape(kind, String(keys[index]), pictures[index]!);
      void answer?.then(arrangeSoon);
      isWaiting ||= Boolean(answer) && top < seen;
    }
    isWaiting &&= performance.now() < patience;
    row.style.visibility = isWaiting ? "hidden" : "";
    if (isWaiting) forget();
    else patience = 0;
  }

  /** Pictures come one by one, and many of them in one moment. */
  function arrangeSoon() {
    soon ||= window.requestAnimationFrame(() => {
      soon = 0;
      if (isRunning) arrange();
    });
  }

  const sizes = new ResizeObserver(entries => {
    const scale = scaleNow();
    const changed = entries.filter(({ target }) => {
      // A card that was emptied meanwhile has left the page.
      if (!target.isConnected) return sizes.unobserve(target);
      if (target === row) return roomNow() !== room;
      const { key, place } = known.get(target)!;
      const below = target.getBoundingClientRect().height / scale - place.picture;
      if (Math.abs(below - place.below) < 0.5) return false;
      usualBelow ??= below;
      return belows.set(key, below);
    });
    if (changed.length) arrange(true);
  });
  const onLoad = ({ target }: Event) => {
    const image = target as HTMLImageElement;
    const card = image.closest(".grid-card");
    const key = card && known.get(card)?.key;
    if (!key || !wanted.keys.includes(key) || !image.matches(picture)) return;
    const version = versionOf(image.src);
    // The picture from before may arrive after the list was told of another one.
    if (version !== versionOf(wanted.pictures[wanted.keys.indexOf(key)])) return;
    if (learnShape(kind, String(key), version, image)) arrangeSoon();
  };
  sizes.observe(row);
  // The loading of a picture is only told on its way down to it.
  row.addEventListener("load", onLoad, true);

  return {
    row,
    show(next: Wanted) {
      // Another list, or the same one in another order, starts anew.
      if (!wanted.keys.length || wanted.keys.some((key, index) => next.keys[index] !== key)) {
        forget();
        drawn.clear();
        patience = performance.now() + PATIENCE;
        window.setTimeout(arrangeSoon, PATIENCE);
      }
      wanted = next;
      arrange();
    },
    stop() {
      isRunning = false;
      if (last.length) left = { kind, keys: wanted.keys, columns, last, seen, belows, usualBelow, drawn };
      sizes.disconnect();
      window.cancelAnimationFrame(growing);
      row.removeEventListener("load", onLoad, true);
      ["height", "visibility", "--dui-brick"].forEach(name => row.style.removeProperty(name));
      for (const card of Array.from(row.children) as HTMLElement[]) {
        ["left", "top", "--dui-brick"].forEach(name => card.style.removeProperty(name));
        card.querySelector<HTMLElement>(frame)?.style.removeProperty("height");
      }
    },
  };
}

/** Shows the cards of this row in columns, or leaves them to Stash's grid. */
export function useMasonry(rowOf: () => HTMLElement | null | undefined, wanted: Wanted | null) {
  const masonry = React.useRef<ReturnType<typeof startMasonry> | null>(null);
  const stop = () => {
    masonry.current?.stop();
    masonry.current = null;
  };
  React.useLayoutEffect(() => {
    const row = rowOf();
    if (masonry.current && (!wanted || masonry.current.row !== row)) stop();
    if (wanted && row) (masonry.current ||= startMasonry(row, wanted.kind)).show(wanted);
  });
  React.useLayoutEffect(() => stop, []);
}
