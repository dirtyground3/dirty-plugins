import type { StatsScene } from "../types";
import { NO_THEME } from "./rewind";

export const SKIM_QUERY =
  "query DirtyStatsSkim($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id play_count play_duration resume_time files{id duration} tags{id name} performers{id name}}}}";

/** Average seconds per play where each kind of scene starts. */
const BANDS = [
  { name: "Glance", detail: "under 10 seconds", from: 0 },
  { name: "Taste", detail: "10 to 60 seconds", from: 10 },
  { name: "Stay a while", detail: "1 to 5 minutes", from: 60 },
  { name: "Settle in", detail: "over 5 minutes", from: 300 },
];
/** Below this many watched scenes, one long session would decide an average. */
const FEWEST_SCENES = { tags: 10, performers: 5 };
const TOP = 5;

export interface SkimGroup {
  id: string;
  name: string;
  scenes: number;
  /** Seconds per play. */
  stay: number;
}

/** "42 sec", "2 min 5 sec" or "36 min". */
export function formatStay(seconds: number) {
  const rounded = Math.round(seconds);
  if (rounded < 60) return rounded + " sec";
  const minutes = Math.floor(rounded / 60),
    rest = rounded % 60;
  return minutes + " min" + (rest && minutes < 10 ? " " + rest + " sec" : "");
}

/** How long a play lasts, from the watch time Stash records. Scenes without any are left out. */
export function aggregateSkim(scenes: StatsScene[]) {
  const watched = Array.from(new Map(scenes.map(scene => [String(scene.id), scene])).values()).flatMap(scene => {
    const plays = Number(scene.play_count) || 0,
      seconds = Number(scene.play_duration) || 0,
      length = Number(scene.files?.[0]?.duration) || 0;
    return plays && seconds > 0 && length > 0
      ? [{ scene, plays, seconds, length, stay: seconds / plays, stop: (Number(scene.resume_time) || 0) / length }]
      : [];
  });
  const sum = (pick: (row: (typeof watched)[number]) => number) => watched.reduce((all, row) => all + pick(row), 0);
  const plays = sum(row => row.plays);

  watched.sort((a, b) => b.stay - a.stay);
  const bands = BANDS.map(band => ({ ...band, ids: [] as string[] }));
  const stops = Array<number>(10).fill(0);
  for (const row of watched) {
    bands
      .filter(band => row.stay >= band.from)
      .pop()!
      .ids.push(String(row.scene.id));
    // Stash forgets the position of a scene watched to its end.
    if (row.stop > 0) stops[Math.min(9, Math.floor(row.stop * 10))] += 1;
  }

  const groups = (kind: "tags" | "performers") => {
    const found = new Map<string, SkimGroup & { plays: number; seconds: number }>();
    for (const row of watched)
      for (const item of new Map((row.scene[kind] || []).map(item => [String(item.id), item])).values()) {
        const name = String(item.name || "#" + item.id);
        if (kind === "tags" && NO_THEME.test(name.trim())) continue;
        const group = found.get(item.id) || { id: String(item.id), name, scenes: 0, stay: 0, plays: 0, seconds: 0 };
        group.scenes += 1;
        group.plays += row.plays;
        group.seconds += row.seconds;
        found.set(item.id, group);
      }
    const ranked = Array.from(found.values())
      .filter(group => group.scenes >= FEWEST_SCENES[kind])
      .map(({ id, name, scenes, plays, seconds }): SkimGroup => ({ id, name, scenes, stay: seconds / plays }))
      .sort((a, b) => b.stay - a.stay || b.scenes - a.scenes);
    // With few groups, none is both a reason to stay and one to skip.
    const shown = Math.min(TOP, Math.floor(ranked.length / 2));
    return { stay: ranked.slice(0, shown), skim: ranked.slice(ranked.length - shown).reverse() };
  };

  return {
    scenes: watched.length,
    /** The scenes that hold you longest first, also within each band. */
    ids: watched.map(row => String(row.scene.id)),
    stay: plays ? sum(row => row.seconds) / plays : 0,
    length: watched.length ? sum(row => row.length) / watched.length : 0,
    bands,
    stops,
    tags: groups("tags"),
    performers: groups("performers"),
  };
}
