"use strict";
const assert = require("node:assert/strict"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  vm = require("node:vm");
const { runSource, runtimePath, sourcePath } = require("./plugin_paths");
const { pluginFor } = require("../scripts/build-lib.cjs");
const { createRenderer, element, findAll } = require("./ui_harness");
const { installRegistration } = require("./shared_runtime");
const code = fs.readFileSync(runtimePath("DirtyStats", "dirtyStats.js"), "utf8");
const chartCode = fs.readFileSync(runtimePath("DirtyStats", "assets/dirtyStatsCharts.js"), "utf8");
const manifest = fs.readFileSync(runtimePath("DirtyStats", "dirtyStats.yml"), "utf8");
assert.match(manifest, /javascript:\s*\n\s*- dirtyStats\.js\s*\n\s*css:/);
assert.match(manifest, /assets:\s*\n\s*\/: assets/, "Stash serves the chart file as a plugin asset");
assert(
  !code.includes("sourceMappingURL") && !chartCode.includes("sourceMappingURL"),
  "release bundles carry no source map",
);
// The build's boundary plugin admits only Stats source and these declared packages.
assert.deepEqual(pluginFor("DirtyStats").bundledPackages, ["echarts", "zrender", "tslib"]);
// The pages, ECharts and the world map load only when a Stats page opens. Stash serves assets
// without Cache-Control, so each URL names its file's content: an update never meets a cached copy.
const chunkUrl = file =>
  "/plugin/dirtyStats/assets/" +
  file +
  "?v=" +
  crypto
    .createHash("sha256")
    .update(fs.readFileSync(runtimePath("DirtyStats", "assets/" + file)))
    .digest("hex")
    .slice(0, 12);
const pagesUrl = chunkUrl("dirtyStatsPages.js"),
  chartsUrl = chunkUrl("dirtyStatsCharts.js");
for (const url of [pagesUrl, chartsUrl])
  assert(code.includes('import("' + url + '")'), "the entry imports each file by its content");
const pagesCode = fs.readFileSync(runtimePath("DirtyStats", "assets/dirtyStatsPages.js"), "utf8");
assert(!pagesCode.includes("FeatureCollection"), "the pages take the charts and the map from their own file");
assert(!code.includes("Apache ECharts") && !code.includes("FeatureCollection"), "the entry has no charts or map");
assert(chartCode.includes("DirtyStats bundles parts of Apache ECharts 5.6.0"), "chart file keeps its attribution");
assert(
  chartCode.includes("FeatureCollection") && /export\s*\{[^}]*as charts/.test(chartCode),
  "chart file exports both",
);
// Every series type the views configure must be registered by the modular import.
const registered = fs.readFileSync(sourcePath("DirtyStats", "src/echarts.ts"), "utf8");
const sourceFiles = dir =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => (entry.isDirectory() ? sourceFiles(dir + "/" + entry.name) : [dir + "/" + entry.name]));
const seriesTypes = new Set(
  sourceFiles(sourcePath("DirtyStats", "src"))
    .filter(file => /\.tsx?$/.test(file) && !file.endsWith("echarts.ts"))
    .flatMap(file =>
      [
        ...fs
          .readFileSync(file, "utf8")
          .matchAll(
            /type: *"(line|bar|pie|scatter|effectScatter|radar|map|tree|treemap|graph|gauge|funnel|parallel|sankey|boxplot|candlestick|lines|heatmap|pictorialBar|themeRiver|sunburst|custom)"/g,
          ),
      ].map(match => match[1]),
    ),
);
assert(seriesTypes.size >= 7, "series inventory found");
for (const type of seriesTypes)
  assert(
    new RegExp("\\b" + type[0].toUpperCase() + type.slice(1) + "Chart\\b").test(registered),
    "modular ECharts must register the " + type + " series",
  );
function fixture(fail = {}) {
  const routes = [],
    patches = [],
    listeners = new Map(),
    themes = new Set(),
    errors = [];
  const noop = () => {};
  const React = {
    createElement: element,
    Fragment: "fragment",
    useState: value => [value, noop],
    useEffect: noop,
    useMemo: fn => fn(),
    useRef: value => ({ current: value }),
  };
  const host = {
    React,
    ReactDOM: { createPortal: element },
    GQL: {},
    components: {},
    libraries: { ReactRouterDOM: {} },
    register: {
      route: (path, component) => {
        routes.push({ path, component });
        if (fail.route) throw Error("route registration");
      },
    },
    patch: {
      instead: (name, handler) => {
        patches.push({ name, handler });
        if (fail.patch === name) throw Error("patch registration");
      },
      before: (name, handler) => patches.push({ name, handler }),
    },
  };
  const hub = {
    graphql: async () => ({}),
    getPluginSettings: async () => ({}),
    configurePlugin: async () => ({}),
    createSaveController: () => ({ dispose: noop }),
    native: { ensureComponents: async () => [] },
    react: { StateView: noop, StatisticSelector: noop },
    debugLog: noop,
    theme: {
      defaultKey: "classic",
      currentKey: "classic",
      normalizeKey: key => key,
      ready: Promise.resolve("classic"),
      subscribe: listener => {
        themes.add(listener);
        return () => themes.delete(listener);
      },
    },
  };
  const window = {
    PluginApi: host,
    DirtyPlugins: hub,
    location: { pathname: "/other", search: "" },
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: name => {
      listeners.delete(name);
      if (fail.cleanup) throw Error("cleanup");
    },
    setTimeout,
    clearTimeout,
  };
  const console = { warn: noop, error: (...args) => errors.push(args) };
  installRegistration(window, console);
  const context = vm.createContext({
    window,
    navigator: { userAgent: "Synthetic Stash host" },
    document: { documentElement: { style: {} } },
    console,
    URLSearchParams,
    Intl,
    Event,
    setTimeout,
    clearTimeout,
  });
  return {
    context,
    window,
    host,
    hub,
    routes,
    patches,
    listeners,
    themes,
    errors,
    load: (bundle = code) => vm.runInContext(bundle, context),
  };
}
const f = fixture();
f.load();
assert.equal(f.routes.length, 1);
assert.equal(f.routes[0].path, "/plugins/dirty-stats");
assert.deepEqual(
  f.patches.map(p => p.name),
  ["PerformerList", "SceneList", "App", "MainNavBar.UtilityItems"],
);
assert.equal(f.listeners.size, 1);
assert.equal(f.themes.size, 0, "only the pages follow the theme");
assert.equal(f.window.echarts, undefined, "ECharts stays private to the bundle");
assert.equal(f.window.__dirtyStatsWorld, undefined);
f.load();
assert.equal(f.routes.length, 1, "a reloaded bundle never registers twice");
assert.equal(f.patches.length, 4);
assert.equal(f.listeners.size, 1);
const original = { native: true },
  filter = {};
