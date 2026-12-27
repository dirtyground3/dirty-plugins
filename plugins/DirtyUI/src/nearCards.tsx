import type { Key, ReactElement } from "react";
import { returningTo } from "./goingBack";
import { React } from "./runtime";

/** Cards this near to the window are built, so that scrolling finds them ready. */
const NEAR = "1000px 0px";
/** Cards farther away than this are emptied. In between they stay as they are, so going back a little costs nothing. */
const FAR = "3000px 0px";
/** The cards a new list builds before it is known which ones are near: its first ones, or those it goes back to. */
const FIRST = 40;

/** Tells which places in a row come near the window, and which ones are far from it by now. */
function watchPlaces(onNear: (keys: Key[]) => void, onFar: (heights: Map<Key, number>) => void) {
  const places = new Map<Key, Element>();
  const keys = new WeakMap<Element, Key>();
  /** Once its card is built or emptied, a place is another element, and the one before has left the page. */
  const current = (entries: IntersectionObserverEntry[], isNear: boolean) =>
    entries.filter(
      ({ isIntersecting, target }) => isIntersecting === isNear && places.get(keys.get(target)!) === target,
    );
  const observers = [
    new IntersectionObserver(entries => onNear(current(entries, true).map(({ target }) => keys.get(target)!)), {
      rootMargin: NEAR,
    }),
    new IntersectionObserver(
      entries => {
        // The card that the keyboard is on stays.
        const far = current(entries, false).filter(({ target }) => !target.contains(document.activeElement));
        onFar(new Map(far.map(({ boundingClientRect, target }) => [keys.get(target)!, boundingClientRect.height])));
      },
      { rootMargin: FAR },
    ),
  ];
  return {
    follow(key: Key, place: Element) {
      const before = places.get(key);
      if (before === place) return;
      places.set(key, place);
      keys.set(place, key);
      observers.forEach(observer => {
        if (before) observer.unobserve(before);
        observer.observe(place);
      });
    },
    stop: () => observers.forEach(observer => observer.disconnect()),
  };
}

/** What tells one width of a row's cards from another. Phones have none on their cards, which fill the window. */
const widthOf = (card: HTMLElement) => card.style.width || String(window.innerWidth);

/** The size of each kind of card, as it was measured last. */
const sizes = new Map<string, Record<string, string>>();

/**
 * The size of a row's cards, for the places of those that are not drawn. A row has the size its kind had last time
 * from the start: every card inherits it, so a change has all of them styled again.
 */
export function useCardSize(kind: string, rowOf: () => HTMLElement | null | undefined, on: boolean) {
  const sized = React.useRef("");
  React.useLayoutEffect(() => {
    const row = rowOf();
    const card = on && row?.querySelector<HTMLElement>(".grid-card");
    if (!row || !card || sized.current === widthOf(card)) return;
    sized.current = widthOf(card);
    // The cards of a line are as tall as the tallest, which one that is not drawn yet can be.
    card.style.alignSelf = "flex-start";
    const { width, height, margin, borderRadius } = getComputedStyle(card);
    const size = Object.entries({ width, height, margin, radius: borderRadius }).map(([name, value]) => [
      "--dui-card-" + name,
      value,
    ]);
    card.style.alignSelf = "";
    size.forEach(([name, value]) => row.style.setProperty(name, value));
    sizes.set(kind, Object.fromEntries(size));
  });
  return on ? sizes.get(kind) : undefined;
}

/**
 * Lazy loading: only the cards near the window are built, and an empty place keeps the room of every other one.
 * A long list then costs as little as a short one. Stash's list still knows all of its cards.
 * Cards are built `together` with the ones beside them in the list, that many at a time.
 */
export function useNearCards(
  rowOf: () => HTMLElement | null | undefined,
  cards: ReactElement[],
  on: boolean,
  together = 1,
) {
  const [near, setNear] = React.useState<ReadonlySet<Key>>(() => new Set());
  const built = React.useRef(near);
  const [even, setEven] = React.useState(true);
  const heights = React.useRef(new Map<Key, number>());
  /** The width of the cards that the heights are for. */
  const sized = React.useRef("");
  const watch = React.useRef<ReturnType<typeof watchPlaces> | null>(null);
  /** The cards far from the window by now, with their heights. */
  const leaving = React.useRef(new Map<Key, number>());
  const latest = React.useRef(cards);
  latest.current = cards;
  const lazy = on && even;
  // A list with other cards than before starts again from its first ones.
  const known = lazy && cards.some(card => near.has(card.key!));
  const start = known ? 0 : Math.max(0, Math.min(returningTo() - FIRST / 2, cards.length - FIRST));
  const isBuilt = (card: ReactElement, index: number) =>
    !lazy || (known ? near.has(card.key!) : index >= start && index < start + FIRST);

  /** Builds these cards and those that go with them, and empties the ones that have left once they are enough. */
  function change(coming: Key[]) {
    coming.forEach(key => leaving.current.delete(key));
    const now = built.current;
    const missing = new Set(coming.filter(key => !now.has(key)));
    if (!missing.size && leaving.current.size < together * 2) return;
    const group = (index: number) => Math.floor(index / together);
    const groups = new Set(latest.current.flatMap(({ key }, index) => (missing.has(key!) ? [group(index)] : [])));
    const next = new Set(now);
    latest.current.forEach(({ key }, index) => groups.has(group(index)) && next.add(key!));
    leaving.current.forEach((height, key) => next.delete(key) && heights.current.set(key, height));
    leaving.current.clear();
    setNear((built.current = next));
  }

  React.useLayoutEffect(() => {
    const row = rowOf();
    if (!lazy || !row || !cards.length) return;
    const places = Array.from(row.children) as HTMLElement[];
    // Where something else stands between the cards, a place does not tell its card.
    if (places.length !== cards.length) return setEven(false);
    const card = places[cards.findIndex(isBuilt)];
    if (sized.current !== widthOf(card)) {
      sized.current = widthOf(card);
      heights.current.clear();
    }
    watch.current ||= watchPlaces(
      keys => change(keys),
      far => {
        far.forEach((height, key) => built.current.has(key) && leaving.current.set(key, height));
        change([]);
      },
    );
    places.forEach((place, index) => watch.current!.follow(cards[index].key!, place));
  });
  React.useLayoutEffect(
    () => () => {
      watch.current?.stop();
      watch.current = null;
    },
    [lazy],
  );

  return cards.map((card, index) =>
    isBuilt(card, index) ? (
      card
    ) : (
      <div key={card.key!} className="dui-later" style={{ height: heights.current.get(card.key!) }} />
    ),
  );
}
