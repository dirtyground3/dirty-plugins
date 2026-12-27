import type { KeyboardEvent, PointerEvent } from "react";
import { labels } from "@generated/dirtyUI.settings";
import { movePart, stepPart, type Area, type Layout } from "../layout";
import { React } from "../runtime";
import type { DisplayName } from "../settings";

const DROP = "data-drop";
export const partLabel = (name: string) => labels[name as DisplayName] || "Counts";
const partOf = (target: EventTarget | null) => (target as Element | null)?.closest<HTMLElement>("[data-part]");

/** What of these the pointer is on or, when it is on none, the closest one within reach. */
function closest(elements: NodeListOf<HTMLElement>, x: number, y: number, reach: number) {
  let found: HTMLElement | undefined;
  for (const element of Array.from(elements)) {
    const box = element.getBoundingClientRect();
    if (!box.width) continue;
    const away = Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));
    if (away < reach) [found, reach] = [element, away];
    if (!away) break;
  }
  return found;
}

/** The part in this place that the pointer is before, or none when it is past them all. */
function partAfter(area: Element, held: HTMLElement, x: number, y: number) {
  return Array.from(area.querySelectorAll<HTMLElement>("[data-part]")).find(part => {
    const box = part.getBoundingClientRect();
    return part !== held && (y < box.top || (y <= box.bottom && x < box.left + box.width / 2));
  });
}

interface Arrange {
  layout: Layout;
  onLayout(layout: Layout): void;
  /** Tells which part was clicked or moved, or that the click was on none. */
  onPart(part: string): void;
}

/**
 * Lets the parts of the preview's card be clicked, to change them beside it, or dragged. While one is dragged the
 * places fill the whole card, and it moves into the one it is let go over. The arrow keys move a part as well.
 */
export function useArrange(arrange: Arrange | null) {
  const latest = React.useRef(arrange);
  latest.current = arrange;
  const moved = React.useRef<(() => HTMLElement | null) | null>(null);
  // A part moved with the keyboard is built again in its new place, and keeps the focus there.
  React.useEffect(() => {
    const part = moved.current?.();
    moved.current = null;
    if (!part) return;
    part.tabIndex = 0;
    part.focus();
  });
  const stopDrag = React.useRef<(() => void) | null>(null);
  React.useEffect(() => () => stopDrag.current?.(), []);
  if (!arrange) return {};

  function onPointerDown(down: PointerEvent<HTMLElement>) {
    if (down.button) return;
    const cards = down.currentTarget;
    const parts = cards.querySelectorAll<HTMLElement>("[data-part]");
    const held = partOf(down.target) || closest(parts, down.clientX, down.clientY, 24);
    if (!held) return latest.current?.onPart("");
    const name = held.dataset.part!;
    const label = document.createElement("div");
    label.className = "dui-drag-label";
    label.textContent = partLabel(name);
    let marked: Element[] = [];
    let drop: { area: Area; before?: string } | null = null;
    const mark = (...elements: Element[]) => {
      marked.forEach(element => element.removeAttribute(DROP));
      marked = elements;
      marked.forEach(element => element.setAttribute(DROP, ""));
    };
    const onMove = (event: globalThis.PointerEvent) => {
      if (!label.isConnected) {
        if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) return;
        document.body.append(label);
        document.documentElement.classList.add("dui-dragging");
        cards.classList.add("dui-arranging");
        held.classList.add("dui-part-held");
      }
      label.style.transform = `translate(${event.clientX + 14}px, ${event.clientY + 10}px)`;
      // Letting go just beside the card will do as well.
      const area = closest(cards.querySelectorAll<HTMLElement>("[data-area]"), event.clientX, event.clientY, 60);
      const next = area && partAfter(area, held, event.clientX, event.clientY);
      drop = area ? { area: area.dataset.area as Area, before: next?.dataset.part } : null;
      mark(...[area, next].flatMap(element => element || []));
    };
    const stop = () => {
      stopDrag.current = null;
      mark();
      label.remove();
      document.documentElement.classList.remove("dui-dragging");
      cards.classList.remove("dui-arranging");
      held.classList.remove("dui-part-held");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", stop);
    };
    const onUp = () => {
      stop();
      if (drop) latest.current?.onLayout(movePart(latest.current.layout, name, drop.area, drop.before));
      latest.current?.onPart(name);
    };
    stopDrag.current = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", stop);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const offset = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as const)[event.key as "ArrowUp"];
    const name = partOf(event.target)?.dataset.part;
    const card = partOf(event.target)?.closest(".grid-card");
    if (!name || !card || !(offset || event.key === "Enter" || event.key === " ")) return;
    event.preventDefault();
    latest.current?.onPart(name);
    if (!offset) return;
    const shown = Array.from(card.querySelectorAll<HTMLElement>("[data-part]"), part => part.dataset.part!);
    latest.current?.onLayout(stepPart(latest.current.layout, name, offset, shown));
    moved.current = () => card.querySelector<HTMLElement>(`[data-part="${name}"]`);
  }

  return { onPointerDown, onKeyDown };
}
