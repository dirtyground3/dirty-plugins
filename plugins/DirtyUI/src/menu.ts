import type { PluginButton } from "./pluginButtons";
import { lines, type Display } from "./settings";
import { copyIcon } from "./twoColours";

/** One entry of Stash's menu bar: what it shows, and the selector that finds it on every page. */
export interface MenuEntry {
  selector: string;
  name: string;
  /** A copy, because the bar draws another theme into the element it has. */
  icon: Element | null;
  /** The Stash button stands before the pages, outside the part whose entries can change places. */
  fixed?: boolean;
  /** Set for a Dirty plugin's button that is not in the bar, so there is no icon to copy. */
  button?: PluginButton;
}

const NEW_BUTTON = '[data-action="new"]';

function attribute(name: string, value: string | null | undefined) {
  return value ? `[${name}=${JSON.stringify(value)}]` : "";
}

/** The part of an entry that stays the same between pages and versions; a title is the last resort. */
function selectorOf(element: Element): string {
  const link = element.getAttribute("href");
  return (
    attribute("data-action", element.getAttribute("data-action")) ||
    (link === "#" ? "" : attribute("href", link)) ||
    (element.id && "#" + CSS.escape(element.id)) ||
    attribute("title", element.getAttribute("title"))
  );
}

function readEntry(item: Element): MenuEntry | null {
  const parts = [item, ...Array.from(item.querySelectorAll("[data-action], a[href], [id], [title]"))];
  // "New" leads to another page on every list, so its action names it rather than its link.
  const selector = item.querySelector(NEW_BUTTON) ? NEW_BUTTON : parts.map(selectorOf).find(Boolean);
  const text = item.textContent?.trim() || "";
  const label = parts.map(part => part.getAttribute("title") || part.getAttribute("aria-label")).find(Boolean) || "";
  // A count is not a name, and a title may end with one: "DirtyMultiscreen (14 scenes)".
  const name = /\p{L}/u.test(text) ? text : label.replace(/ \([^)]*\)$/, "");
  const icon = copyIcon(item.querySelector("svg, img"));
  return selector && name ? { selector, name, icon } : null;
}

function entries(selector: string): MenuEntry[] {
  const found = new Map<string, MenuEntry>();
  document.querySelectorAll(selector).forEach(item => {
    const entry = readEntry(item);
    if (entry && !found.has(entry.selector)) found.set(entry.selector, entry);
  });
  return [...found.values()];
}

/** What the menu bar holds right now, hidden entries and those other plugins added included. */
export function readMenu() {
  const logo = entries(".top-nav .navbar-brand").map(entry => ({ ...entry, fixed: true }));
  const pages = [...logo, ...entries(".top-nav .navbar-collapse > .navbar-nav:first-child > :not(.dui-menu-more)")];
  const buttons = entries(".top-nav .navbar-buttons > :not(.navbar-toggler)");
  // Stash shows this button only where something can be created.
  if (!buttons.some(entry => entry.selector === NEW_BUTTON))
    buttons.unshift({ selector: NEW_BUTTON, name: "New", icon: null });
  return { pages, buttons };
}

/** The parts of the bar, the last one with every button that its Dirty plugin leaves out of it. */
export function withButtons(groups: MenuEntry[][], buttons: PluginButton[]): MenuEntry[][] {
  const listed = new Set(groups.flat().map(entry => entry.selector));
  const missing = buttons
    .filter(({ selector }) => !listed.has(selector))
    .map(button => ({ selector: button.selector, name: button.name, icon: null, button }));
  return groups.map((group, index) => (index === groups.length - 1 ? [...group, ...missing] : group));
}

/** What the menus hide once a plugin shows its button, which it does in both: the one not being edited stays as it was. */
export function shownIn(phone: boolean, selector: string, display: Display): Partial<Display> {
  const without = (hidden: string) => lines(hidden).filter(entry => entry !== selector);
  const [edited, other] = phone
    ? (["menuPhoneHidden", "menuHidden"] as const)
    : (["menuHidden", "menuPhoneHidden"] as const);
  return {
    [edited]: without(display[edited]).join("\n"),
    // Without a menu of their own, phones have the computer's.
    ...(display.menuPhone && { [other]: [...without(display[other]), selector].join("\n") }),
  };
}

/** The entries as the bar shows them: the ordered ones first, then the rest where Stash or a plugin put them. */
export function inOrder(entries: MenuEntry[], order: string[]): MenuEntry[] {
  const place = ({ selector, fixed }: MenuEntry) => {
    const index = order.indexOf(selector);
    return fixed ? -1 : index < 0 ? order.length : index;
  };
  return [...entries].sort((a, b) => place(a) - place(b));
}

/** The order after an entry took another one's place; entries missing right now keep theirs for later. */
export function moveEntry(groups: MenuEntry[][], order: string[], selector: string, target: string): string[] {
  const listed = groups.flatMap(group => {
    const from = group.findIndex(entry => entry.selector === selector);
    const to = group.findIndex(entry => entry.selector === target);
    const next = [...group];
    if (from >= 0 && to >= 0 && !group[from].fixed && !group[to].fixed) next.splice(to, 0, ...next.splice(from, 1));
    return next.filter(entry => !entry.fixed).map(entry => entry.selector);
  });
  return [...listed, ...order.filter(other => !listed.includes(other))];
}

/** Below this width Stash folds all pages into its own menu. */
const WIDE = "(min-width: 1200px)";

/** Marks the entries that wrapped below the bar's first row; the height of that row and of the rest go to the style. */
export function foldEntries(list: HTMLElement, button: HTMLElement) {
  const entries = Array.from(list.children).filter(
    (entry): entry is HTMLElement => entry instanceof HTMLElement && entry !== button && entry.offsetHeight > 0,
  );
  const top = Math.min(...entries.map(entry => entry.offsetTop));
  const row = entries.find(entry => entry.offsetTop === top)?.offsetHeight || 0;
  const below = window.matchMedia(WIDE).matches ? entries.filter(entry => entry.offsetTop >= top + row) : [];
  for (const entry of entries) entry.toggleAttribute("data-dui-below", below.includes(entry));
  list.toggleAttribute("data-dui-folded", below.length > 0);
  if (below.length) {
    const end = Math.max(...below.map(entry => entry.offsetTop + entry.offsetHeight));
    list.style.setProperty("--dui-menu-row", `${row}px`);
    list.style.setProperty("--dui-menu-rest", `${end - top - row}px`);
  }
  return below.length > 0;
}

/** On a narrow page, buttons that would wrap to a second row go into Stash's menu, as they do on a phone. */
export function foldButtons(bar: HTMLElement) {
  bar.removeAttribute("data-dui-crowded");
  const [logo, buttons] = [".navbar-brand", ".navbar-buttons"].map(part => bar.querySelector<HTMLElement>(part));
  if (!logo?.offsetHeight || !buttons || window.matchMedia(WIDE).matches) return;
  bar.toggleAttribute("data-dui-crowded", buttons.offsetTop > logo.offsetTop + logo.offsetHeight / 2);
}
