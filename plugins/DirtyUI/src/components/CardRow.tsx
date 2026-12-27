import type { CSSProperties, ReactElement, ReactNode } from "react";
import { columnsOf, fittedWidth, knownRoom, measureRoom } from "../cardWidth";
import { useDisplay } from "../display";
import { useMasonry } from "../masonry";
import { useCardSize, useNearCards } from "../nearCards";
import { React } from "../runtime";
import { useSameCards } from "../sameCards";

type Card = ReactElement<{
  cardWidth?: number;
  width?: number;
  performer?: { image_path?: string };
  scene?: { paths?: { screenshot?: string } };
}>;
type Row = ReactElement<{ children?: ReactNode; className?: string; style?: CSSProperties }> & {
  ref?: { current: HTMLElement | null };
};

const TOGETHER = 5;

/**
 * A list of cards that has its final widths from the start. Stash first draws every card at the widest it may be and
 * fits them to their row a moment later, so the whole list would jump. Here the row is measured before it is shown.
 */
export function CardRow({ kind, row }: { kind: string; row: ReactNode }) {
  const display = useDisplay();
  const columns = columnsOf(kind, display) > 0;
  const list = React.isValidElement(row) ? (row as Row) : null;
  const cards = Array.isArray(list?.props.children) ? (list?.props.children as Card[]) : [];
  const name = cards[0]?.props?.cardWidth ? "cardWidth" : "width";
  const given = cards[0]?.props?.[name];
  const guess = React.useRef(given);
  const guessed = React.useRef(true);
  const [room, setRoom] = React.useState(knownRoom);
  const measured = React.useRef(0);
  // From the moment Stash gives another width, it has measured the row itself.
  if (given !== guess.current) guessed.current = false;
  React.useLayoutEffect(() => {
    // Twice at most: a scroll bar that comes and goes with the cards must not change them in turns.
    if (measured.current++ < 2) setRoom(measureRoom(list?.ref?.current, room === null));
  }, [room]);
  // Stash's own slider for the size of cards does nothing beside a chosen number of columns.
  React.useLayoutEffect(() => {
    const page = list?.ref?.current?.closest(".item-list-container");
    page?.toggleAttribute("data-dui-columns", columns);
    return () => page?.removeAttribute("data-dui-columns");
  }, [columns]);
  // The first list on a page waits for its row, so that its cards are drawn once.
  const waiting = Boolean(given && guessed.current && room === null);
  const width = given && guessed.current && room ? fittedWidth(room, given) : null;
  const fitted = width ? cards.map(card => React.cloneElement(card, { [name]: width })) : cards;
  const same = useSameCards(fitted);
  const rowOf = () => list?.ref?.current;
  const inColumns = (kind === "scene" || kind === "performer") && display[`${kind}View`] === "masonry" ? kind : null;
  const masonry = cards.length > 0 && !waiting ? inColumns : null;
  // In columns the cards come near one by one; building each alone would cost more than some of them together.
  const together = masonry ? TOGETHER : 1;
  const shown = useNearCards(rowOf, same, display.filterEndless && display.filterLazy && !waiting, together);
  const size = useCardSize(kind, rowOf, display.filterEndless);
  useMasonry(
    rowOf,
    masonry
      ? {
          kind: masonry,
          keys: cards.map(card => card.key!),
          pictures: cards.map(({ props }) => props.performer?.image_path || props.scene?.paths?.screenshot),
          most: columnsOf(kind, display),
          width: width || given,
          gap: display.cardGap,
          rowGap: display.cardRowGap,
        }
      : null,
  );
  if (!list || !cards.length) return <>{row}</>;
  const className = (list.props.className || "") + (masonry ? " dui-masonry" : "");
  return React.cloneElement(list, { children: waiting ? null : shown, className, style: size });
}
