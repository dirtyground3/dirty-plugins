import type { PaneView } from "../types";

/** How many changes Ctrl+Z can take back. */
const HISTORY_LIMIT = 100;

/**
 * The states Ctrl+Z returns to, newest last, and those Ctrl+Shift+Z or Ctrl+Y returns to after an undo. A new change
 * drops what could be redone.
 */
export function createHistory<T>(limit = HISTORY_LIMIT) {
  const back: T[] = [];
  const forward: T[] = [];
  // Changes in a row with the same key, such as one divider dragged several times, are one step.
  let joining: string | null = null;
  const travel = (from: T[], to: T[], current: (step: T) => T) => {
    joining = null;
    const step = from.pop();
    if (step !== undefined) to.push(current(step));
    return step;
  };
  return {
    /** Keeps `before` as the state Ctrl+Z returns to, unless the last change had the same `join` key. */
    record(before: T, join?: string) {
      if (join !== undefined && join === joining) return;
      joining = join ?? null;
      back.push(before);
      if (back.length > limit) back.shift();
      forward.length = 0;
    },
    /** The state to restore, if any; `current` captures what it replaces, so the step can be redone. */
    undo: (current: (step: T) => T) => travel(back, forward, current),
    redo: (current: (step: T) => T) => travel(forward, back, current),
    clear() {
      back.length = forward.length = 0;
      joining = null;
    },
  };
}

/** Whether two views look the same on a screen playing `itemId`: flips, rotation and crop belong to their item. */
export function sameShownView(first: PaneView, second: PaneView, itemId: string | undefined) {
  const shown = (view: PaneView) => {
    const own = <V extends { itemId: string }>(value: V | undefined) =>
      value && value.itemId === itemId ? value : undefined;
    return JSON.stringify([view.fill, view.loop, own(view.flip), own(view.rotation), own(view.crop)]);
  };
  return shown(first) === shown(second);
}
