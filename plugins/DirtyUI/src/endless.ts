import type { StashQuery } from "../../DirtyPlugins/src/types";
import { PluginApi } from "./runtime";

/** The list a page shows: Stash's own query, and how much of it has been read. */
export interface OpenList {
  query: StashQuery;
  /** Where the answer holds the items, such as findScenes.scenes. */
  field: string;
  items: string;
  read: number;
  total: number;
}

/** The list that is open now, by the name of its query or the total it shows; none while it still loads. */
export function openList({ name, total }: { name?: string; total?: number }): OpenList | null {
  const queries = [...PluginApi.utils.StashService.getClient().getObservableQueries("active").values()];
  for (const query of queries.reverse()) {
    const { page = 1, per_page = 0 } = query.variables?.filter || {};
    if (per_page < 1 || (name && query.queryName !== name)) continue;
    const { data = {}, loading } = query.getCurrentResult();
    const field = Object.keys(data).find(key => typeof data[key]?.count === "number");
    const items = field && Object.keys(data[field]).find(key => Array.isArray(data[field][key]));
    if (loading || !field || !items || (total !== undefined && data[field].count !== total)) continue;
    return { query, field, items, read: (page - 1) * per_page + data[field][items].length, total: data[field].count };
  }
  return null;
}

/**
 * Reads the next page and adds it to the open list's own answer, so Stash shows, selects and sorts the new
 * items like the ones it had. A list that needs the item `upTo` gets all pages to the one after it at once. Answers
 * whether there was anything new. The stored answer only gets the new items: writing it again would take longer with
 * every page.
 */
export async function readNextPage({ query, field, items, read, total }: OpenList, upTo = 0): Promise<boolean> {
  const client = PluginApi.utils.StashService.getClient();
  const { variables } = query;
  const { filter } = variables!;
  const next = Math.floor(read / filter.per_page) + 1;
  const last =
    upTo < read ? next : Math.min(Math.floor(upTo / filter.per_page) + 2, Math.ceil(total / filter.per_page));
  const answers = await Promise.all(
    Array.from({ length: Math.max(1, last - next + 1) }, (_, index) =>
      client.query({ query: query.query, variables: { ...variables, filter: { ...filter, page: next + index } } }),
    ),
  );
  const found = answers.flatMap(({ data }) => data[field][items]);
  const { cache } = client;
  const selections = query.query.definitions.flatMap(({ selectionSet }) => selectionSet.selections);
  const stored = cache.policies.getStoreFieldName({
    typename: "Query",
    fieldName: field,
    field: selections.find(({ name }) => name?.value === field),
    variables,
  });
  let added = 0;
  cache.modify({
    fields: {
      [field]: (answer, { storeFieldName }) => {
        if (storeFieldName !== stored) return answer;
        const known = new Set(answer[items].map((item: { __ref: string }) => item.__ref));
        const next = found.map(cache.identify, cache).filter((ref): ref is string => !known.has(ref as string));
        added = next.length;
        return { ...answer, [items]: [...answer[items], ...next.map(ref => ({ __ref: ref }))] };
      },
    },
  });
  return added > 0;
}
