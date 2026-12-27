/** The places a part of a card can have: six on the picture and the text under it. */
export const AREAS = ["top-left", "top", "top-right", "bottom-left", "bottom", "bottom-right", "below"] as const;
export type Area = (typeof AREAS)[number];
export type CardKind = "scene" | "performer";
/** The parts in each place, in order. A part is named by the setting that shows it; the counts share one. */
export type Layout = Record<Area, string[]> & {
  /** How much of the card's width a place at a side takes, in percent. Without one it is as wide as its parts. */
  widths: Partial<Record<Area, number>>;
  /** How large the parts are that do not have their usual size, in percent of it. */
  sizes: Partial<Record<string, number>>;
};

const empty = (): Layout =>
  ({ ...Object.fromEntries(AREAS.map(area => [area, [] as string[]])), widths: {}, sizes: {} }) as unknown as Layout;

/** The place at the other side of the same row; the one in the middle has what both leave. */
const OPPOSITE: Partial<Record<Area, Area>> = {
  "top-left": "top-right",
  "top-right": "top-left",
  "bottom-left": "bottom-right",
  "bottom-right": "bottom-left",
};
export const NARROWEST = 10;
/** The most that each side takes beside something in the middle, which is left the rest. */
export const WIDEST_BESIDE = 40;
/** Whether a place can have a width of its own. */
export const isSide = (area: Area) => area in OPPOSITE;

export const SIZE = { min: 50, max: 300, step: 10 };

/** Makes a part larger or smaller than usual. */
export function setSize(layout: Layout, part: string, size: number): Layout {
  const sizes = { ...layout.sizes, [part]: Math.min(SIZE.max, Math.max(SIZE.min, Math.round(size))) };
  if (sizes[part] === 100) delete sizes[part];
  return { ...layout, sizes };
}

/** Gives a place at a side a width, or takes it back. What the other side has too much makes room. */
export function setWidth(layout: Layout, area: Area, width?: number): Layout {
  const other = OPPOSITE[area];
  if (!other) return layout;
  const widths = { ...layout.widths };
  delete widths[area];
  if (!width) return { ...layout, widths };
  const own = Math.min(100 - NARROWEST, Math.max(NARROWEST, Math.round(width)));
  if (widths[other]) widths[other] = Math.min(widths[other]!, 100 - own);
  return { ...layout, widths: { ...widths, [area]: own } };
}

/** Where Stash has each part. */
const STASH: Record<CardKind, Partial<Layout>> = {
  scene: {
    "top-left": ["sceneRating", "sceneSelect"],
    "top-right": ["sceneStudio", "sceneResolution", "sceneDuration", "sceneFileSize"],
    below: [
      ...["sceneTitle", "scenePerformers", "sceneTagNames", "sceneStudioName", "sceneDate", "sceneCode"],
      ...["sceneDirector", "scenePlays"],
      ...["sceneCodec", "sceneFrameRate", "sceneBitRate", "sceneFilePath", "sceneDescription", "sceneCounts"],
    ],
  },
  performer: {
    "top-left": ["performerRating", "performerSelect"],
    "top-right": ["performerFavorite", "performerFlag"],
    below: [
      ...["performerGender", "performerName", "performerAge", "performerCountry", "performerBirthdate"],
      ...["performerHeight", "performerWeight", "performerMeasurements", "performerHair", "performerEyes"],
      ...["performerEthnicity", "performerCareer", "performerAliases", "performerTagNames", "performerCounts"],
    ],
  },
};

/** Every part where Stash has it. */
export const startLayout = (kind: CardKind): Layout => ({ ...empty(), ...STASH[kind] });

/**
 * The parts a stored text names, one place with its width and its parts with their sizes per line. A part without one
 * has its size in `sizes`.
 */
export function parseLayout(kind: CardKind, stored: string, sizes: Layout["sizes"] = {}): Layout {
  const left = new Set(Object.values(startLayout(kind)).flat());
  let layout: Layout = { ...empty(), sizes };
  for (const line of stored.split("\n")) {
    const [place, ...parts] = line.split(" ");
    const [name, width] = place.split(":");
    const area = AREAS.find(area => area === name);
    if (!area) continue;
    for (const entry of parts) {
      const [part, size] = entry.split(":");
      if (!left.delete(part)) continue;
      layout[area].push(part);
      if (Number(size)) layout = setSize(layout, part, Number(size));
    }
    if (Number(width)) layout = setWidth(layout, area, Number(width));
  }
  return layout;
}

/** A stored arrangement with every part of the card; one it does not name is where Stash has it. */
export function readLayout(kind: CardKind, stored: string): Layout {
  const start = startLayout(kind);
  const layout = parseLayout(kind, stored);
  const named = new Set(AREAS.flatMap(area => layout[area]));
  for (const area of AREAS) layout[area].push(...start[area].filter(part => !named.has(part)));
  return layout;
}

export function writeLayout(layout: Layout) {
  const sized = (name: string, size?: number) => name + (size ? ":" + size : "");
  return AREAS.filter(area => layout[area].length || layout.widths[area])
    .map(area =>
      [sized(area, layout.widths[area]), ...layout[area].map(part => sized(part, layout.sizes[part]))].join(" "),
    )
    .join("\n");
}

/** Puts a part into a place, before another part there or at the end. */
export function movePart(layout: Layout, part: string, area: Area, before?: string): Layout {
  if (part === before) return layout;
  const next = { ...empty(), widths: layout.widths, sizes: layout.sizes };
  for (const name of AREAS) next[name] = layout[name].filter(other => other !== part);
  const at = before ? next[area].indexOf(before) : -1;
  next[area].splice(at < 0 ? next[area].length : at, 0, part);
  return next;
}

/** One step for the arrow keys: past the next part that is shown, or into the next place. */
export function stepPart(layout: Layout, part: string, offset: 1 | -1, shown: string[]): Layout {
  const area = AREAS.find(name => layout[name].includes(part));
  if (!area) return layout;
  const here = layout[area].filter(other => other === part || shown.includes(other));
  const at = here.indexOf(part);
  if (offset < 0 && at > 0) return movePart(layout, part, area, here[at - 1]);
  if (offset > 0 && at < here.length - 1) return movePart(layout, part, area, here[at + 2]);
  const next = AREAS[AREAS.indexOf(area) + offset];
  return next ? movePart(layout, part, next, offset > 0 ? layout[next][0] : undefined) : layout;
}
