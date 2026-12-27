import type { CardItem } from "./components/CardFacts";
import {
  AREAS,
  movePart,
  parseLayout,
  readLayout,
  setSize,
  writeLayout,
  type Area,
  type CardKind,
  type Layout,
} from "./layout";
import type { Display, DisplayName } from "./settings";

/** A card at rest, and while it is pointed at. */
export type StateName = "normal" | "hover";
/** Every part in its place, and which parts and counts of them are seen. */
export interface CardState {
  layout: Layout;
  shown: Set<string>;
}

const some = (key: string) => (item: CardItem) => item[key]?.length > 0;
const count = (key: string) => (item: CardItem) => item[key] > 0;
/** The counts of a card, which are one part of it together, and what has each of them. */
export const COUNTS: Record<CardKind, Partial<Record<DisplayName, (item: CardItem) => boolean>>> = {
  scene: {
    sceneTags: some("tags"),
    scenePerformerCount: some("performers"),
    sceneGroups: some("groups"),
    sceneMarkers: some("scene_markers"),
    sceneOCount: count("o_counter"),
    sceneGalleries: some("galleries"),
    sceneOrganized: item => Boolean(item.organized),
    sceneCopies: item => item.files?.length > 1,
  },
  performer: {
    performerScenes: count("scene_count"),
    performerGroups: count("group_count"),
    performerImages: count("image_count"),
    performerGalleries: count("gallery_count"),
    performerTags: some("tags"),
    performerOCount: count("o_counter"),
  },
};
export const countNames = (kind: CardKind) => Object.keys(COUNTS[kind]) as DisplayName[];
const group = (kind: CardKind) => kind + "Counts";
const areaOf = (layout: Layout, part: string) => AREAS.find(area => layout[area].includes(part));

/** Puts a part that is not on the card where another arrangement has it. */
function place(layout: Layout, part: string, other: Layout): Layout {
  const area = areaOf(other, part);
  if (!area || areaOf(layout, part)) return layout;
  const after = other[area].slice(other[area].indexOf(part) + 1).find(name => layout[area].includes(name));
  return movePart(layout, part, area, after);
}

/** A stored hover state: the seen parts in their places as in an arrangement, and a line with the counts. */
function readHover(kind: CardKind, stored: string, normal: Layout): CardState {
  // A part is as large as at rest, until it is given a size of its own here.
  const layout = parseLayout(kind, stored, normal.sizes);
  const counts = (/^counts (.+)$/m.exec(stored)?.[1] || "").split(" ").filter(name => name in COUNTS[kind]);
  return {
    // The select box has a place even if it is not seen, for it marks what is selected.
    layout: place(layout, kind + "Select", normal),
    shown: new Set([...AREAS.flatMap(area => layout[area]), ...counts]),
  };
}

export const sizeOf = (layout: Layout, part: string) => layout.sizes[part] || 100;

export function writeHover(kind: CardKind, { layout, shown }: CardState, normal: Layout) {
  const own = [...shown].filter(part => sizeOf(layout, part) !== sizeOf(normal, part));
  const seen: Layout = { ...layout, sizes: Object.fromEntries(own.map(part => [part, sizeOf(layout, part)])) };
  for (const area of AREAS) seen[area] = layout[area].filter(part => shown.has(part));
  const counts = shown.has(group(kind)) ? countNames(kind).filter(name => shown.has(name)) : [];
  // The last line is always there, so that a card which shows nothing is not taken for one without this state.
  return [writeLayout(seen), ["counts", ...counts].join(" ")].filter(Boolean).join("\n");
}

/** Whether both states show the same in these places. */
export function isSame({ normal, hover }: { normal: CardState; hover: CardState }, areas: readonly Area[]) {
  const look = ({ layout, shown }: CardState) =>
    JSON.stringify(
      areas.map(area => [
        layout.widths[area],
        layout[area].filter(part => shown.has(part)).map(part => [part, layout.sizes[part]]),
        areaOf(layout, "sceneCounts") === area || areaOf(layout, "performerCounts") === area
          ? [...shown].filter(name => name in COUNTS.scene || name in COUNTS.performer)
          : [],
      ]),
    );
  return look(normal) === look(hover);
}

