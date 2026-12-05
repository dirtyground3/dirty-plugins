import type { Item, Scene, SeenHistory } from "../types";
import { orderMultiscreenItems, seededRandom, type Ordering } from "./order";

/** Keep a restored item from another split lane between this lane's neighbors. */
export function locatePlaylistItem(playlists: Item[][], screen: number, selected: Item) {
  const own = playlists[screen] || [];
  let cursor = own.findIndex(item => item.id === selected.id);
  if (cursor >= 0) return { items: own, cursor };
  const lane = playlists.findIndex(items => items.some(item => item.id === selected.id));
  if (lane < 0) return null;
  const position = playlists[lane].findIndex(item => item.id === selected.id);
  cursor = Math.min(own.length, position + (lane > screen ? 1 : 0));
  return { items: [...own.slice(0, cursor), selected, ...own.slice(cursor)], cursor };
}

export function splitMultiscreenItemsByIndex<T>(items: T[], total: number): T[][] {
  const groups = Array.from({ length: Math.max(0, total) }, () => [] as T[]);
  items.forEach((item, index) => {
    const group = groups[index % total];
    if (group) group.push(item);
  });
  return groups;
}

/** Move each list's first item not already leading an earlier list to the front; other items keep their order. */
export function distinctStarts<T extends { id: string }>(playlists: T[][]): T[][] {
  const leading = new Set<string>();
  return playlists.map(items => {
    const index = items.findIndex(item => !leading.has(item.id));
    if (index < 0) return items;
    leading.add(items[index].id);
    return index === 0 ? items : [items[index], ...items.slice(0, index), ...items.slice(index + 1)];
  });
}

/** The first item from `from` on, forward or back, that is not skipped, or -1. */
export function nextFreeIndex<T extends { id: string }>(
  items: T[],
  from: number,
  skip: ReadonlySet<string>,
  direction: 1 | -1 = 1,
) {
  for (let index = from; index >= 0 && index < items.length; index += direction)
    if (!skip.has(items[index].id)) return index;
  return -1;
}

/**
 * What the screens of a session have played. A screen skips what the others played since it last started its own list
 * over, so a list shorter than the session never runs out.
 */
export function trackSeen(saved: SeenHistory = { seen: [] }) {
  const last = new Map<string, { screen: number; turn: number }>();
  const starts: number[] = [];
  let turn = 0;
  const add = (id: string, screen: number) => {
    // Deleting first keeps the items in the order they last played.
    last.delete(id);
    last.set(id, { screen, turn: ++turn });
  };
  saved.seen.forEach(([id, screen]) => add(id, screen));
  // Restored items take turns 1, 2, ... in the order they played, so a restart is the count of items played before it.
  saved.restarts?.forEach((count, screen) => {
    if (count > 0) starts[screen] = Math.min(count, turn);
  });
  return {
    add,
    startOver(screen: number) {
      starts[screen] = turn;
    },
    /** The items another screen was the last to play. */
    elsewhere: (screen: number) =>
      Array.from(last)
        .filter(([, played]) => played.screen !== screen && played.turn > (starts[screen] ?? 0))
        .map(([id]) => id),
    save(): SeenHistory {
      const turns = Array.from(last.values(), played => played.turn);
      const restarts = Array.from(starts, start => (start ? turns.filter(played => played <= start).length : 0));
      return {
        seen: Array.from(last, ([id, { screen }]) => [id, screen]),
        ...(restarts.some(Boolean) ? { restarts } : {}),
      };
    },
  };
}

/** The queue's pages that hold any of `ids`, in order. */
export function pagesHolding(queue: string[], ids: string[], size: number) {
  const wanted = new Set(ids);
  return Array.from(new Set(queue.flatMap((id, index) => (wanted.has(id) ? Math.floor(index / size) + 1 : []))));
}

/** A whole page in the order of a screen's own list, or as it was dealt across the screens when they split it. */
export function pageOrder<T extends { id: string }>(lanes: T[][], screen: number) {
  const own = lanes[screen] ?? [];
  const dealt = new Map<string, T>();
  const longest = lanes.reduce((most, lane) => Math.max(most, lane.length), 0);
  for (let index = 0; index < longest; index++)
    for (const lane of lanes) if (lane[index]) dealt.set(lane[index].id, lane[index]);
  return own.length === dealt.size ? own : Array.from(dealt.values());
}

export function createMultiscreenPlaylists<T extends { id: string; scene?: Scene }>(
  items: T[],
  totalScreens: number,
  ordering: Ordering,
  splitItems: boolean,
  random: () => number = Math.random,
): T[][] {
  if (items.length === 0) {
    return Array.from({ length: Math.max(0, totalScreens) }, () => [] as T[]);
  }
  // Split lanes play neighbouring items at the same time, so spreading spans one row of panes.
  const ordered = () => orderMultiscreenItems(items, ordering, random, splitItems ? totalScreens : 1);
  if (splitItems) return splitMultiscreenItemsByIndex(ordered(), totalScreens);
  const playlists = Array.from({ length: Math.max(0, totalScreens) }, ordered);
  return ordering.distinct ? distinctStarts(playlists) : playlists;
}

/**
 * A grid grown by + keeps the lanes its queue was dealt and gives each added screen a lane of a wider deal of the
 * same page. Unsplit lanes are dealt one after another, so a wider deal starts with the same lanes.
 */
export function growPlaylists<T extends { id: string; scene?: Scene }>(
  lanes: T[][],
  items: T[],
  width: number,
  ordering: Ordering,
  seed: number,
  page: number,
) {
  return width > lanes.length
    ? [...lanes, ...pagePlaylists(items, width, ordering, false, seed, page).slice(lanes.length)]
    : lanes;
}

/** Repeatable per-page permutations keep split assignments stable when panes advance independently. */
export function pagePlaylists<T extends { id: string; scene?: Scene }>(
  items: T[],
  totalScreens: number,
  ordering: Ordering,
  split: boolean,
  seed: number,
  page: number,
) {
  const random = seededRandom(seed + Math.imul(page, 2654435761));
  return createMultiscreenPlaylists(items, totalScreens, ordering, split, random);
}
