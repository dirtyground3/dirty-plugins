import { shownDisplay } from "./display";
import { usesBox } from "./settings";

const HOLD_MS = 400;
/** A pointer that moves this many pixels scrolls or drags. */
const STILL = 8;
const ENDS = ["pointerup", "pointercancel", "dragstart", "scroll"];

/**
 * Selected cards that are marked without a box have none to click either: holding a card selects it, and Stash
 * takes it from there, with a click for every other card. Stash's own box, which stays hidden, does the selecting.
 */
export function startHolding() {
  let timer = 0;
  let start = { x: 0, y: 0 };
  /** The card was selected by this press, so letting go must not open its page. */
  let held = false;
  const onMove = (event: PointerEvent) => {
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > STILL) stop();
  };
  const stop = () => {
    window.clearTimeout(timer);
    document.removeEventListener("pointermove", onMove, true);
    ENDS.forEach(name => document.removeEventListener(name, stop, true));
  };
  document.addEventListener(
    "pointerdown",
    event => {
      stop();
      held = false;
      const target = event.target as Element;
      if (event.button || !event.isPrimary || usesBox(shownDisplay())) return;
      if (target.closest("input, .dui-preview")) return;
      const box = target.closest(".grid-card")?.querySelector<HTMLInputElement>(".card-check");
      if (!box || box.checked) return;
      start = { x: event.clientX, y: event.clientY };
      timer = window.setTimeout(() => {
        stop();
        held = true;
        box.click();
      }, HOLD_MS);
      document.addEventListener("pointermove", onMove, true);
      ENDS.forEach(name => document.addEventListener(name, stop, true));
    },
    true,
  );
  const ignore = (event: MouseEvent) => {
    // The box's own click and those of the keyboard have no count.
    if (!held || (event.type === "click" && !event.detail)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener("click", ignore, true);
  // A held finger would open the menu of a link.
  document.addEventListener("contextmenu", ignore, true);
}
