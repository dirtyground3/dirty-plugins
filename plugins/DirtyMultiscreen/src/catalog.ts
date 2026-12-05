import { getSceneItem } from "./domain/items";
import { catalogScope, SEARCH_PAGE_SIZE } from "./queries";
import { queries } from "./runtime";
import type { Item, SearchCondition, SessionSearchResult } from "./types";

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

export const findCatalogPage = (condition: SearchCondition, id: string, signal: AbortSignal) =>
  queries.findPage(catalogQueue(condition), false, id, signal);

/** The queue keeps the search's performer filter, so every match has a place in it. */
export async function findCatalogPerformer(condition: SearchCondition, performerId: string, signal: AbortSignal) {
  const { pages } = await queries.findPerformer(catalogQueue(condition), false, performerId, signal, true);
  return { pages, outside: [] as Item[] };
}