const list = (index, props) => f.patches[index].handler(props, () => original);
f.window.location.pathname = "/plugins/dirty-stats/quality-efficiency";
assert.equal(list(1, { filter }), original, "native lists stay until the pages have loaded");

// Opening a Stats page loads the pages and the charts together, once, and a failed load can be retried.
async function testOnDemandPages() {
  const f = fixture();
  const renderer = createRenderer();
  Object.assign(f.host.React, renderer.hooks);
  f.hub.react.Button = "button";
  f.hub.captureEnabled = () => false;
  let online = false;
  const imports = [];
  f.context.loadChunk = async url => {
    imports.push(url);
    if (!online) throw new Error("offline");
    return url === pagesUrl
      ? runSource("DirtyStats", "src/pages.tsx", f.context)
      : { charts: { init: () => {}, registerMap: () => {} }, world: { type: "FeatureCollection", features: [] } };
  };
  f.load(code.replaceAll("import(", "loadChunk("));
  const [route] = f.routes;
  const states = [];
  f.hub.react.StateView = props => {
    states.push(props.title);
    return element("state", props, props.actions);
  };
  const render = () => renderer.render(element(route.component, {}));
  render();
  await renderer.flush(render);
  assert.equal(states[0], "Loading DirtyStats…");
  assert.equal(states.at(-1), "DirtyStats did not load");
  const list = (path, index, props) => {
    f.window.location.pathname = path;
    return f.patches[index].handler(props, () => original);
  };
  const statistic = { filter, extraCriteria: { dirtyStats: true } };
  assert.equal(list("/plugins/dirty-stats/ages", 1, { filter }), original, "lists stay native until the pages load");
  assert.equal(f.themes.size, 0);

  online = true;
  imports.length = 0;
  findAll(renderer.tree, node => node.type === "button")[0].props.onClick();
  // The real route needs Stash's router; only the load matters here.
  f.host.libraries.ReactRouterDOM.useLocation = () => ({ pathname: "/plugins/dirty-stats/dashboard", search: "" });
  f.host.libraries.ReactRouterDOM.useHistory = () => ({ replace() {} });
  render();
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  assert.deepEqual(imports, [pagesUrl, chartsUrl]);
  assert.equal(f.themes.size, 1, "the loaded pages follow the theme");

  for (const path of ["/performers", "/scenes", "/plugins/other", "/plugins/dirty-stats"]) {
    assert.equal(list(path, 0, { filter, extraCriteria: {} }), original);
    assert.equal(list(path, 1, { filter }), original);
  }
  const name = (...args) => list(...args).type.name;
  assert.equal(name("/plugins/dirty-stats/quality-efficiency", 1, { filter }), "QualityEfficiencyPage");
  assert.equal(name("/plugins/dirty-stats/performer-ratings", 0, statistic), "PerformerRatingPage");
  assert.equal(name("/plugins/dirty-stats/performer-scene-ratings", 0, statistic), "PerformerSceneRatingsPage");
  assert.equal(list("/plugins/dirty-stats/performer-scene-ratings", 0, { filter, extraCriteria: {} }), original);
}

// A failed registration is logged once and never retried by a reloaded bundle.
for (const failure of [{ route: true }, { patch: "PerformerList" }, { patch: "SceneList" }]) {
  const partial = fixture(failure);
  partial.load();
  assert.equal(partial.errors.length, 1);
  assert.match(String(partial.errors[0][0]), /\[dirtyStats\] registration failed/);
  const count = partial.routes.length;
  partial.load();
  assert.equal(partial.routes.length, count);
  assert.equal(partial.listeners.size, 0);
  assert.equal(partial.themes.size, 0);
}
testOnDemandPages().then(() =>
  console.log(
    "DirtyStats compiled registration, on-demand pages, modular ECharts registrations and duplicate/partial guards passed",
  ),
);
