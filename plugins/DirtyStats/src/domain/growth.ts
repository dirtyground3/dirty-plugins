import type { GrowthZoomOption, StatsScene } from "../types";

/** @param {number} bytes @returns {string} */
export function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"],
    unit = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))));
  return (bytes / Math.pow(1024, unit)).toLocaleString("en", { maximumFractionDigits: 2 }) + " " + units[unit];
}

const AXIS_STEPS = [1, 2, 5, 10, 20, 50, 100, 256, 512];

/** A size axis from zero past `top`, stepped in round binary units rather than ECharts' decimal bytes. */
export function growthAxis(top: number): { max: number | null; interval: number | null } {
  if (!(top > 0)) return { max: null, interval: null };
  const target = top * 1.05;
  let unit = 1;
  for (;;) {
    for (const step of AXIS_STEPS) {
      const interval = step * unit;
      if (target / interval <= 6) return { max: Math.ceil(target / interval) * interval, interval };
    }
    unit *= 1024;
  }
}

export function growthBucket(timestamp: number, grouping?: string) {
  const date = new Date(timestamp);
  if (grouping === "year") return Date.UTC(date.getUTCFullYear(), 0, 1);
  if (grouping === "month") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return Math.floor(timestamp / 86400000) * 86400000;
}

export function growthBucketEnd(timestamp: number, grouping?: string) {
  const date = new Date(timestamp);
  if (grouping === "year") return Date.UTC(date.getUTCFullYear() + 1, 0, 1) - 86400000;
  if (grouping === "month") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - 86400000;
  return growthBucket(timestamp, grouping);
}

/** @param {Array<*>} scenes @param {number} now @param {string} dateBasis @param {string} grouping @returns {{points: number[][], bytes: number, included: number, excluded: number, invalidFiles: number, invalidDates: number, total: number}} */
export function aggregateGrowth(scenes: StatsScene[], now?: number | null, dateBasis?: string, grouping?: string) {
  dateBasis = dateBasis || "created_at";
  let days = new Map<number, number>(),
    seen = new Set(),
    excluded = 0,
    invalidFiles = 0,
    invalidDates = 0,
    included = 0;
  scenes.forEach(scene => {
    if (seen.has(scene.id)) return;
    seen.add(scene.id);
    const sceneDate = dateBasis === "scene_date" ? scene.date : scene.created_at;
    const timestamp = sceneDate ? Date.parse(sceneDate) : NaN;
    if (dateBasis !== "mod_time" && !Number.isFinite(timestamp)) {
      excluded++;
      return;
    }
    let valid = 0,
      files = new Set();
    (scene.files || []).forEach(file => {
      if (file.id != null && files.has(file.id)) return;
      if (file.id != null) files.add(file.id);
      const bytes = file.size == null || file.size === "" ? NaN : Number(file.size);
      if (!Number.isFinite(bytes) || bytes < 0) {
        invalidFiles++;
        return;
      }
      const fileTimestamp = dateBasis === "mod_time" ? (file.mod_time ? Date.parse(file.mod_time) : NaN) : timestamp;
      if (!Number.isFinite(fileTimestamp)) {
        invalidDates++;
        return;
      }
      const day = growthBucket(fileTimestamp, grouping);
      days.set(day, (days.get(day) || 0) + bytes);
      valid++;
    });
    if (!valid) {
      excluded++;
      return;
    }
    included++;
  });
  let total = 0,
    points: number[][] = [];
  Array.from(days.keys())
    .sort((a, b) => a - b)
    .forEach(day => {
      total += days.get(day)!;
      points.push([day, total]);
    });
  if (points.length) {
    points.unshift([growthBucket(points[0][0] - 86400000, grouping), 0]);
    // Months and years count from their first day, but the curve always reaches today, where a forecast starts.
    const today = growthBucket(now == null ? Date.now() : now, "day");
    if (today > points[points.length - 1][0]) points.push([today, total]);
  }
  return { points, bytes: total, included, excluded, invalidFiles, invalidDates, total: seen.size };
}

/** @param {Array<*>} scenes @param {string} dateBasis @param {number[] | null} period @returns {Array<*>} */
export function scenesInPeriod(scenes: StatsScene[], dateBasis: string, period: number[] | null) {
  if (!period) return scenes;
  return scenes.filter(scene => {
    return (scene.files || []).some(file => {
      const value =
        dateBasis === "mod_time" ? file.mod_time : dateBasis === "scene_date" ? scene.date : scene.created_at;
      const time = value ? Date.parse(value) : NaN;
      const bytes = file.size == null || file.size === "" ? NaN : Number(file.size);
      return (
        Number.isFinite(time) &&
        Number.isFinite(bytes) &&
        bytes >= 0 &&
        time >= period[0] &&
        time < period[1] + 86400000
      );
    });
  });
}

