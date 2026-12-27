import type { ReactNode } from "react";
import { hasOwnLook, LOOKS, lookOf, ownLook, pickLook, type Look } from "../looks";
import { React } from "../runtime";
import type { Display } from "../settings";

type Box = [x: number, y: number, width: number, height: number];
/** Pictures of their own height, and pictures in rows. */
const COLUMNS: Box[] = [
  [1, 1, 30, 24],
  [1, 27, 30, 32],
  [33, 1, 30, 34],
  [33, 37, 30, 22],
  [65, 1, 30, 18],
  [65, 21, 30, 38],
];
const ROWS: Box[] = [
  [2, 2, 28, 34],
  [34, 2, 28, 34],
  [66, 2, 28, 34],
];

const box = ([x, y, width, height]: Box, opacity: number, radius = 2) => (
  <rect key={[x, y, width].join()} x={x} y={y} width={width} height={height} rx={radius} opacity={opacity} />
);

/** What a card of a look is like, in a few shapes. */
const DRAWINGS: Record<Look["id"], () => ReactNode> = {
  clean: () =>
    COLUMNS.flatMap(([x, y, width, height]) => [
      box([x, y, width, height], 0.3),
      box([x + 3, y + height - 5, 13, 2], 1, 1),
      <circle key={"r" + x + y} cx={x + width - 5} cy={y + height - 5} r={2.6} />,
    ]),
  pictures: () => COLUMNS.map(place => box(place, 0.3)),
  detailed: () =>
    ROWS.flatMap(([x, y, width, height]) => [
      box([x, y, width, height], 0.3),
      box([x, y + height + 4, width - 4, 3], 1, 1),
      box([x, y + height + 10, width - 11, 2], 0.6, 1),
      box([x, y + height + 15, width - 15, 2], 0.6, 1),
    ]),
  stash: () =>
    ROWS.flatMap(([x, y, width, height]) => [
      box([x, y, width, 56], 0.14),
      box([x, y, width, height - 6], 0.3),
      <path key={"r" + x} d={`M${x} ${y}h11l-11 11z`} />,
      box([x + 3, y + 33, 17, 3], 1, 1),
      box([x + 3, y + 39, 12, 2], 0.6, 1),
      <path key={"l" + x} d={`M${x + 3} ${y + 46}h${width - 6}`} stroke="currentColor" opacity={0.4} />,
    ]),
};

interface LooksProps {
  display: Display;
  onPick(display: Display): void;
}

/** Whole looks for the cards, one click each, and the user's own one beside them. */
export function Looks({ display, onPick }: LooksProps) {
  const current = lookOf(display);
  const choice = (name: string, chosen: boolean, drawing: ReactNode, pick: () => Display) => (
    <button
      type="button"
      key={name}
      className="dui-look"
      aria-pressed={chosen}
      onClick={() => !chosen && onPick(pick())}
    >
      <svg viewBox="0 0 96 60" fill="currentColor" aria-hidden="true">
        {drawing}
      </svg>
      {name}
    </button>
  );
  return (
    <div className="dui-looks" role="group" aria-label="Look of the cards">
      {LOOKS.map(look => choice(look.name, look === current, DRAWINGS[look.id](), () => pickLook(display, look)))}
      {hasOwnLook(display) &&
        choice("Yours", !current, <path d="M36 44l3-11 19-19 8 8-19 19z" />, () => ownLook(display))}
    </div>
  );
}
