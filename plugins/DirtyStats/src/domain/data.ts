import { runHubOperation } from "../../../DirtyPlugins/src/shared/hubOperations";
import { hub, React } from "../runtime";
import type {
  Capacity,
  EntityResponse,
  StatsEntityLoad,
  StatsPageEffect,
  StatsPageRequest,
  StatsPerformer,
  StatsScene,
} from "../types";

export const PERFORMER_SCENE_RATINGS_QUERY =
  "query DirtyStatsPerformerSceneRatings($filter:FindFilterType!,$performerFilter:PerformerFilterType){findPerformers(filter:$filter,performer_filter:$performerFilter){count performers{id name rating100 scenes{id rating100}}}}";

/** Play activity and highlights share these scenes. */
export const PLAYS_QUERY =
  "query DirtyStatsPlays($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id title rating100 created_at play_history o_history paths{screenshot} performers{id name image_path}}}}";

/** Deep enough to find the top of any real hierarchy; the chart shows its first levels. */
const STUDIO_ANCESTORS = 7;
export const STUDIO_TREE_QUERY =
  "query DirtyStatsStudioTree($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id studio{" +
  "id name parent_studio{".repeat(STUDIO_ANCESTORS) +
  "id name" +
  "}".repeat(STUDIO_ANCESTORS) +
  "}}}}";

/** Size of the disks that hold the library's video sources. */
export async function fetchCapacity(signal?: AbortSignal): Promise<Capacity | null> {
  const { configuration } = await hub.graphql<{
    configuration: { general: { stashes: Array<{ path: string; excludeVideo: boolean }> } };
  }>("query DirtyStatsSources{configuration{general{stashes{path excludeVideo}}}}", {}, { signal });
  if (signal?.aborted) return null;
  const paths = configuration.general.stashes.filter(source => !source.excludeVideo).map(source => source.path);
  return runHubOperation<Capacity>(hub, { mode: "capacity", paths });
}

/** Stash fails a whole ID lookup when one ID was deleted after the page loaded; this names that ID. */
export function deletedCardId(error: { message?: string } | null | undefined, ids: Array<string | number>) {
  const match = /with id (\d+) not found/.exec((error && error.message) || "");
  return match && ids.some(id => String(id) === match[1]) ? match[1] : null;
}

/**
 * Card lookups drop an ID that was deleted after the page loaded and ask again without it.
 * Returns the ID being dropped, so the card list keeps loading instead of showing the error.
 */
export function useDeletedCard(
  error: { message?: string } | null | undefined,
  ids: Array<string | number>,
  setDeletedIds: (update: (deleted: string[]) => string[]) => void,
) {
  const deletedId = deletedCardId(error, ids);
  React.useEffect(() => {
    if (deletedId) setDeletedIds(deleted => deleted.concat(deletedId));
  }, [deletedId]);
  return deletedId;
}

export async function fetchAllPages<T>(request: StatsPageRequest<T>) {
  let rows: T[] = [],
    page = 1,
    total = 0;
  do {
    if (request.signal.aborted) return [];
    const response = await request.graphql(request.query, request.variables(page), { signal: request.signal });
    if (request.signal.aborted) return [];
    const collection = request.collection(response);
    total = collection.count;
    if (!collection.rows.length && rows.length < total) throw new Error(request.failureLabel);
    rows = rows.concat(collection.rows);
    page += 1;
  } while (!request.singlePage && rows.length < total);
  return rows;
}

/**
 * Callers own data-specific state and filters; this hook owns request lifetime.
 */
export function usePageLoad<T>(options: StatsPageEffect<T>, keys: unknown[]) {
  React.useEffect(() => {
    const controller = new AbortController();
    options.setError("");
    if (options.enabled === false) {
      if (options.onDisabled) options.onDisabled();
      options.setLoading(false);
      return;
    }
    options.setLoading(true);
    if (options.onStart) options.onStart();
    fetchAllPages(
      Object.assign({}, options, {
        graphql: (query: string, variables: Record<string, unknown>, config: { signal: AbortSignal }) =>
          hub.graphql<EntityResponse<T>>(query, variables, config),
        signal: controller.signal,
      }),
    )
      .then(rows => {
        if (controller.signal.aborted) return;
        options.publish(rows);
        options.setLoading(false);
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (options.onError) options.onError();
        options.setError(error.message);
        options.setLoading(false);
      });
    return () => controller.abort();
  }, keys);
}
/** The rows and total of a performer or scene query. */
export function entityRows<T>(response: EntityResponse<T>, entity: "performers" | "scenes") {
  return entity === "performers"
    ? { count: response.findPerformers!.count, rows: response.findPerformers!.performers }
    : { count: response.findScenes!.count, rows: response.findScenes!.scenes };
}

/** Ordinary entity pages share state; refresh and selection stay with their views. */
export function usePageData<T = StatsScene & StatsPerformer>() {
  const rows = React.useState<T[]>([]),
    loading = React.useState(true),
    error = React.useState("");
  return {
    rows: rows[0],
    loading: loading[0],
    error: error[0],
    setError: error[1],
    useLoad: (options: StatsEntityLoad<T>, keys: unknown[]) => {
      usePageLoad(
        Object.assign({}, options, {
          collection: (response: EntityResponse<T>) => entityRows(response, options.entity),
          failureLabel:
            options.failureLabel ||
            "The " +
              (options.entity === "performers" ? "performer" : "scene") +
              " list changed while loading. Refresh to try again.",
          setLoading: loading[1],
          setError: error[1],
          publish: (result: T[]) => {
            rows[1](result);
            if (options.onLoaded) options.onLoaded(result);
          },
        }),
        keys,
      );
    },
  };
}
