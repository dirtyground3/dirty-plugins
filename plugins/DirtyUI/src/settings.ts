import { defaults } from "@generated/dirtyUI.settings";
import { asObject } from "../../DirtyPlugins/src/shared/values";
import type { CardKind } from "./layout";

type Value<T> = T extends boolean ? boolean : T extends number ? number : string;
export type Display = { [Name in keyof typeof defaults]: Value<(typeof defaults)[Name]> };
export type DisplayName = keyof Display;

/** The stored settings over the defaults; a value of another type counts as missing. */
export function displayFrom(stored: unknown): Display {
  const values = asObject(stored);
  return Object.fromEntries(
    Object.entries(defaults).map(([name, fallback]) => [
      name,
      typeof values[name] === typeof fallback ? values[name] : fallback,
    ]),
  ) as Display;
}

/** The values of a setting that holds one per line. */
export const lines = (value: string) => value.split("\n").filter(Boolean);

/** Whether selected cards are marked by a box; the other looks have none anywhere. */
export const usesBox = ({ cardSelected }: Display) => cardSelected === "box" || cardSelected === "both";

/** Whether Stash's own rating shows what was chosen; otherwise DirtyUI shows one in its place. */
export const stashRating = (display: Display, kind: CardKind) =>
  ["ribbon", "badge"].includes(display.cardRating) &&
  display.cardRatingScale === "stash" &&
  display.cardRatingColor === "stash" &&
  display[`${kind}RatingField`] === "rating";
