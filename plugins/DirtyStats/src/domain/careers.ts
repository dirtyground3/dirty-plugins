import { remoteId } from "./missing";
import type { Share, libraryFavorites } from "./missing";

/** What the hub's stashDbCareers operation returns: scenes per year from `from` on, for each performer sent. */
export interface CareerAnswer {
  from: number;
  performers: number[][];
}

export interface CareerYear {
  year: number;
  total: number;
  /** Your scenes of that year. */
  ids: string[];
}
export interface Career extends Share {
  years: CareerYear[];
}

/** The years your favorites made scenes in, with the ones you have. */
export function careerTimeline(library: ReturnType<typeof libraryFavorites>, answer: CareerAnswer) {
  const yours = new Map<string, string[]>();
  for (const scene of library.owned.values()) {
    const year = String(scene.date || "").slice(0, 4);
    for (const performer of scene.performers || []) {
      const key = remoteId(performer) + "|" + year;
      yours.set(key, [...(yours.get(key) || []), String(scene.id)]);
    }
  }
  const careers = library.performers.map((performer, index): Career => {
    const years = (answer.performers[index] || []).map((released, offset): CareerYear => {
      const year = answer.from + offset,
        ids = yours.get(performer.remote + "|" + year) || [];
      return { year, ids, total: Math.max(released, ids.length) };
    });
    const sum = (pick: (year: CareerYear) => number) => years.reduce((all, year) => all + pick(year), 0);
    return { ...performer, years, owned: sum(year => year.ids.length), total: sum(year => year.total) };
  });
  const first = Math.min(
    ...careers.map(career => career.years.findIndex(year => year.total)).filter(index => index >= 0),
  );
  const shown = careers.filter(career => career.total).map(career => ({ ...career, years: career.years.slice(first) }));
  const everyone = (shown[0]?.years || []).map(({ year }, index) => ({
    year,
    total: shown.reduce((all, career) => all + career.years[index].total, 0),
    owned: shown.reduce((all, career) => all + career.years[index].ids.length, 0),
  }));
  const best = (value: (year: (typeof everyone)[number]) => number) =>
    everyone.reduce((top, year) => (value(year) > value(top) ? year : top), everyone[0])?.year;
  return { careers: shown, busiest: best(year => year.total), yours: best(year => year.owned) };
}