function readStates(kind: CardKind, display: Display) {
  const layout = readLayout(kind, display[`${kind}Layout`]);
  const on = [...AREAS.flatMap(area => layout[area]), ...countNames(kind)].filter(
    name => display[name as DisplayName] !== false && display[name as DisplayName] !== "none",
  );
  const normal: CardState = { layout, shown: new Set(on) };
  const stored = display[`${kind}HoverLayout`];
  let hover: CardState;
  if (stored) hover = readHover(kind, stored, layout);
  else {
    // Until the user changes it, it is the same card, but nothing covers the video that plays.
    const plays = kind === "scene" && display.sceneVideo && display.scenePreview === "clean";
    const isCovering = (name: string) =>
      plays && name !== "sceneSelect" && (areaOf(layout, name) || "below") !== "below";
    hover = { layout, shown: new Set(on.filter(name => !isCovering(name))) };
  }
  // Where nothing can be pointed at, a card shows both: what it has at rest, and the rest as it is while pointing.
  const both: CardState = {
    layout: [...hover.shown]
      .filter(name => !normal.shown.has(name))
      .reduce((all, name) => {
        const area = areaOf(hover.layout, name);
        const sized = setSize(all, name, sizeOf(hover.layout, name));
        return area && area !== areaOf(layout, name) ? movePart(sized, name, area) : sized;
      }, layout),
    shown: new Set([...normal.shown, ...hover.shown]),
  };
  return { normal, hover, both };
}

const last: Partial<Record<CardKind, { display: Display; states: ReturnType<typeof readStates> }>> = {};
/** What an arranged card shows. The cards of a page all ask for the same. */
export function cardStates(kind: CardKind, display: Display) {
  if (last[kind]?.display !== display) last[kind] = { display, states: readStates(kind, display) };
  return last[kind]!.states;
}

/** Whether this part or count is seen; a count is only when the counts are. */
export const isSeen = (kind: CardKind, { shown }: CardState, name: string) =>
  shown.has(name) && (!(name in COUNTS[kind]) || shown.has(group(kind)));

/** The part of the card by which this is moved: the counts are one. */
export const partOf = (kind: CardKind, name: string) => (name in COUNTS[kind] ? group(kind) : name);

/** Whether there is something of this part to move: the counts are only while one of them is seen. */
export const isOnCard = (kind: CardKind, state: CardState, part: string) =>
  part === group(kind) ? countNames(kind).some(name => isSeen(kind, state, name)) : state.shown.has(part);

/** The state without this part. */
export const withoutPart = (kind: CardKind, { layout, shown }: CardState, part: string): CardState => ({
  layout,
  shown: new Set([...shown].filter(name => partOf(kind, name) !== part)),
});

/** The state with one part or count more or less; a new one goes where the card has it at rest. */
export function switchPart(kind: CardKind, state: CardState, name: string, normal: Layout): CardState {
  const shown = new Set([...state.shown].filter(other => isSeen(kind, state, other)));
  if (!shown.delete(name)) shown.add(name);
  if (!(name in COUNTS[kind])) return { layout: place(state.layout, name, normal), shown };
  if (countNames(kind).some(other => shown.has(other))) shown.add(group(kind));
  else shown.delete(group(kind));
  return { layout: place(state.layout, group(kind), normal), shown };
}

/** The settings with a hover state of the card's own. */
export function withHover(kind: CardKind, display: Display, change: (hover: CardState) => CardState): Display {
  const { normal, hover } = cardStates(kind, display);
  return { ...display, [`${kind}HoverLayout`]: writeHover(kind, change(hover), normal.layout) };
}
