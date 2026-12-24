import type { StashId, StatsPerformer, StatsScene } from "../types";
import { activityScore } from "./highlights";

const STASHDB = "https://stashdb.org/graphql";
export const LIBRARY_LINKS_QUERY =
  "query DirtyStatsLibraryLinks($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id date play_count o_counter stash_ids{endpoint stash_id} studio{id name stash_ids{endpoint stash_id}} performers{id name gender image_path stash_ids{endpoint stash_id}}}}}";
const FAVORITES = 25;
const STUDIOS = 25;
const LISTED = 12;

export const CASTS: Record<string, string> = { all: "All performers", women: "Women", men: "Men" };
export const GENDERS: Record<string, string[]> = {
  women: ["FEMALE", "TRANSGENDER_FEMALE"],
  men: ["MALE", "TRANSGENDER_MALE"],
};

/** What the hub's stashDbScenes operation returns; counts follow the order of the IDs sent. */
export interface StashDbAnswer {
  total: number;
  newest: StashDbScene[];
  popular: StashDbScene[];
  performers: number[];
  studios: number[];
}
export interface StashDbScene {
  id: string;
  title: string;
  date: string;
  studio: string;
  image: string;
  performers: string[];
}

export interface MissingScene {
  id: string;
  name: string;
  detail: string;
  image: string;
  url: string;
  /** Your favorites in it. */
  cast: string[];
}

/** How much you have of a performer or studio. */
export interface Share {
  id: string;
  /** Its ID on StashDB. */
  remote: string;
  name: string;
  image: string;
  owned: number;
  total: number;
}

export const remoteId = (item?: { stash_ids?: StashId[] } | null) =>
  item?.stash_ids?.find(link => link.endpoint === STASHDB)?.stash_id;

/** Your most played performers and largest studios among the scenes StashDB knows. */
export function libraryFavorites(scenes: StatsScene[], cast: string) {
  const owned = new Map<string, StatsScene>();
  for (const scene of scenes) {
    const id = remoteId(scene);
    if (id) owned.set(id, scene);
  }
  const performers = new Map<string, Share & { score: number }>(),
    studios = new Map<string, Share>();
  const share = (remote: string, item: StatsPerformer, image = ""): Share => ({
    id: String(item.id),
    remote,
    name: String(item.name || "#" + item.id),
    image,
    owned: 0,
    total: 0,
  });
  for (const scene of owned.values()) {
    const score = activityScore({ plays: Number(scene.play_count) || 0, os: Number(scene.o_counter) || 0 });
    for (const performer of scene.performers || []) {
      const remote = remoteId(performer);
      if (!remote || (GENDERS[cast] && !GENDERS[cast].includes(performer.gender || ""))) continue;
      const entry = performers.get(remote) || { ...share(remote, performer, performer.image_path || ""), score: 0 };
      entry.owned += 1;
      entry.score += score;
      performers.set(remote, entry);
    }
    const remote = remoteId(scene.studio);
    if (remote) {
      const entry = studios.get(remote) || share(remote, scene.studio!);
      entry.owned += 1;
      studios.set(remote, entry);
    }
  }
  const favorites = Array.from(performers.values())
    .sort((a, b) => b.score - a.score || b.owned - a.owned || a.name.localeCompare(b.name))
    .slice(0, FAVORITES);
  const chosen = new Set(favorites.map(performer => performer.remote));
  return {
    /** Your scenes by their ID on StashDB. */
    owned,
    /** Your scenes with at least one of these performers. */
    together: Array.from(owned.values()).filter(scene =>
      scene.performers?.some(performer => chosen.has(remoteId(performer) || "")),
    ).length,
    performers: favorites,
    studios: Array.from(studios.values())
      .sort((a, b) => b.owned - a.owned || a.name.localeCompare(b.name))
      .slice(0, STUDIOS),
  };
}

/** A scene on StashDB, naming those of `names` who are in it. */
export const remoteCard = (scene: StashDbScene, names: Map<string, string>): MissingScene => ({
  id: scene.id,
  name: scene.title || "Untitled",
  detail: [scene.studio, scene.date].filter(Boolean).join(" · "),
  // The originals can be several megabytes.
  image: scene.image && scene.image + "?size=600",
  url: "https://stashdb.org/scenes/" + scene.id,
  cast: scene.performers.flatMap(id => names.get(id) || []),
});

/** Compares your favorites with what StashDB lists of them. */
export function missingScenes(library: ReturnType<typeof libraryFavorites>, answer: StashDbAnswer, now: Date) {
  const names = new Map(library.performers.map(performer => [performer.remote, performer.name]));
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(part => String(part).padStart(2, "0"))
    .join("-");
  const missing = (scenes: StashDbScene[]) =>
    scenes.filter(scene => !library.owned.has(scene.id) && scene.date <= today).map(scene => remoteCard(scene, names));
  const shares = (items: Share[], totals: number[]) =>
    items
      // A scene can be yours and linked before StashDB counts it.
      .map((item, index) => ({ ...item, total: Math.max(item.owned, totals[index] || 0) }))
      .sort((a, b) => b.owned / b.total - a.owned / a.total);
  const recent = missing(answer.newest),
    popular = missing(answer.popular);
  return {
    owned: library.together,
    total: Math.max(library.together, answer.total),
    recent: recent.slice(0, LISTED),
    popular: popular.slice(0, LISTED),
    together: Array.from(new Map([...popular, ...recent].map(scene => [scene.id, scene])).values())
      .filter(scene => scene.cast.length > 1)
      .sort((a, b) => b.cast.length - a.cast.length)
      .slice(0, LISTED),
    performers: shares(library.performers, answer.performers),
    studios: shares(library.studios, answer.studios),
  };
}
export type Missing = ReturnType<typeof missingScenes>;
