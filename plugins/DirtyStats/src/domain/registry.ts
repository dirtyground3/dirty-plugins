import type { StatsDefinition } from "../types";
import { dashboardRoute, route } from "../routes";

const FREE_COUNT = "freeCount";

const statistics: Record<string, Required<StatsDefinition>> = {
  libraryTotals: {
    label: "Default stats",
    route: route + "/totals",
    entity: "scenes",
    group: "libraryTotals",
    size: "large",
    options: {},
    choices: {},
  },
  playActivity: {
    label: "Play activity",
    route: route + "/plays",
    entity: "scenes",
    group: "plays",
    size: "large",
    options: {},
    choices: {},
  },
  highlights: {
    label: "Highlights",
    route: route + "/highlights",
    entity: "scenes",
    group: "plays",
    size: "large",
    options: { period: "month" },
    choices: { period: ["week", "month", "year"] },
  },
  skim: {
    label: "Skim or stay",
    route: route + "/skim",
    entity: "scenes",
    group: "skim",
    size: "medium",
    options: {},
    choices: {},
  },
  upgrades: {
    label: "Upgrade list",
    route: route + "/upgrades",
    entity: "scenes",
    group: "upgrades",
    size: "large",
    options: { include: "all" },
    choices: { include: ["all", "belowFullHd"] },
  },
  missing: {
    label: "What you’re missing",
    route: route + "/missing",
    entity: "scenes",
    group: "missing",
    size: "large",
    options: { cast: "all" },
    choices: { cast: ["all", "women", "men"] },
  },
  careers: {
    label: "Career timeline",
    route: route + "/careers",
    entity: "scenes",
    group: "missing",
    size: "large",
    options: { cast: "all" },
    choices: { cast: ["all", "women", "men"] },
  },
  discover: {
    label: "Discover performers",
    route: route + "/discover",
    entity: "scenes",
    group: "missing",
    size: "large",
    options: { cast: "all" },
    choices: { cast: ["all", "women", "men"] },
  },
  origin: {
    label: "Performer origin",
    route,
    entity: "performers",
    group: "performers",
    size: "medium",
    options: { showNumbers: false },
    choices: { showNumbers: [false, true] },
  },
  growth: {
    label: "Content growth",
    route: route + "/scenes",
    entity: "scenes",
    group: "growth",
    size: "large",
    options: { dateBasis: "created_at", grouping: "month", showCapacity: true, showForecast: false },
    choices: {
      dateBasis: ["created_at", "mod_time", "scene_date"],
      grouping: ["day", "month", "year"],
      showCapacity: [false, true],
      showForecast: [false, true],
    },
  },
  ages: {
    label: "Age at scene",
    route: route + "/ages",
    entity: "scenes",
    group: "cast",
    size: "medium",
    options: { showSceneCount: true, showModeAge: true, showMedianAge: false, showAverageAge: false },
    choices: {
      showSceneCount: [false, true],
      showModeAge: [false, true],
      showMedianAge: [false, true],
      showAverageAge: [false, true],
    },
  },
  ratings: {
    label: "Scene ratings",
    route: route + "/ratings",
    entity: "scenes",
    group: "scenes",
    size: "medium",
    options: { rounding: 0.5 },
    choices: { rounding: [0, 0.5, 1] },
  },
  performerRatings: {
    label: "Performer ratings",
    route: route + "/performer-ratings",
    entity: "performers",
    group: "performers",
    size: "medium",
    options: { rounding: 0.5 },
    choices: { rounding: [0, 0.5, 1] },
  },
  performerScatter: {
    label: "Rating vs scenes",
    route: route + "/performer-scatter",
    entity: "performers",
    group: "performers",
    size: "medium",
    options: { minRating: 9, maxScenes: 10 },
    choices: { minRating: [0, 5, 6, 7, 8, 9], maxScenes: [0, 5, 10, 20, 50, 100] },
  },
  performerSceneRatings: {
    label: "Performer vs scene rating",
    route: route + "/performer-scene-ratings",
    entity: "performers",
    group: "performerSceneRatings",
    size: "medium",
    options: {},
    choices: {},
  },
  performerCards: {
    label: "Performer cards",
    route: route + "/performer-cards",
    entity: "performers",
    group: "performerCards",
    size: "large",
    options: { cardCount: 8 },
    choices: { cardCount: FREE_COUNT },
  },
  countRating: {
    label: "Count vs rating",
    route: route + "/count-rating",
    entity: "scenes",
    group: "scenes",
    size: "medium",
    options: { metric: "play_count" },
    choices: { metric: ["play_count", "o_counter"] },
  },
  qualityEfficiency: {
    label: "Quality efficiency",
    route: route + "/quality-efficiency",
    entity: "scenes",
    group: "scenes",
    size: "medium",
    options: {},
    choices: {},
  },
  studios: {
    label: "Studio value map",
    route: route + "/studios",
    entity: "scenes",
    group: "scenes",
    size: "medium",
    options: { minScenes: 1 },
    choices: { minScenes: [1, 2, 5, 10, 20] },
  },
  studioTree: {
    label: "Scenes per studio",
    route: route + "/studio-tree",
    entity: "scenes",
    group: "studioTree",
    size: "medium",
    options: {},
    choices: {},
  },
  tags: {
    label: "Tag DNA",
    route: route + "/tags",
    entity: "scenes",
    group: "tags",
    size: "medium",
    options: { view: "treemap", metric: "rating", maxTags: 50 },
    choices: {
      view: ["treemap", "bars", "clusters"],
      metric: ["rating", "play_count"],
      maxTags: [0, 25, 50, 100, 200],
    },
  },
  constellation: {
    label: "Cast constellation",
    route: route + "/constellation",
    entity: "scenes",
    group: "cast",
    size: "large",
    options: { maxPerformers: 100, minShared: 1 },
    choices: { maxPerformers: [0, 50, 100, 200, 500, 1000], minShared: [1, 2, 3, 5, 10] },
  },
  birthdays: {
    label: "Performer birthdays",
    route: route + "/birthdays",
    entity: "performers",
    group: "performers",
    size: "medium",
    options: { upcomingCount: 6 },
    choices: { upcomingCount: [3, 6, 12] },
  },
};

export const widgetOrder = Object.keys(statistics);
/** Widgets without a summary above their content, so it cannot be hidden. */
export const headerless = ["libraryTotals", "highlights", "missing", "discover"];
/** Widgets that always cover the whole library. */
export const unfiltered = ["libraryTotals", "missing", "careers", "discover"];

widgetOrder.forEach(name => {
  statistics[name].options.showHeader = true;
  statistics[name].choices.showHeader = [false, true];
});

export const widgets = Object.assign({}, statistics);

export const entries: Record<string, StatsDefinition> = Object.assign({}, statistics, {
  dashboard: { label: "Dashboard", route: dashboardRoute },
});

export const statisticOrder = ["dashboard"].concat(widgetOrder);
