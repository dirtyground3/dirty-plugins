export const TASK_TABS = [
  ["organization", "File organization"],
  ["tags", "Catalogue"],
  ["encoding", "Encoding"],
  ["backup", "Backup"],
  ["settings", "Settings"],
] as const;
export type TaskTab = (typeof TASK_TABS)[number][0];
type Source = TaskTab | "execution";
type Step = { source: Source; undo(): void; redo(): void };
type Direction = "undo" | "redo";

/** One history per tab, for this visit to the settings page. Only editable fields
 * belong here. Applying a step goes through the original editor's validation and save path. */
export function createTaskHistory() {
  const stacks = new Map<TaskTab, Record<Direction, Step[]>>();
  for (const [tab] of TASK_TABS) stacks.set(tab, { undo: [], redo: [] });
  let typing: { field: Element; step: Step; time: number } | undefined;

  function record<T>(tab: TaskTab, before: T, after: T, apply: (value: T) => void, source: Source = tab) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const { undo, redo } = stacks.get(tab)!;
    const field = typeof document === "undefined" ? null : document.activeElement;
    const now = Date.now();
    const last = undo[undo.length - 1];
    // Merge consecutive keystrokes in one field, but never combine clicks or different controls.
    if (typing && typing.step === last && typing.field === field && last.source === source && now - typing.time < 700) {
      last.redo = () => apply(after);
      typing.time = now;
    } else {
      const step = { source, undo: () => apply(before), redo: () => apply(after) };
      undo.push(step);
      if (undo.length > 50) undo.shift();
      typing = field?.matches?.(
        'input[type="text"], input[type="number"], input[type="time"], input:not([type]), textarea',
      )
        ? { field, step, time: now }
        : undefined;
    }
    redo.length = 0;
  }

  function run(tab: TaskTab, direction: Direction) {
    const stack = stacks.get(tab)!;
    const step = stack[direction].pop();
    if (!step) return false;
    typing = undefined;
    step[direction]();
    stack[direction === "undo" ? "redo" : "undo"].push(step);
    return true;
  }

  // Reloading after a conflict replaces this section's baseline in every affected tab.
  function reset(source: Source) {
    typing = undefined;
    for (const stack of stacks.values()) {
      for (const direction of ["undo", "redo"] as const) {
        stack[direction] = stack[direction].filter(step => step.source !== source);
      }
    }
  }

  return { record, run, reset };
}
export type TaskHistory = ReturnType<typeof createTaskHistory>;
