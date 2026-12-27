import type { Key, ReactElement } from "react";
import { React } from "./runtime";

type Card = ReactElement<Record<string, unknown>>;

/** Stash makes the functions of a card anew each time, for the same work on the same item. */
const isHandler = (name: string, value: unknown) => typeof value === "function" && /^on[A-Z]/.test(name);

function isSame(before: Card, now: Card) {
  const names = Object.keys(now.props);
  return (
    before.type === now.type &&
    names.length === Object.keys(before.props).length &&
    names.every(name => {
      const [value, other] = [now.props[name], before.props[name]];
      return Object.is(value, other) || (isHandler(name, value) && isHandler(name, other));
    })
  );
}

/**
 * The very cards of before wherever nothing about them changed, which React then leaves alone. Stash makes all of
 * them anew when a page joins the list or one is selected. Their functions always call the ones Stash gave last.
 */
export function useSameCards(cards: Card[]): Card[] {
  const known = React.useRef(new Map<Key, { given: Card; shown: Card }>());
  const next: typeof known.current = new Map();
  const same = cards.map(card => {
    let entry = known.current.get(card.key!);
    if (entry && isSame(entry.given, card)) entry.given = card;
    else {
      const made = (entry = { given: card, shown: card });
      const handlers = Object.keys(card.props).filter(name => isHandler(name, card.props[name]));
      const latest =
        (name: string) =>
        (...args: unknown[]) =>
          (made.given.props[name] as (...values: unknown[]) => unknown)(...args);
      if (handlers.length)
        made.shown = React.cloneElement(card, Object.fromEntries(handlers.map(name => [name, latest(name)])));
    }
    next.set(card.key!, entry);
    return entry.shown;
  });
  known.current = next;
  return same;
}
