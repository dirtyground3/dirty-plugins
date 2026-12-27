import type { MenuEntry } from "./menu";

/** The lists whose sidebar holds filters, each with the query that fills it. */
export const FILTERED_LISTS = {
  Scene: "FindScenes",
  SceneMarker: "FindSceneMarkers",
  Image: "FindImages",
  Gallery: "FindGalleries",
  Group: "FindGroups",
  Performer: "FindPerformers",
  Studio: "FindStudios",
  Tag: "FindTagsForList",
};
/** Stash's names for the texts above its sidebar filters. */
export const FILTER_SECTIONS = [
  ...["studios", "performers", "tags", "rating", "duration", "favourite", "gender", "age", "performer_age"],
  ...["folder", "parent_folder", "hasMarkers", "organized", "duplicated"],
];

const TOOLS = [
  [".search-term-input", "Search"],
  [".saved-filter-dropdown", "Saved filters"],
  [".filter-button", "Edit filter"],
  [".sort-by-select", "Sort"],
  [".page-size-selector", "Cards per page"],
  ["> .list-operations", "Play and more"],
  ['> [class="btn-group"]:not(:has(> .filter-button))', "View"],
  [".zoom-slider-container", "Card size"],
];

export const readTools = (): MenuEntry[] => TOOLS.map(([selector, name]) => ({ selector, name, icon: null }));

export const readSections = (textOf: (id: string) => string): MenuEntry[] => [
  { selector: ".sidebar-saved-filters", name: "Saved filters", icon: null, fixed: true },
  ...FILTER_SECTIONS.map(id => ({ selector: `[data-dui-filter="${id}"]`, name: textOf(id), icon: null })),
];
