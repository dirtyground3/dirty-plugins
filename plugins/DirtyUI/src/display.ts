import { remember, remembered } from "./remembered";
import { hub, PLUGIN_ID, PluginApi, React } from "./runtime";
import { displayFrom, lines, stashRating, type Display } from "./settings";

const KEY = "dirtyUIDisplay";
/** The bar and the sidebar of a page's list. The same ones in a dialog serve to pick something and stay whole. */
const TOOLBAR = '.filtered-list-toolbar:not([role="dialog"] *)';
const SIDEBAR = '.sidebar:not([role="dialog"] *)';
/** Below this width Stash folds the menu into its own, and phones can have other entries in it. */
const PHONE = "@media (max-width: 1199.98px)";
const COMPUTER = "@media (min-width: 1200px)";
let shown = displayFrom(null);
let shownText = "";
const listeners = new Set<(values: Display) => void>();
const arrangement = document.createElement("style");

/**
 * Entries of a bar are hidden and ordered by style as well, so those that another plugin adds later are
 * covered too. Orders are below zero, so an entry without a place of its own comes after them.
 */
function arrange(find: (entry: string) => string, hidden: string, order: string) {
  const ordered = lines(order);
  return [
    ...lines(hidden).map(entry => `${find(entry)} { display: none !important; }`),
    ...ordered.map((entry, index) => `${find(entry)} { order: ${index - ordered.length}; }`),
  ];
}

/** Stash draws every favourite as a heart of 512 by 512; another icon takes its shape and is fitted in there. */
function favoriteIcon(name: string) {
  const icon = PluginApi.libraries.FontAwesomeSolid?.[name] as { icon?: unknown[] } | undefined;
  const [width, height, , , shape] = (icon?.icon || []) as [number, number, unknown, unknown, unknown];
  if (name === "faHeart" || typeof shape !== "string") return [];
  const scale = Math.min(1, 512 / width);
  const [left, top] = [width, height].map(size => (512 - size * scale) / 2);
  return [
    `:is(.grid-card, .name-icons) :is(.favorite-button, .dui-favorite) path { d: path("${shape}"); transform: translate(${left}px, ${top}px) scale(${scale}); }`,
  ];
}

/**
 * Shows these settings on the open page. display.css reads them from one attribute, and numbers from
 * properties such as --dui-cardGap, so Stash's cards and bars change their look without being built again.
 */
export function showDisplay(values: Display) {
  const text = JSON.stringify(values);
  // The stored settings are nearly always the ones shown already; then no card has to be built again.
  if (text === shownText) return;
  shownText = text;
  shown = values;
  const { menuHidden, menuOrder, menuPhoneHidden, menuPhoneOrder, filterToolHidden, filterToolOrder, ...rest } = values;
  // Only the settings read the look that waits to be shown again.
  const { filterSectionHidden, filterSectionOrder, cardOwnLook, sceneLayout, performerLayout, ...others } = rest;
  const { sceneHoverLayout, performerHoverLayout, sceneRatingField, performerRatingField, ...looks } = others;
  const menu = (hidden: string, order: string) =>
    arrange(entry => `.top-nav :is(.navbar-nav > *, .navbar-brand):is(${entry}, :has(${entry}))`, hidden, order);
  const only = (media: string, rules: string[]) => (rules.length ? [media + " {", ...rules, "}"] : []);
  arrangement.textContent = [
    ...(values.menuPhone
      ? [...only(COMPUTER, menu(menuHidden, menuOrder)), ...only(PHONE, menu(menuPhoneHidden, menuPhoneOrder))]
      : menu(menuHidden, menuOrder)),
    // Stash joins two of the tools in one group, which would move as one.
    ...(filterToolOrder ? [`${TOOLBAR} > .btn-group:has(> .filter-button) { display: contents; }`] : []),
    ...arrange(entry => `${TOOLBAR} ${entry}`, filterToolHidden, filterToolOrder),
    ...arrange(entry => `${SIDEBAR} ${entry}`, filterSectionHidden, filterSectionOrder),
    ...favoriteIcon(values.cardFavoriteIcon),
  ].join("\n");
  if (!arrangement.isConnected) document.head.append(arrangement);
  const root = document.documentElement;
  // A colour of the user's own is a property too.
  const isProperty = ([name, value]: [string, unknown]) => typeof value === "number" || name === "cardTitleCustom";
  Object.entries(looks)
    .filter(isProperty)
    .forEach(([name, value]) => root.style.setProperty("--dui-" + name, String(value)));
  root.dataset.dui = [
    ...Object.entries(looks).filter(entry => !isProperty(entry)),
    ["filterTools", filterToolOrder ? "own" : "stash"],
    ["sceneRatingBy", stashRating(values, "scene") ? "stash" : "own"],
    ["performerRatingBy", stashRating(values, "performer") ? "stash" : "own"],
  ]
    .map(([name, value]) => name + ":" + value)
    .join(" ");
  listeners.forEach(listener => listener(values));
  remember(KEY, text);
}

/** Starts with this browser's last settings and takes over the stored ones when the hub has them. */
export function startDisplay() {
  showDisplay(displayFrom(remembered(KEY)));
  hub.getPluginSettings(PLUGIN_ID).then(
    stored => showDisplay(displayFrom(stored)),
    error => console.error("DirtyUI could not read its settings", error),
  );
}

export const shownDisplay = () => shown;

export function useDisplay(): Display {
  const [values, setValues] = React.useState(shown);
  React.useEffect(() => {
    setValues(shown);
    listeners.add(setValues);
    return () => {
      listeners.delete(setValues);
    };
  }, []);
  return values;
}
