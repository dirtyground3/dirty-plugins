import type { CardKind } from "./layout";

/** What sets the pictures of one kind of card apart. Shapes are the height for the width. */
export interface Pictures {
  /** The shape of one that is not known yet. */
  usual: number;
  /** The narrowest a column gets. The chosen number of columns is the most there are; a narrower window has fewer. */
  narrowest: number;
  /** From which shape on a picture takes one more column. */
  wider: number[];
  /** The lowest that a picture gets, for the width of a column. */
  lowest: number;
}
export const PICTURES: Record<CardKind, Pictures> = {
  performer: { usual: 1.5, narrowest: 160, wider: [1 / 1.2, 1 / 2.3], lowest: 0.5 },
  // Covers are wide already, so only one that is much wider than the others takes a second column.
  scene: { usual: 9 / 16, narrowest: 240, wider: [1 / 2.5], lowest: 0.4 },
};
/** Columns that end this close to each other count as equally long, and the next card goes to the first of them. */
const ALIKE = 24;
/** The highest that a picture gets, for the width of a column. */
const HIGHEST = 2.5;
/** How much higher a picture may get to meet a wide one below it. Its sides are cut by as much. */
const STRETCH = 0.12;
/** A wide picture takes fewer columns rather than leave one behind by more than this, for the width of a column. */
const BEHIND = 1.5;
/** So many cards for each column may go before a wide one that waits for columns of the same length. */
const TURNS = 3;

export interface Brick {
  /** The height of the picture for its width. */
  shape: number;
  /** What the card has under its picture. */
  below: number;
}
export interface Place extends Brick {
  index: number;
  column: number;
  span: number;
  top: number;
  /** The height of the picture: its own one, or a little more where that closes a gap. */
  picture: number;
  own: number;
  /** Put there only because no more cards followed. */
  isLast: boolean;
}
export interface Columns {
  count: number;
  width: number;
  gap: number;
  rowGap: number;
}

export const masonryColumns = (room: number, most: number, { narrowest }: Pictures) =>
  Math.max(1, Math.min(most, Math.floor(room / narrowest)));

/** How many columns a picture takes, by its shape. */
export const columnsFor = (shape: number, { wider }: Pictures) => 1 + wider.filter(limit => shape <= limit).length;

export const widthOf = (span: number, { width, gap }: Columns) => span * width + (span - 1) * gap;

/**
 * Puts each card under the shortest column. A wide one goes where the columns next to each other end alike, and the
 * pictures above it make up for what is left, so there are no gaps. Until there is such a place it lets others go first.
 * What was placed `before` stays there: all of it as far as it was `seen`, and the rest while nothing about it changed.
 */
export function placeCards(bricks: Brick[], columns: Columns, pictures: Pictures, before: Place[] = [], seen = 0) {
  const { lowest } = pictures;
  const { count, width, rowGap } = columns;
  const ends = Array<number>(count).fill(0);
  /** The cards at the end of each column whose pictures can still get higher. */
  const open: Place[][] = ends.map(() => []);
  const places: Place[] = [];
  const spare = ({ own, picture }: Place) => own * (1 + STRETCH) - picture;
  const pictureOf = (shape: number, span: number) =>
    Math.min(width * HIGHEST, Math.max(width * lowest, shape * widthOf(span, columns)));

  /** Lets the pictures at the end of a column get higher by so much together. */
  function grow(column: number, by: number) {
    const room = open[column].reduce((sum, place) => sum + spare(place), 0);
    const share = room > 0 ? Math.min(1, by / room) : 0;
    let moved = 0;
    for (const place of open[column]) {
      const more = spare(place) * share;
      place.top += moved;
      place.picture += more;
      moved += more;
    }
  }

  function put(index: number, column: number, span: number, isLast = false, picture?: number) {
    const { shape, below } = bricks[index];
    const own = pictureOf(shape, span);
    const top = Math.max(...ends.slice(column, column + span));
    const place = { index, shape, below, column, span, top, own, picture: picture ?? own, isLast };
    for (let at = column; at < column + span; at++) {
      if (span > 1) {
        grow(at, top - ends[at]);
        open[at] = [];
      } else if (top >= seen) open[at].push(place);
      ends[at] = top + place.picture + below + rowGap;
    }
    places.push(place);
  }

  /** The highest place where so many columns end alike, or can. */
  function findPlace(span: number) {
    const shortest = Math.min(...ends);
    if (span === 1) return { column: ends.findIndex(end => end - shortest <= ALIKE), top: shortest };
    let best: { column: number; top: number; cost: number } | null = null;
    for (let column = 0; column + span <= count; column++) {
      const run = ends.slice(column, column + span);
      const top = Math.max(...run);
      const gaps = run.map(end => top - end);
      const isClosed = gaps.every((gap, at) => gap <= open[column + at].reduce((sum, place) => sum + spare(place), 1));
      const cost = top + gaps.reduce((sum, gap) => sum + gap, 0);
      if (isClosed && (!best || cost < best.cost - 1)) best = { column, top, cost };
    }
    return best;
  }

  /** Answers whether the card has got its place, or waits for a better one. */
  function place(index: number, mustGo: boolean, isLast = false) {
    const { shape } = bricks[index];
    const wanted = Math.min(count, columnsFor(shape, pictures));
    // A panorama in a single column would lose much of its sides.
    const behind = width * BEHIND * (shape < lowest ? 2 : 1);
    for (let span = wanted; span; span--) {
      const found = findPlace(span);
      if (!found && !mustGo && span === wanted) return false;
      if (!found || (span > 1 && found.top - Math.min(...ends) > behind)) continue;
      put(index, found.column, span, isLast);
      return true;
    }
    return false;
  }

  let isSame = true;
  for (const last of before) {
    const brick = bricks[last.index];
    const isAlike = brick.shape === last.shape && brick.below === last.below;
    isSame &&= isAlike && !last.isLast;
    if (isSame || last.top < seen) put(last.index, last.column, last.span, false, isAlike ? last.picture : undefined);
  }
  const placed = new Set(places.map(({ index }) => index));
  let waiting: Array<{ index: number; from: number }> = [];
  bricks.forEach((_, index) => {
    if (placed.has(index)) return;
    waiting.push({ index, from: places.length });
    waiting = waiting.filter(card => !place(card.index, places.length - card.from >= count * TURNS));
  });
  waiting.forEach(({ index }) => place(index, true, true));
  return { places, height: Math.max(...ends) };
}