/** The day of a clicked time, kept within the chart's own dates. */
export function growthDayAt(points: number[][], time: number) {
  if (!points.length) return null;
  const within = Math.max(points[0][0], Math.min(points[points.length - 1][0], time));
  return Math.floor(within / 86400000) * 86400000;
}

/** @param {number[][]} points @param {number[]} period @returns {number} */
export function periodGrowth(points: number[][], period: number[]) {
  let before = 0,
    after = 0;
  points.forEach(point => {
    if (point[0] < period[0]) before = point[1];
    if (point[0] <= period[1]) after = point[1];
  });
  return after - before;
}

/** @param {*} option @returns {number[] | null} */
export function growthDataZoomRange(option: GrowthZoomOption | null) {
  const zoom = option && option.dataZoom && option.dataZoom[0];
  if (!zoom) return null;
  let minimum = Infinity,
    maximum = -Infinity;
  (option!.series || []).forEach(series => {
    (series.data || []).forEach(point => {
      const coordinates = Array.isArray(point) ? point : point && Array.isArray(point.value) ? point.value : null;
      const value = coordinates ? Number(coordinates[0]) : NaN;
      if (!Number.isFinite(value)) return;
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
    });
  });
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return null;
  let startValue = zoom.startValue == null || zoom.startValue === "" ? NaN : Number(zoom.startValue);
  let endValue = zoom.endValue == null || zoom.endValue === "" ? NaN : Number(zoom.endValue);
  const start = Math.max(0, Math.min(100, Number.isFinite(Number(zoom.start)) ? Number(zoom.start) : 0));
  const end = Math.max(0, Math.min(100, Number.isFinite(Number(zoom.end)) ? Number(zoom.end) : 100));
  if (!Number.isFinite(startValue)) startValue = minimum + ((maximum - minimum) * start) / 100;
  if (!Number.isFinite(endValue)) endValue = minimum + ((maximum - minimum) * end) / 100;
  return [Math.min(startValue, endValue), Math.max(startValue, endValue)];
}

/** How many days a trend compares, evenly spread over its period. */
const TREND_SAMPLES = 53;

/**
 * The usual growth per day: the median slope between every two sampled days of the curve.
 * Unlike an average, a jump such as a library's first import does not change it.
 */
function growthTrend(points: number[][], start: number, end: number) {
  const step = Math.max(1, (end - start) / 86400000 / (TREND_SAMPLES - 1)) * 86400000;
  const samples: number[][] = [];
  let index = 0;
  for (let time = start; time <= end + 1; time += step) {
    while (index + 1 < points.length && points[index + 1][0] <= time + 1) index += 1;
    samples.push([time, points[index][1]]);
  }
  const slopes = samples
    .flatMap((from, first) => samples.slice(first + 1).map(to => (to[1] - from[1]) / ((to[0] - from[0]) / 86400000)))
    .sort((a, b) => a - b);
  const middle = slopes.length >> 1;
  return slopes.length % 2 ? slopes[middle] : (slopes[middle - 1] + slopes[middle]) / 2;
}

/** @param {{included: number, points: number[][], bytes: number}} stats @param {number} capacity @param {number} now @param {number[] | null} period */
export function forecastGrowth(
  stats: { included: number; points: number[][]; bytes: number },
  capacity: number | null,
  now?: number | null,
  period?: number[] | null,
) {
  const today = growthBucket(now == null ? Date.now() : now, "day");
  if (!(capacity! > 0)) return { reason: "Source capacity is unavailable." };
  if (!stats.included || !stats.points.length) return { reason: "No matching content to forecast." };
  if (stats.bytes >= capacity!) return { reason: "Matching content already reaches the source capacity." };
  const end = period ? Math.min(period[1], today) : today;
  // The curve starts at zero the day before its first content.
  const start = Math.max(period ? period[0] : today - 365 * 86400000, stats.points[period ? 0 : 1][0]);
  if (end < start) return { reason: "Select a period before today to calculate a growth rate." };
  const rate = period
    ? periodGrowth(stats.points, [start, end]) / ((end - start) / 86400000 + 1)
    : growthTrend(stats.points, start, end);
  if (!(rate > 0)) return { reason: "No growth in the reference period; capacity date cannot be estimated." };
  const reachedAt = today + Math.ceil((capacity! - stats.bytes) / rate) * 86400000;
  if (!Number.isFinite(reachedAt) || reachedAt > 8640000000000000)
    return { reason: "Growth is too slow to estimate a capacity date." };
  return {
    rate,
    reachedAt,
    points: [
      [today, stats.bytes],
      [reachedAt, capacity!],
    ],
    start,
    end,
  };
}
