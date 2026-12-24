import type { StatsPerformer, StatsScene } from "../types";
import { historyDates } from "./plays";
import { formatCount } from "./totals";

const DAY_MS = 86400000;
/** How far back "this week", "this month" and "this year" reach, and how many days each bar of plays covers. */
const PERIODS: Record<string, { days: number; bar: number }> = {
  week: { days: 7, bar: 1 },
  month: { days: 30, bar: 1 },
  year: { days: 364, bar: 7 },
};
/** A good scene counts as neglected after this long, and as good from this rating. */
const NEGLECTED_DAYS = 60;
const GOOD_RATING = 80;
/** The most of each kind anything shows. The neglected pick starts at another one every day. */
const LIMIT = 10;

/** An O is much rarer than a play, so it counts as this many of them. */
const O_WEIGHT = 10;

export interface Activity {
  plays: number;
  os: number;
}

export interface Highlight {
  label: string;
  entity: "scenes" | "performers";
  id: string;
  name: string;
  detail: string;
  image: string;
  /** Out of ten; 0 when unrated. */
  rating: number;
  recent: Activity;
  /** For a performer, the same as `recent`. */
  ever: Activity;
  people: Array<{ id: string; name: string; image: string }>;
  /** Plays through the period, today last. Only for the scenes ranked by it. */
  pulse: number[];
}

const plural = (count: number, name: string) => formatCount(count) + " " + name + (count === 1 ? "" : "s");
export const activityScore = ({ plays, os }: Activity) => plays + O_WEIGHT * os;
export const activityText = ({ plays, os }: Activity) =>
  plural(plays, "play") + (os ? " · " + formatCount(os) + " O" : "");
const ago = (days: number) =>
  days < 1
    ? "today"
    : days < NEGLECTED_DAYS
      ? plural(days, "day") + " ago"
      : plural(Math.round(days / 30), "month") + " ago";

/** Every reason to look at a scene or performer, with its best ones first. */
export function highlightLists(scenes: StatsScene[], now: Date, period = "month") {
  const { days, bar } = PERIODS[period];
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).getTime();
  const time = now.getTime(),
    daysSince = (value: number) => Math.floor((time - value) / DAY_MS),
    recentOf = (dates: number[]) => dates.filter(date => date >= start);
  const rows = Array.from(new Map(scenes.map(scene => [String(scene.id), scene])).values()).map(scene => {
    const plays = historyDates(scene.play_history).map(date => date.getTime()),
      os = historyDates(scene.o_history).map(date => date.getTime());
    return {
      scene,
      rating: Number(scene.rating100) || 0,
      plays,
      ever: { plays: plays.length, os: os.length },
      recent: { plays: recentOf(plays).length, os: recentOf(os).length },
      last: [...plays, ...os].reduce((latest, date) => Math.max(latest, date), 0),
      added: scene.created_at ? Date.parse(scene.created_at) : NaN,
    };
  });
  type Row = (typeof rows)[number];
  const best = (value: (row: Row) => number, pool = rows) =>
    pool.filter(row => value(row) > 0).sort((a, b) => value(b) - value(a) || b.rating - a.rating);
  const pulse = (row: Row) => {
    const bars = Array<number>(days / bar).fill(0);
    // An hour of slack keeps days apart when the clocks change.
    for (const play of recentOf(row.plays))
      bars[Math.min(bars.length - 1, Math.floor((new Date(play).setHours(1, 0, 0, 0) - start) / (bar * DAY_MS)))] += 1;
    return bars;
  };
  const sceneCards = (label: string, ranked: Row[], detail: (row: Row) => string, withPulse = false) =>
    ranked.slice(0, LIMIT).map(
      (row): Highlight => ({
        label,
        entity: "scenes",
        id: String(row.scene.id),
        name: String(row.scene.title || "Scene #" + row.scene.id),
        detail: detail(row),
        image: row.scene.paths?.screenshot || "",
        rating: row.rating / 10,
        recent: row.recent,
        ever: row.ever,
        people: (row.scene.performers || []).map(person => ({
          id: String(person.id),
          name: String(person.name || "Performer #" + person.id),
          image: person.image_path || "",
        })),
        pulse: withPulse ? pulse(row) : [],
      }),
    );

  const cast = new Map<string, { performer: StatsPerformer; recent: Activity; scenes: number }>();
  for (const row of rows)
    if (activityScore(row.recent))
      for (const performer of row.scene.performers || []) {
        const entry = cast.get(performer.id) || { performer, recent: { plays: 0, os: 0 }, scenes: 0 };
        entry.recent.plays += row.recent.plays;
        entry.recent.os += row.recent.os;
        entry.scenes += 1;
        cast.set(performer.id, entry);
      }

  const neglected = rows
    .filter(row => row.rating >= GOOD_RATING && !(daysSince(row.last || row.added) < NEGLECTED_DAYS))
    .sort((a, b) => b.rating - a.rating || a.last - b.last)
    .slice(0, LIMIT);
  const turn = Math.floor(time / DAY_MS) % (neglected.length || 1);

  return {
    recent: sceneCards(
      "Top scene this " + period,
      best(row => activityScore(row.recent)),
      row => activityText(row.recent),
      true,
    ),
    stars: Array.from(cast.values())
      .sort((a, b) => activityScore(b.recent) - activityScore(a.recent) || b.scenes - a.scenes)
      .slice(0, LIMIT)
      .map(
        ({ performer, recent, scenes }): Highlight => ({
          label: "Performer of the " + period,
          entity: "performers",
          id: String(performer.id),
          name: String(performer.name || "Performer #" + performer.id),
          detail: activityText(recent) + " · " + plural(scenes, "scene"),
          image: performer.image_path || "",
          rating: 0,
          recent,
          ever: recent,
          people: [],
          pulse: [],
        }),
      ),
    again: sceneCards("Worth another look", [...neglected.slice(turn), ...neglected.slice(0, turn)], row =>
      row.last ? "Last played " + ago(daysSince(row.last)) : "Never played",
    ),
    arrivals: sceneCards(
      "Best new arrival",
      best(
        row => row.rating,
        rows.filter(row => row.added >= start),
      ),
      row => "Added " + ago(daysSince(row.added)),
    ),
    ever: sceneCards(
      "All-time favorite",
      best(row => activityScore(row.ever)),
      row => activityText(row.ever),
    ),
  };
}

/** The best of each list that an earlier one did not already show. */
export function highlights(scenes: StatsScene[], now: Date, period?: string): Highlight[] {
  const { recent, stars, again, arrivals, ever } = highlightLists(scenes, now, period);
  const seen = new Set<string>();
  return [recent, stars, again, arrivals, ever].flatMap(list => {
    const card = list.find(candidate => !seen.has(candidate.entity + candidate.id));
    if (!card) return [];
    seen.add(card.entity + card.id);
    return [card];
  });
}
