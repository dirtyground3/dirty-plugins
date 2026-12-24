"use strict";
const fs = require("node:fs");
const vm = require("node:vm");
const { requireSource, runSource, sourcePath } = require("./plugin_paths");

// Every Stats module in one bundle, so they share state as in the plugin bundle.
// Suites supply a fake chart engine as window.echarts.

/** What src/echarts.ts provides: the suite's fake engine (empty when it draws no chart) and the real world map. */
function chartModule(window) {
  return { charts: window.echarts || {}, world: requireSource("DirtyStats", "vendor/world.js").default };
}

const suiteCss = fs.readFileSync(sourcePath("DirtyPlugins", "dirtyPlugins.css"), "utf8");
/** A --dirty-theme-* role as the hub's stylesheet resolves it for a theme; other themes build on :root. */
function themeRole(theme, property) {
  const values = [":root", ".dirty-ui-theme-" + theme].map(selector => {
    const start = suiteCss.indexOf(selector + " {");
    const block = start < 0 ? "" : suiteCss.slice(start, suiteCss.indexOf("}", start));
    return new RegExp(property + ":\\s*([^;]+);").exec(block)?.[1];
  });
  return values[1] || values[0] || "";
}

const COMPONENTS = [
  "Primitives",
  "Filters",
  "Cards",
  "Origin",
  "Constellation",
  "Growth",
  "Highlights",
  "Missing",
  "Careers",
  "Discover",
  "Skim",
  "Upgrades",
  "PerformerCards",
  "Rewind",
  "Plays",
  "Totals",
  "Ages",
  "Birthdays",
  "Ratings",
  "Scatter",
  "PerformerSceneRatings",
  "Counters",
  "Quality",
  "Studios",
  "StudioTree",
  "Tags",
  "Route",
];
const DASHBOARD = ["Chart", "Cards", "Charts", "Controls", "Filter", "Selection", "Widget", "Page"];
const ENTRY = [
  ...[
    "settings:settings",
    "analytics:domain/analytics",
    "filters:domain/filters",
    "registry:domain/registry",
    "growth:domain/growth",
    "ages:domain/ages",
    "charts:domain/charts",
    "plays:domain/plays",
    "highlights:domain/highlights",
    "missing:domain/missing",
    "careers:domain/careers",
    "discover:domain/discover",
    "skim:domain/skim",
    "upgrades:domain/upgrades",
    "rewind:domain/rewind",
    "dashboardDomain:domain/dashboard",
    "dashboardResources:dashboard/resources",
  ]
    .map(item => item.split(":"))
    .map(([name, path]) => "export * as " + name + ' from "./src/' + path + '";'),
  ...COMPONENTS.map(name => "export * as " + name + ' from "./src/components/' + name + '";'),
  ...DASHBOARD.map(name => "export * as dashboard" + name + ' from "./src/dashboard/' + name + '";'),
  'export { world, installCharts } from "./src/runtime";',
].join("\n");

function prepare(context, currentTheme) {
  const api = context.window.PluginApi,
    hub = context.window.DirtyPlugins;
  hub.react ||= {};
  // The 1.0 hub always provides the full theme API; suites override what they exercise.
  hub.theme = Object.assign(
    {
      defaultKey: "classic",
      currentKey: "classic",
      normalizeKey: key => key,
      ready: Promise.resolve("classic"),
      readRole: (_root, property) => themeRole(currentTheme(), property),
      subscribe: () => () => {},
    },
    hub.theme,
  );
  context.document ||= { documentElement: {} };
  api.libraries ||= {};
  api.libraries.ReactRouterDOM ||= {};
}

/** Evaluates the Stats modules against the context's window. */
function load(context) {
  if (!vm.isContext(context)) vm.createContext(context);
  let modules = null;
  prepare(context, () => modules.settings.statsSettings.visualTheme);
  modules = runSource("DirtyStats", "stats-test-entry.ts", context, { contents: ENTRY });
  // The plugin loads the chart file with its pages; suites install it before rendering.
  modules.installCharts(chartModule(context.window));
  return modules;
}

function dashboardOf(modules) {
  return {
    Component: modules.dashboardPage.DashboardPage,
    Widget: modules.dashboardWidget.DashboardWidget,
    FilterChooser: modules.dashboardFilter.DashboardFilterChooser,
    widgetOptions: modules.dashboardControls.WidgetOptions,
    algorithms: modules.dashboardDomain,
    registry: modules.dashboardDomain.WIDGETS,
    defaults: modules.dashboardDomain.DEFAULT_WIDGETS,
    settings: modules.settings,
  };
}

/** The Stats modules as the plugin wires them, with settings loading started. */
function core(context) {
  const modules = load(context);
  const views = Object.assign({}, ...COMPONENTS.map(name => modules[name]), {
    Dashboard: modules.dashboardPage.DashboardPage,
  });
  const algorithms = {
    ...modules.analytics,
    ...modules.filters,
    ...modules.settings,
    ...modules.growth,
    ...modules.ages,
    initStatsChart: modules.charts.initStatsChart,
  };
  return {
    views,
    algorithms,
    settings: modules.settings,
    analytics: modules.analytics,
    filters: modules.filters,
    registry: modules.registry,
    dashboard: dashboardOf(modules),
    world: modules.world,
    settingsReady: modules.settings.startStatsSettings(),
    getSaveStatus: modules.settings.getSaveStatus,
    getSettingExtra: modules.settings.getStatsSettingExtra,
    setSettingExtra: modules.settings.setStatsSettingExtra,
  };
}

/** Dashboard views and domain helpers evaluated against the context's window. */
function dashboard(context) {
  return dashboardOf(load(context));
}
module.exports = { chartModule, core, dashboard, load };
