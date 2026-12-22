import type { LaunchContext } from "../types";

/** What a dragged Stash link brings: a scene, with the list it was shown in, or scenes to queue. */
export type DroppedLink =
  | { kind: "scene"; id: string; query?: string; time?: number }
  | { kind: "context"; context: LaunchContext }
  | { kind: "filter"; query: string };

/** How a scene's link names its list's parameters, and how a scene list's own address does. */
const LIST_PARAMETERS: Array<[link: string, list: string]> = [
  ["qsort", "sortby"],
  ["qsortd", "sortdir"],
  ["qfq", "q"],
  ["qfc", "c"],
];
const DETAILS: Record<string, (id: string) => LaunchContext> = {
  performers: performerId => ({ source: "performer-detail", performerId }),
  studios: studioId => ({ source: "studio-detail", studioId }),
  tags: tagId => ({ source: "tag-detail", tagId }),
  groups: groupId => ({ source: "group-detail", groupId }),
};

/** The scene list filter in a link's parameters, without its page. */
function listQuery(parameters: URLSearchParams, names: "link" | "list") {
  const query = new URLSearchParams();
  for (const [link, list] of LIST_PARAMETERS)
    parameters.getAll(names === "link" ? link : list).forEach(value => query.append(list, value));
  return query.toString();
}

/** Reads a dropped `text/uri-list`; null when its link is not a scene, performer, studio, tag, group or scene list. */
export function parseLink(uriList: string, origin: string): DroppedLink | null {
  const uri = uriList.split(/\r?\n/).find(line => line && !line.startsWith("#"));
  let url: URL;
  try {
    url = new URL(uri ?? "");
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const [page, id, ...rest] = url.pathname.split("/").filter(Boolean);
  if (page === "scenes" && !id) return { kind: "filter", query: listQuery(url.searchParams, "list") };
  if (!/^\d+$/.test(id ?? "")) return null;
  if (page === "scenes" && !rest.length) {
    const time = Number(url.searchParams.get("t"));
    return {
      kind: "scene",
      id,
      // Stash marks a scene opened from a list with the list's page.
      ...(url.searchParams.has("qfp") ? { query: listQuery(url.searchParams, "link") } : {}),
      ...(time > 0 && Number.isFinite(time) ? { time } : {}),
    };
  }
  const detail = Object.prototype.hasOwnProperty.call(DETAILS, page) ? DETAILS[page] : undefined;
  return detail ? { kind: "context", context: detail(id) } : null;
}

/**
 * Whether Stash's filter controls have taken this query over: they start from their default filter and report that
 * first. Criteria are only counted, since Stash may write one differently than the link did.
 */
export function holdsQuery(reported: string, wanted: string) {
  const [first, second] = [new URLSearchParams(reported), new URLSearchParams(wanted)];
  return (
    first.getAll("c").length === second.getAll("c").length &&
    ["q", "sortby", "sortdir"].every(
      // A link without a sort takes the controls' own.
      name => (name !== "q" && !second.has("sortby")) || first.get(name) === second.get(name),
    )
  );
}
