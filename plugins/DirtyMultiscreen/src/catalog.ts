import { getMarkerItem, getSceneItem, orderSelected } from "./domain/items";
import { pagePlaylists } from "./domain/playlists";
import { catalogScope, SEARCH_PAGE_SIZE } from "./queries";
import { queries } from "./runtime";
import type { Item, OwnQueue, QueryResult, SearchCondition, SessionQueue, SessionSearchResult } from "./types";

export const catalogPageCount = (count: number) => Math.max(1, Math.ceil(count / SEARCH_PAGE_SIZE));

export async function searchCatalog(
  condition: SearchCondition,
  page: number,
  signal: AbortSignal,
  scope?: SearchCondition,
): Promise<SessionSearchResult> {
  const { findScenes } = await queries.searchSession(
    scope ? catalogScope(scope) : { filter: {} },
    false,
    condition,
    page,
    signal,
  );
  return { count: findScenes.count, items: findScenes.scenes.map(getSceneItem).filter(item => item !== null) };
}

/** A search's own queue, in the pages its results come in. */
const catalogQueue = (condition: SearchCondition) => {
  const scope = catalogScope(condition);
  return { ...scope, filter: { ...scope.filter, per_page: SEARCH_PAGE_SIZE } };
};

function sessionItems({ marker, markerDuration }: SessionQueue, data: QueryResult, ids?: string[]) {
  const items: (Item | null)[] = marker
    ? orderSelected(data.findSceneMarkers.scene_markers, ids).map(row => getMarkerItem(row, markerDuration))
    : orderSelected(data.findScenes.scenes, ids).map(getSceneItem);
  return items.filter(item => item !== null);
}

/** A page of a screen's own queue, as the lists it was dealt into and which of them is the screen's. */
export async function loadOwnPage(queue: OwnQueue, page: number, signal: AbortSignal) {
  if (!queue.session) {
    const { count, items } = await searchCatalog(queue.condition, page, signal);
    return { lanes: [items], screen: 0, pageCount: catalogPageCount(count) };
  }
  const { scope, marker, deal } = queue.session;
  const { data, ids, count } = await queries.loadQueuePage(scope, marker, page, signal);
  const total = count ?? (marker ? data.findSceneMarkers : data.findScenes).count;
  return {
    lanes: pagePlaylists(
      sessionItems(queue.session, data, ids),
      deal.screens,
      deal.ordering,
      deal.split,
      deal.seed,
      page,
    ),
    screen: deal.screen,
    pageCount: Math.max(1, Math.ceil(total / Number(scope.filter.per_page))),
  };
}

/** Searches a screen's own queue. */
export async function searchOwnQueue(
  { condition: own, session }: OwnQueue,
  condition: SearchCondition,
  page: number,
  signal: AbortSignal,
): Promise<SessionSearchResult> {
  if (!session) return searchCatalog(condition, page, signal, own);
  const data = await queries.searchSession(session.scope, session.marker, condition, page, signal);
  return {
    count: (session.marker ? data.findSceneMarkers : data.findScenes).count,
    items: sessionItems(session, data),
  };
}

export const findOwnPage = ({ condition, session }: OwnQueue, id: string, signal: AbortSignal) =>
  session
    ? queries.findPage(session.scope, session.marker, id.replace(/^marker-/, ""), signal)
    : queries.findPage(catalogQueue(condition!), false, id, signal);

/** A search's queue keeps its performer filter, so every match has a place in it. */
export async function findOwnPerformer({ condition, session }: OwnQueue, performerId: string, signal: AbortSignal) {
  const { pages, outside } = session
    ? await queries.findPerformer(session.scope, session.marker, performerId, signal)
    : await queries.findPerformer(catalogQueue(condition!), false, performerId, signal, true);
  return { pages, outside: session ? outside.map(getSceneItem).filter(item => item !== null) : [] };
}
