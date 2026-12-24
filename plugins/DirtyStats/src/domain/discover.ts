import { GENDERS } from "./missing";
import type { Share, libraryFavorites } from "./missing";

/** What the hub's stashDbCostars operation returns, best suggestion first. */
export interface CostarAnswer {
  id: string;
  name: string;
  /** The favorites they worked with, by StashDB ID. */
  with: string[];
  scenes: number;
  /** Career years; 0 when StashDB does not know. */
  since: number;
  until: number;
  image: string;
}

export interface Suggestion {
  id: string;
  name: string;
  url: string;
  image: string;
  scenes: number;
  career: string;
  favorites: Share[];
}

/** Your favorites, and everyone in your library, who need no introduction. */
export function costarQuestion(library: ReturnType<typeof libraryFavorites>, known: string[], cast: string) {
  return library.performers.length
    ? {
        mode: "stashDbCostars",
        performers: library.performers.map(performer => performer.remote),
        exclude: known,
        genders: GENDERS[cast] || [],
      }
    : null;
}

export function suggestions(library: ReturnType<typeof libraryFavorites>, answer: CostarAnswer[]) {
  const favorites = new Map(library.performers.map(performer => [performer.remote, performer]));
  return answer.map(
    (costar): Suggestion => ({
      id: costar.id,
      name: costar.name,
      url: "https://stashdb.org/performers/" + costar.id,
      image: costar.image && costar.image + "?size=600",
      scenes: costar.scenes,
      career: costar.since ? costar.since + "–" + (costar.until || "now") : "",
      favorites: costar.with.flatMap(id => favorites.get(id) || []),
    }),
  );
}
