import type { StatsPerformer, StatsScene } from "../types";
import { activityScore } from "./highlights";
import type { Activity } from "./highlights";
import { aggregatePlays, historyDates } from "./plays";
import { formatShare } from "./totals";

/** A year with fewer plays has no story to tell. */
const MIN_PLAYS = 20;
const TOP = 5;
/** Tags that hold a score, such as "Cast ★: 5" or "Story: 8", or describe the file or its entry, say nothing about a theme. */
export const NO_THEME = /[★☆⭐]|[:=]\s*\d+([.,]\d+)?$|^(missing|unknown|redistribution)\b|\b(available|production)$/i;

export interface RewindEntry extends Activity {
  id: string;
  name: string;
  image: string;
}

/** The year a rewind looks back on: this one from December, last one until then. */
export const rewindYear = (now: Date) => now.getFullYear() - (now.getMonth() === 11 ? 0 : 1);

/** It opens by itself from December 15 to January 31. */
export const inRewindSeason = (now: Date) => now.getMonth() === 0 || (now.getMonth() === 11 && now.getDate() >= 15);

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const peak = (values: number[]) => values.indexOf(Math.max(...values));

/** What kind of viewer the year shows. The first that fits wins, so the rarer ones come first. */
function viewerType(hours: number[], weekdays: number[], favorites: number, played: number, library: number) {
  const plays = sum(hours),
    night = sum(hours.slice(22)) + sum(hours.slice(0, 5)),
    morning = sum(hours.slice(5, 11)),
    weekend = weekdays[0] + weekdays[6];
  if (night / plays >= 0.4)
    return { name: "The Night Owl", reason: formatShare(night, plays) + " of your plays came between 22:00 and 5:00." };
  if (morning / plays >= 0.4)
    return { name: "The Early Bird", reason: formatShare(morning, plays) + " of your plays came before 11:00." };
  if (favorites / plays >= 0.3)
    return { name: "The Loyalist", reason: "Five scenes made up " + formatShare(favorites, plays) + " of your plays." };
  if (weekend / plays >= 0.45)
    return { name: "The Weekender", reason: formatShare(weekend, plays) + " of your plays came on a weekend." };
  if (played / library >= 0.5)
    return { name: "The Explorer", reason: "You played " + formatShare(played, library) + " of your whole library." };
  return { name: "The Free Spirit", reason: "No fixed hour, no fixed day, no fixed favorite." };
}

/** Everything the year's story shows, or null when too little was played. */
export function rewindStats(scenes: StatsScene[], year: number, now: Date) {
  const inYear = (history: string[] | null | undefined) =>
    historyDates(history)
      .filter(date => date.getFullYear() === year)
      .map(date => date.toISOString());
  const library = Array.from(new Map(scenes.map(scene => [String(scene.id), scene])).values());
  const rows = library
    .map(scene => ({ ...scene, play_history: inYear(scene.play_history), o_history: inYear(scene.o_history) }))
    .map(scene => ({ scene, plays: scene.play_history.length, os: scene.o_history.length }))
    .filter(row => activityScore(row));
  const plays = sum(rows.map(row => row.plays));
  if (plays < MIN_PLAYS) return null;

  const lastDay = new Date(Math.min(now.getTime(), new Date(year, 11, 31, 12).getTime()));
  const calendar = aggregatePlays(
    rows.map(row => row.scene),
    lastDay,
    53,
    53,
  );
  const months = Array<number>(12).fill(0);
  const cast = new Map<string, { performer: StatsPerformer } & Activity>(),
    tags = new Map<string, { name: string; plays: number; scenes: number }>();
  for (const scene of library)
    for (const tag of scene.tags || []) {
      const entry = tags.get(tag.id) || { name: tag.name, plays: 0, scenes: 0 };
      entry.scenes += 1;
      tags.set(tag.id, entry);
    }
  for (const { scene, plays: count, os } of rows) {
    for (const play of scene.play_history) months[new Date(play).getMonth()] += 1;
    for (const tag of scene.tags || []) tags.get(tag.id)!.plays += count;
    for (const performer of scene.performers || []) {
      const entry = cast.get(performer.id) || { performer, plays: 0, os: 0 };
      entry.plays += count;
      entry.os += os;
      cast.set(performer.id, entry);
    }
  }
  const byActivity = (left: Activity, right: Activity) => activityScore(right) - activityScore(left);
  // Common tags lead every library, so a theme is a tag you played more than its share of the scenes.
  const lead = (tag: { plays: number; scenes: number }) => tag.plays / plays - tag.scenes / library.length;
  const played = rows.filter(row => row.plays);
  const favorites = sum(
    played
      .map(row => row.plays)
      .sort((a, b) => b - a)
      .slice(0, TOP),
  );
  return {
    year,
    plays,
    os: sum(rows.map(row => row.os)),
    scenes: played.length,
    days: calendar.activeDays,
    streak: calendar.longestStreak,
    busiest: calendar.busiest,
    months,
    topMonth: peak(months),
    topWeekday: peak(calendar.weekdays),
    topHour: peak(calendar.hours),
    topScenes: [...rows]
      .sort(byActivity)
      .slice(0, TOP)
      .map(
        ({ scene, plays, os }): RewindEntry => ({
          id: String(scene.id),
          name: String(scene.title || "Scene #" + scene.id),
          image: scene.paths?.screenshot || "",
          plays,
          os,
        }),
      ),
    topPerformers: Array.from(cast.values())
      .sort(byActivity)
      .slice(0, TOP)
      .map(
        ({ performer, plays, os }): RewindEntry => ({
          id: String(performer.id),
          name: String(performer.name || "Performer #" + performer.id),
          image: performer.image_path || "",
          plays,
          os,
        }),
      ),
    themes: Array.from(tags.values())
      .filter(tag => lead(tag) > 0 && !NO_THEME.test(tag.name.trim()))
      .sort((a, b) => lead(b) - lead(a))
      .slice(0, TOP)
      .map(tag => ({
        name: tag.name,
        played: formatShare(tag.plays, plays),
        owned: formatShare(tag.scenes, library.length),
      })),
    type: viewerType(calendar.hours, calendar.weekdays, favorites, played.length, library.length),
  };
}
export type RewindStats = NonNullable<ReturnType<typeof rewindStats>>;
