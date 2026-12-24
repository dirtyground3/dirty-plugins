import type { LibraryStats } from "../types";

export const LIBRARY_STATS_QUERY =
  "query DirtyStatsLibraryTotals{stats{scene_count scenes_size scenes_duration image_count images_size gallery_count performer_count studio_count group_count tag_count total_o_count total_play_duration total_play_count scenes_played}}";

const SIZE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

/** Every count Stats prints: thousands are separated. */
export const formatCount = (value: number) => Number(value || 0).toLocaleString("en");

/** A share of a whole. It says 0% or 100% only when that is exact. */
export function formatShare(part: number, total: number) {
  if (!part || !total) return "0%";
  if (part >= total) return "100%";
  const share = (part / total) * 100;
  if (share < 1) return "<1%";
  return (share < 99 ? Math.round(share) : Math.floor(share * 10) / 10) + "%";
}

/** Sizes as the native statistics page shows them: one decimal from GiB up, whole numbers below. */
export function formatLibrarySize(bytes: number) {
  let size = Number(bytes) || 0,
    unit = 0;
  while (size >= 1024 && unit + 1 < SIZE_UNITS.length) {
    size /= 1024;
    unit += 1;
  }
  return size.toLocaleString("en", { maximumFractionDigits: unit >= 3 ? 1 : 0 }) + " " + SIZE_UNITS[unit];
}

/** Durations in days, with hours below ten days; shorter ones in hours, minutes or seconds. */
export function formatLibraryDuration(seconds: number) {
  const total = Math.floor(Number(seconds) || 0),
    days = Math.floor(total / 86400),
    hours = Math.floor((total % 86400) / 3600),
    minutes = Math.floor((total % 3600) / 60);
  if (days >= 10) return formatCount(days) + " days";
  if (days) return days + (days === 1 ? " day" : " days") + (hours ? " " + hours + "h" : "");
  if (hours) return hours + "h" + (minutes ? " " + minutes + "m" : "");
  if (minutes) return minutes + "m";
  return total ? total + "s" : "-";
}

/** The figures of Stash's statistics page, in its order. */
export function libraryTotals(stats: LibraryStats) {
  return [
    { label: "Scenes size", value: formatLibrarySize(stats.scenes_size) },
    { label: "Scenes", value: formatCount(stats.scene_count) },
    { label: "Groups", value: formatCount(stats.group_count) },
    { label: "Scenes duration", value: formatLibraryDuration(stats.scenes_duration) },
    { label: "Performers", value: formatCount(stats.performer_count) },
    { label: "Images size", value: formatLibrarySize(stats.images_size) },
    { label: "Galleries", value: formatCount(stats.gallery_count) },
    { label: "Images", value: formatCount(stats.image_count) },
    { label: "Studios", value: formatCount(stats.studio_count) },
    { label: "Tags", value: formatCount(stats.tag_count) },
    { label: "Total O-count", value: formatCount(stats.total_o_count) },
    { label: "Total play count", value: formatCount(stats.total_play_count) },
    { label: "Scenes played", value: formatCount(stats.scenes_played) },
    { label: "Total play duration", value: formatLibraryDuration(stats.total_play_duration) },
  ];
}
