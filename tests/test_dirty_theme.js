"use strict";

const assert = require("node:assert/strict");
const vm = require("node:vm");

const noop = () => {};

/** The hub in a page of its own, with these settings stored. */
function start(saved) {
  const classes = new Set();
  const requests = [];
  const revisions = { dirtyPlugins: 0, dirtyStats: 1 };
  const fetch = (_url, options) => {
    const args = JSON.parse(options.body).variables.args;
    requests.push(args);
    let output;
    if (args.mode === "getAllSettings") {
      output = { settings: saved, pluginRevisions: revisions };
    } else if (args.mode === "setSettings") {
      saved[args.pluginId] = args.settings;
      output = { revision: ++revisions[args.pluginId] };
    } else if (args.mode === "backupDatabase") {
      output = { path: "backup.sqlite3" };
    } else {
      throw new Error(`Unexpected operation: ${args.mode}`);
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ data: { runPluginOperation: JSON.stringify(output) } }),
    });
  };
  const React = {
    createElement: noop,
    useRef: noop,
    useEffect: noop,
    useState: noop,
    useMemo: noop,
    useCallback: noop,
  };
  const window = {
    PluginApi: {
      React,
      libraries: { ReactRouterDOM: { Link: "a" } },
      patch: { instead: noop },
      register: { route: noop },
      components: {},
      utils: {},
    },
    addEventListener: noop,
    location: { pathname: "/plugins/dirty-plugins" },
  };
  const document = {
    currentScript: null,
    addEventListener: noop,
    documentElement: { classList: { add: key => classes.add(key), remove: key => classes.delete(key) } },
  };
  vm.runInNewContext(require("./load_plugin_scripts").sourceFor("DirtyPlugins"), {
    window,
    document,
    fetch,
    console: { info: noop, warn: noop, error: noop },
    URLSearchParams,
  });
  return { hub: window.DirtyPlugins, classes, requests };
}

(async () => {
  // A new user starts with De Stijl Dark. Who chose Midnight keeps it, and a name nobody knows is not a choice.
  for (const [stored, shown] of [
    [{}, "destijl-dark"],
    [{ dirtyPlugins: { visualTheme: "classic" } }, "classic"],
    [{ dirtyPlugins: { visualTheme: "formal" } }, "destijl-dark"],
  ]) {
    const { hub, classes, requests } = start(stored);
    await hub.theme.ready;
    assert.deepEqual([hub.theme.currentKey, ...classes], [shown, "dirty-ui-theme-" + shown]);
    assert(!requests.some(item => item.mode === "setSettings"), "showing a theme stores nothing");
  }

  const saved = { dirtyPlugins: { visualTheme: "arcade" }, dirtyStats: { visualTheme: "candy" } };
  const { hub, classes, requests } = start(saved);
  await hub.theme.ready;
  assert.equal(hub.theme.currentKey, "arcade", "the stored suite theme applies without a write");
  assert(classes.has("dirty-ui-theme-arcade"));
  assert.equal(requests.filter(item => item.mode === "setSettings").length, 0);
  assert(!requests.some(item => item.pluginId === "dirtyStats"), "the pre-1.0 Stats theme key is no longer read");

  const observed = [];
  const unsubscribe = hub.theme.subscribe(key => observed.push(key));
  await hub.configurePlugin("dirtyPlugins", { visualTheme: "paper" });
  assert.equal(hub.theme.currentKey, "paper");
  assert(classes.has("dirty-ui-theme-paper"));
  assert(!classes.has("dirty-ui-theme-arcade"));
  assert.deepEqual(observed, ["paper"]);
  assert.equal(saved.dirtyPlugins.visualTheme, "paper");
  await hub.configurePlugin("dirtyPlugins", { visualTheme: "destijl" });
  assert.equal(hub.theme.currentKey, "destijl");
  assert(classes.has("dirty-ui-theme-destijl"));
  assert(!classes.has("dirty-ui-theme-paper"));
  assert.equal(saved.dirtyPlugins.visualTheme, "destijl", "De Stijl is stored for the next load");
  assert.deepEqual(observed, ["paper", "destijl"]);
  await hub.configurePlugin("dirtyPlugins", { visualTheme: "destijl-dark" });
  assert.equal(hub.theme.currentKey, "destijl-dark");
  assert(classes.has("dirty-ui-theme-destijl-dark"));
  assert(!classes.has("dirty-ui-theme-destijl"), "the dark variant replaces the light variant");
  assert.equal(saved.dirtyPlugins.visualTheme, "destijl-dark", "the dark variant is stored for the next load");
  await hub.configurePlugin("dirtyPlugins", { visualTheme: "stockstash" });
  assert.equal(hub.theme.currentKey, "stockstash");
  assert(classes.has("dirty-ui-theme-stockstash"));
  assert(!classes.has("dirty-ui-theme-destijl-dark"));
  assert.equal(saved.dirtyPlugins.visualTheme, "stockstash", "StockStash is stored for the next load");
  await hub.configurePlugin("dirtyPlugins", { visualTheme: "classic" });
  assert(!classes.has("dirty-ui-theme-stockstash"), "switching away removes the StockStash overrides");
  assert(!classes.has("dirty-ui-theme-destijl"), "switching away removes all De Stijl overrides");
  assert(!classes.has("dirty-ui-theme-destijl-dark"));
  unsubscribe();

  const backup = await hub.runPluginOperation("dirtyPlugins", { mode: "backupDatabase" });
  assert.equal(backup.path, "backup.sqlite3");
  assert(requests.some(item => item.mode === "backupDatabase"));
  console.log("Dirty Plugins suite theme and backup routing passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
