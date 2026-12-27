import type { CardItem } from "./components/CardFacts";

/** The Advanced Rating plugin tags a scene or performer with each of its criteria: "Face ★: 4.5", out of 5. */
export const CRITERION_MARK = " ★: ";
export const CRITERION = "criterion:";
export interface Shown {
  /** What it is, or empty for Stash's own rating. */
  name: string;
  /** Out of 100, or a count of its own. */
  value: number;
  count?: boolean;
}

const COUNTS: Record<string, [string, string]> = {
  o: ["O", "o_counter"],
  plays: ["Plays", "play_count"],
  scenes: ["Scenes", "scene_count"],
};

/** The chosen field of a card's scene or performer, or null when it has none. */
export function ratingOf(item: CardItem | undefined, field: string): Shown | null {
  if (!item) return null;
  if (COUNTS[field]) {
    const [name, key] = COUNTS[field];
    return item[key] > 0 ? { name, value: item[key], count: true } : null;
  }
  if (field.startsWith(CRITERION)) {
    const name = field.slice(CRITERION.length);
    const tag = item.tags?.find((tag: { name?: string }) => tag.name?.startsWith(name + CRITERION_MARK));
    const level = tag ? Number(tag.name.slice(name.length + CRITERION_MARK.length)) : NaN;
    return Number.isFinite(level) ? { name, value: level * 20 } : null;
  }
  return item.rating100 ? { name: "", value: item.rating100 } : null;
}

/** Colours from no rating to the best one. Most ratings are in the upper half, so most of the colours are too. */
const COLOURS: Record<string, Array<[number, string]>> = {
  stash: [
    [0, "a39366"],
    [50, "d17d38"],
    [100, "ff0a0a"],
  ],
  value: [
    [0, "7b8794"],
    [30, "3b82f6"],
    [50, "06b6d4"],
    [62, "10b981"],
    [72, "84cc16"],
    [80, "facc15"],
    [88, "fb923c"],
    [95, "ef4444"],
    [100, "ec1d8f"],
  ],
  traffic: [
    [0, "b91c1c"],
    [40, "ef4444"],
    [60, "f97316"],
    [75, "facc15"],
    [88, "84cc16"],
    [100, "16a34a"],
  ],
  sunset: [
    [0, "fde68a"],
    [50, "fbbf24"],
    [68, "fb7185"],
    [84, "d946ef"],
    [100, "6d28d9"],
  ],
  medal: [
    [0, "6b4a35"],
    [55, "b87333"],
    [75, "c3cad3"],
    [88, "f2cf63"],
    [100, "ffb300"],
  ],
};

const channels = (hex: string) => [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16));

/** The colour of a rating out of 100, between the two of its scale around it. */
export function ratingColour(value: number, scale: string): number[] {
  const colours = COLOURS[scale] || COLOURS.value;
  const at = Math.max(
    1,
    colours.findIndex(([from]) => from >= value),
  );
  const [[low, first], [high, second]] = [colours[at - 1], colours[at]];
  const share = Math.min(1, Math.max(0, (value - low) / (high - low)));
  const end = channels(second);
  return channels(first).map((channel, index) => Math.round(channel + (end[index] - channel) * share));
}

const STEPS: Record<string, number> = { full: 1, half: 0.5, quarter: 0.25, tenth: 0.1 };

/** The number to read: on the chosen scale, or as Stash's rating system shows ratings. */
export function ratingText({ value, count }: Shown, scale: string, system?: { type?: string; starPrecision?: string }) {
  if (count) return String(value);
  const rounded = (number: number, step: number) => String(Number((Math.round(number / step) * step).toFixed(2)));
  if (scale === "hundred") return rounded(value, 1);
  if (scale === "ten" || (scale === "stash" && system?.type === "decimal")) return rounded(value / 10, 0.1);
  return rounded(value / 20, scale === "five" ? 0.1 : (STEPS[system?.starPrecision?.toLowerCase() || ""] ?? 1));
}
