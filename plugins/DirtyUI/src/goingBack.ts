/** Where a list was when something on the page was clicked. */
interface Spot {
  /** How far down the page was. */
  y: number;
  /** The card that was clicked, or else the first one in view, by its number in the list; -1 without cards. */
  card: number;
  /** Where that card was in the window. */
  top: number;
}

const LIST = ".item-list-container";
const CARD = LIST + " .grid-card";
/** Stash scrolls a list to its top as it opens, and cards near the spot get their final heights only there. */
const SETTLED = 500;
/** A list that has to be read again gets this long. */
const PATIENCE = 10000;
/** So long the list may stay hidden on its way to the spot. */
const HIDDEN = 1000;
const ENDS = ["wheel", "touchstart", "pointerdown", "keydown"];
/** Whether this shows that the user goes on from here, and is not the end of the key press or swipe that went back. */
const goesOn = ({ altKey, metaKey, deltaX = 0, deltaY = 1 }: Partial<WheelEvent>) =>
  !altKey && !metaKey && Math.abs(deltaY) > Math.abs(deltaX);

/** The spots of this visit, by the entry of the browser's history they belong to. */
const spots = new Map<string, Spot>();
let returning: Spot | null = null;

/** While a list is on its way back, styles hide it. */
function setReturning(spot: Spot | null) {
  returning = spot;
  document.documentElement.toggleAttribute("data-dui-returning", Boolean(spot));
}

const entry = () => String(window.history.state?.key);
/** The card that a list on its way back needs, by its number; 0 at any other time. */
export const returningTo = () => Math.max(0, returning?.card || 0);

function keepSpot({ target }: Event) {
  if (!document.querySelector(LIST)) return;
  const clicked = (target as Element).closest?.(CARD);
  const cards = Array.from((clicked || document.querySelector(CARD))?.parentElement?.children || []);
  const card = clicked ? cards.indexOf(clicked) : cards.findIndex(card => card.getBoundingClientRect().bottom > 0);
  const top = card < 0 ? 0 : cards[card].getBoundingClientRect().top;
  if (window.scrollY > 0) spots.set(entry(), { y: window.scrollY, card, top });
  else spots.delete(entry());
}

/** Keeps the page at the spot until the list is there and has settled, or the user scrolls on. */
function goTo(spot: Spot) {
  const started = performance.now();
  let settled = started;
  function stop() {
    if (returning === spot) setReturning(null);
    ENDS.forEach(name => window.removeEventListener(name, onInput, true));
  }
  const onInput = (event: Event) => goesOn(event as WheelEvent) && stop();
  function step() {
    if (returning !== spot) return stop();
    const card = document.querySelector(CARD)?.parentElement?.children[spot.card];
    const before = window.scrollY;
    // Until the card is there, this is as far down as the list goes.
    const y = card ? before + card.getBoundingClientRect().top - spot.top : spot.y;
    if (Math.abs(y - before) >= 1) window.scrollTo({ top: y, behavior: "instant" });
    const now = performance.now();
    const isThere = card ? !card.classList.contains("dui-later") : Math.abs(y - before) < 1;
    if (isThere || now - started > HIDDEN) document.documentElement.removeAttribute("data-dui-returning");
    if (!isThere || window.scrollY !== before) settled = now;
    if (now - settled > SETTLED || now - started > PATIENCE) stop();
    else window.requestAnimationFrame(step);
  }
  ENDS.forEach(name => window.addEventListener(name, onInput, true));
  window.requestAnimationFrame(step);
}

/** Going back to a list shows it where it was left. */
export function startGoingBack() {
  window.addEventListener("click", keepSpot, true);
  // Before Stash hears of it, so that the list is built around the spot from the start.
  window.addEventListener(
    "popstate",
    () => {
      setReturning(spots.get(entry()) || null);
      if (returning) goTo(returning);
    },
    true,
  );
}
