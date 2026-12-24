import type { StatsScene } from "../types";

const DAY_MS = 86400000;
/** Color steps of the calendar, besides an empty day. */
const LEVELS = 4;

export interface PlayDay {
  key: string;
  date: Date;
  plays: number;
  scenes: number;
  /** 0 for no plays, then 1 to 4 by quarter of the days that have any. */
  level: number;
}

/** A day in the viewer's own time zone, as YYYY-MM-DD. */
export function localDay(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

const daysBefore = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() - days, 12);

export function historyDates(history: string[] | null | undefined) {
  return (history || []).map(value => new Date(value)).filter(date => Number.isFinite(date.getTime()));
}

export const playDates = (scene: StatsScene) => historyDates(scene.play_history);

/**
 * Plays per day for the calendar, in weeks that start on Sunday and end today.
 * It starts at the first play, but shows at least `minWeeks` and at most `maxWeeks`.
 */
export function aggregatePlays(scenes: StatsScene[], now: Date, minWeeks: number, maxWeeks: number) {
  const plays = new Map<string, number>(),
    playedScenes = new Map<string, Set<string>>(),
    entries: Date[] = [];
  let first = now.getTime();
  new Map(scenes.map(scene => [String(scene.id), scene])).forEach((scene, id) => {
    for (const date of playDates(scene)) {
      const key = localDay(date);
      plays.set(key, (plays.get(key) || 0) + 1);
      if (!playedScenes.has(key)) playedScenes.set(key, new Set());
      playedScenes.get(key)!.add(id);
      entries.push(date);
      first = Math.min(first, date.getTime());
    }
  });
  const thisSunday = daysBefore(now, now.getDay());
  const reach = Math.ceil((thisSunday.getTime() - first) / (7 * DAY_MS)) + 1;
  const count = Math.max(minWeeks, Math.min(maxWeeks, reach));
  const today = localDay(now),
    days: PlayDay[] = [];
  for (let offset = -7 * (count - 1); ; offset += 1) {
    const date = daysBefore(thisSunday, -offset),
      key = localDay(date);
    days.push({ key, date, plays: plays.get(key) || 0, scenes: playedScenes.get(key)?.size || 0, level: 0 });
    if (key === today) break;
  }
  const active = days.filter(day => day.plays);
  const ranked = active.map(day => day.plays).sort((a, b) => a - b);
  const steps = Array.from(
    { length: LEVELS - 1 },
    (_, index) => ranked[Math.floor(((index + 1) * ranked.length) / LEVELS)],
  );
  for (const day of active) day.level = 1 + steps.filter(step => day.plays > step).length;
  let streak = 0,
    longestStreak = 0;
  for (const day of days) {
    streak = day.plays ? streak + 1 : 0;
    longestStreak = Math.max(longestStreak, streak);
  }
  const hours = Array<number>(24).fill(0),
    weekdays = Array<number>(7).fill(0),
    start = days[0].key;
  for (const date of entries)
    if (localDay(date) >= start && localDay(date) <= today) {
      hours[date.getHours()] += 1;
      weekdays[date.getDay()] += 1;
    }
  return {
    weeks: Array.from({ length: count }, (_, index) => days.slice(index * 7, index * 7 + 7)),
    hours,
    weekdays,
    plays: active.reduce((sum, day) => sum + day.plays, 0),
    activeDays: active.length,
    busiest: active.reduce<PlayDay | null>((best, day) => (!best || day.plays > best.plays ? day : best), null),
    longestStreak,
  };
}

/** The scenes played on a day, or ever without one, most played first. */
export function scenesPlayedOn(scenes: StatsScene[], key: string | null) {
  return scenes
    .map(scene => ({ scene, plays: playDates(scene).filter(date => !key || localDay(date) === key).length }))
    .filter(item => item.plays)
    .sort((a, b) => b.plays - a.plays)
    .map(item => item.scene);
}
