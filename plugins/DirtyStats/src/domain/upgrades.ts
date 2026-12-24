import type { StatsFile, StatsScene } from "../types";
import { activityScore, activityText } from "./highlights";
import { formatCount } from "./totals";

export const UPGRADES_QUERY =
  "query DirtyStatsUpgrades($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id title date urls rating100 play_count o_counter studio{id name} files{id width height basename} paths{screenshot}}}}";

/** Where each quality starts. A few lines less still count, as many files are cropped by some. */
const QUALITIES = [
  { name: "SD", from: 0 },
  { name: "HD", from: 700 },
  { name: "Full HD", from: 1040 },
  { name: "4K", from: 1900 },
];
const FULL_HD = 2;
/** Sites that list scenes without offering them. */
const DATABASES = /(^|\.)(iafd|data18|theporndb|indexxx|stashdb|fansdb|babepedia|freeones)\./;

export interface Upgrade {
  id: string;
  name: string;
  image: string;
  /** For example "HD → 4K". */
  step: string;
  /** Why the better version probably exists. */
  reason: string;
  detail: string;
  belowFullHd: boolean;
  /** Where to look for it. */
  link: { url: string; site: string } | null;
}

/** The lines of a 16:9 picture as wide as this one, so a cinema crop or an upright video is not taken for a small one. */
const lines = ({ width, height }: StatsFile) => {
  const sides = [Number(width) || 0, Number(height) || 0];
  return Math.max(Math.min(...sides), (Math.max(...sides) * 9) / 16);
};

/** The page of whoever sells the scene, else the first one there is. */
function sceneLink(urls: string[]) {
  const links = urls.flatMap(url => {
    const [, host] = /^https?:\/\/([^/:?#]+)/i.exec(url) || [];
    return host ? [{ url, site: host.toLowerCase().replace(/^www\./, "") }] : [];
  });
  return links.find(link => !DATABASES.test(link.site)) || links[0] || null;
}

/**
 * Scenes that probably exist in better quality, favorites first. No database lists resolutions, so the evidence is
 * your own: an older scene of the same studio in better quality means it already released in that quality.
 */
export function likelyUpgrades(scenes: StatsScene[]): Upgrade[] {
  const rows = Array.from(new Map(scenes.map(scene => [String(scene.id), scene])).values()).flatMap(scene => {
    const [file] = (scene.files || []).slice().sort((a, b) => lines(b) - lines(a));
    const best = file ? lines(file) : 0;
    if (!best || !scene.date || !scene.studio) return [];
    return [{ scene, file, date: scene.date, quality: QUALITIES.filter(({ from }) => best >= from).length - 1 }];
  });
  const studios = new Map<string, typeof rows>();
  for (const row of rows) studios.set(row.scene.studio!.id, [...(studios.get(row.scene.studio!.id) || []), row]);

  return rows
    .flatMap(({ scene, file, date, quality }) => {
      const older = studios.get(scene.studio!.id)!.filter(row => row.date < date);
      const reached = Math.max(0, ...older.map(row => row.quality));
      if (reached <= quality || reached < FULL_HD) return [];
      const evidence = older.filter(row => row.quality === reached).length;
      const activity = { plays: Number(scene.play_count) || 0, os: Number(scene.o_counter) || 0 },
        rating = Number(scene.rating100) || 0;
      const upgrade: Upgrade = {
        id: String(scene.id),
        name: scene.title || file.basename?.replace(/\.\w+$/, "") || "Scene #" + scene.id,
        image: scene.paths?.screenshot || "",
        step: QUALITIES[quality].name + " → " + QUALITIES[reached].name,
        reason:
          "You have " +
          formatCount(evidence) +
          (evidence === 1 ? " older scene" : " older scenes") +
          " by " +
          (scene.studio!.name || "this studio") +
          " in " +
          QUALITIES[reached].name,
        detail: (rating ? rating / 10 + "/10 · " : "") + activityText(activity),
        belowFullHd: quality < FULL_HD,
        link: sceneLink(scene.urls || []),
      };
      // An unrated scene counts as an average one.
      return [{ upgrade, score: (1 + activityScore(activity)) * (rating || 50) }];
    })
    .sort((a, b) => b.score - a.score)
    .map(row => row.upgrade);
}
