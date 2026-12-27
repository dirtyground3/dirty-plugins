import type { Display } from "./settings";

/** What Stash leaves beside a row of cards, and between two of them. */
export const BESIDE = 30;
export const BETWEEN = 10;
/** Stash measures a row again only once it has changed by more than this. */
const UNNOTICED = 20;
/** The narrowest a card gets for the chosen number of columns; a narrow window shows fewer. */
const NARROWEST = 120;
/** The room of a row by the width Stash gave its cards. Every card of a list asks for the same one. */
const rooms = new Map<number, number>();

/** The room of the last list that was drawn, which the next one most likely has as well. */
let lastRoom = 0;

export const knownRoom = () => lastRoom || null;

/** An `empty` row is measured beside the scroll bar that its cards will bring. */
export function measureRoom(row: HTMLElement | null | undefined, empty: boolean) {
  if (!row) return 0;
  if (empty) row.style.minHeight = "200vh";
  lastRoom = Math.max(0, row.getBoundingClientRect().width - BESIDE);
  if (empty) row.style.minHeight = "";
  return lastRoom;
}

/** The width Stash gives cards of at most `widest` once it has measured their row: as many as it takes to fill it. */
export const fittedWidth = (room: number, widest: number) => room / Math.ceil(room / widest) - BETWEEN;

/** Stash makes a whole number of cards fill a row, which tells the row they are for among those on the page. */
function roomFor(width: number) {
  const known = rooms.get(width);
  if (known !== undefined) return known;
  const rows = Array.from(document.querySelectorAll<HTMLElement>(".item-list-container .row"));
  // A list that is being drawn for the first time is not on the page yet.
  const filled = (room: number) => Math.max(1, Math.round(room / (width + BETWEEN))) * (width + BETWEEN);
  const off = (room: number) => Math.abs(filled(room) - room);
  const [nearest] = [...rows.map(row => row.offsetWidth - BESIDE), lastRoom].sort((a, b) => off(a) - off(b));
  // The cards of a list stay alike: the room is the one that Stash had measured for them.
  const room = off(nearest) <= UNNOTICED ? filled(nearest) : 0;
  // Only while this list is being drawn: another one can have the same width for another row.
  if (!rooms.size) window.setTimeout(() => rooms.clear());
  rooms.set(width, room);
  return room;
}

/** How many cards of a kind the user wants in a row; 0 leaves it to Stash's own size. */
export const columnsOf = (kind: string | undefined, display: Display) =>
  kind === "scene" || kind === "performer" ? Number(display[`${kind}Columns`]) || 0 : 0;

/** A card's width for the chosen columns and space; the cards still fill their row. */
export function cardWidth(width: number, className: string, display: Display) {
  const columns = columnsOf(/^(scene|performer)-card\b/.exec(className)?.[1], display);
  const room = columns && roomFor(width);
  const step = room ? room / Math.max(1, Math.min(columns, Math.floor(room / NARROWEST))) : width + BETWEEN;
  return step - display.cardGap;
}
