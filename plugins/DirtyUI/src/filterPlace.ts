/** The bar above the list of a list page; a list inside another page keeps its bar, and so does one in a dialog. */
export const PAGE_FILTERS = '.main > .item-list-container .filtered-list-toolbar:not([role="dialog"] *)';
const PLACED = "data-dui-filters";
const PAGES = ".navbar-brand, .navbar-collapse > .navbar-nav:first-child > :not([data-dui-below])";
/** Between the bar and the entries beside it. */
const SPACE = 16;
/** The least room for a bar that is swiped. */
const SWIPED = 160;

const sizeOf = (element: Element) => element.getBoundingClientRect();

export function leaveMenuBar() {
  document.documentElement.removeAttribute(PLACED);
}

/**
 * Puts the filter bar over the free part of the menu bar. Where it does not fit it stays above the list or, on a
 * `phone`, is swiped sideways. It stays where Stash made it in the page: filters.css only shows it in another place.
 */
export function placeFilters(menu: HTMLElement, filters: HTMLElement, centred: boolean, phone = false) {
  const root = document.documentElement;
  const bar = sizeOf(menu);
  // The narrowest windows have their menu bar at the bottom.
  const edge = bar.top > 0 ? "bottom" : "top";
  // A folded menu opens above or below the row with the buttons.
  const beside = Array.from(menu.querySelectorAll(phone ? ".navbar-brand" : PAGES), sizeOf);
  const pages = beside.filter(({ width }) => width > 0);
  const buttons = menu.querySelector(".navbar-buttons");
  const row = buttons ? sizeOf(buttons) : bar;
  const height = phone ? row.height + 2 * Math.abs(row[edge] - bar[edge]) : bar.height;
  const start = Math.max(bar.left, ...pages.map(({ right }) => right)) + (phone ? SPACE / 2 : SPACE);
  const end = (buttons ? row.left : bar.right) - (phone ? SPACE / 2 : SPACE);
  const search = filters.querySelector(".search-term-input");
  /** The width that leaves for the search field, the only part that gives way, or nothing where the rest does not fit. */
  const put = (left: number, right: number) => {
    filters.style.setProperty("--dui-filters-left", `${left}px`);
    filters.style.setProperty("--dui-filters-right", `${bar.right - right}px`);
    filters.style.setProperty("--dui-filters-height", `${height}px`);
    const parts = Array.from(filters.children, sizeOf).filter(({ width }) => width > 0);
    const fits = parts.every(part => part.left >= left - 1 && part.right <= right + 1);
    return fits ? (search ? sizeOf(search).width : 0) : null;
  };
  const swiped = filters.scrollLeft;
  root.setAttribute(PLACED, edge);
  const widest = end <= start ? null : put(start, end);
  if (widest === null) {
    if (!phone || end - start < SWIPED) return leaveMenuBar();
    root.setAttribute(PLACED, edge + " swiped");
    // Measuring it whole brought it back to its start.
    filters.scrollLeft = swiped;
    return;
  }
  // In the middle of the window, like above the list, unless the search field would have to give way for that.
  const side = Math.max(start - bar.left, bar.right - end);
  const middle = centred && side * 2 < bar.width ? put(bar.left + side, bar.right - side) : null;
  if (middle === null || middle < widest - 1) put(start, end);
}
