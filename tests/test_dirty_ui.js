"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { runSource } = require("./plugin_paths");

const React = {
  Fragment: "fragment",
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
};

/** Runs DirtyUI's setup in a page that has `stored` in its local storage; `ready` is the hub's theme answer. */
function start({ stored, ready = new Promise(() => {}), storage } = {}) {
  const classes = new Set();
  const values = new Map(stored ? [["dirtyUITheme", stored]] : []);
  const patches = {};
  const listeners = [];
  const patch = kind => (component, change) => {
    assert.equal(patches[component], undefined);
    patches[component] = { kind, change };
  };
  const PluginApi = { React, libraries: {}, patch: { before: patch("before"), after: patch("after") } };
  const DirtyPlugins = {
    ui: {},
    react: {},
    registerPlugin: (id, setup) => setup(),
    theme: {
      currentKey: "classic",
      normalizeKey: key => (key === "paper" || key === "candy" ? key : "classic"),
      ready,
      subscribe: listener => listeners.push(listener),
    },
  };
  const localStorage = storage || {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const document = {
    documentElement: {
      classList: {
        add: name => classes.add(name),
        get value() {
          return [...classes].join(" ");
        },
      },
    },
  };
  const window = { PluginApi, DirtyPlugins, document, localStorage };
  runSource("DirtyUI", "src/index.tsx", { window, document, localStorage });
  return { classes, values, patches, listeners };
}

test("DirtyUI adds to Stash's parts and keeps what they show", () => {
  // The fake API has no patch.instead, so replacing a part of Stash fails here.
  const { patches } = start();
  const stashItems = "Stash's own buttons";
  const [header] = patches["MainNavBar.UtilityItems"].change({ children: stashItems, other: 1 });
  assert.equal(header.other, 1);
  assert.equal(header.children.props.children.at(-1), stashItems);

  const performers = [
    { id: "1", name: "Ada" },
    { id: "2", name: "Bruno" },
  ];
  const details = "Stash's own details";
  const card = patches["SceneCard.Details"].change({ scene: { performers } }, {}, details);
  const [line, kept] = card.props.children;
  assert.equal(kept, details);
  assert.equal(line.props.performers, performers);
});

test("a page starts with this browser's last theme and remembers the hub's", async () => {
  const page = start({ stored: "paper", ready: Promise.resolve("candy") });
  assert.deepEqual([...page.classes], ["dirty-ui-theme-paper"]);
  await Promise.resolve();
  assert.equal(page.values.get("dirtyUITheme"), "candy");
  page.listeners.forEach(listener => listener("paper"));
  assert.equal(page.values.get("dirtyUITheme"), "paper");
});

test("without a remembered theme or storage the hub's theme decides", async () => {
  assert.equal(start().classes.size, 0);
  const refuse = () => {
    throw new Error("storage is blocked");
  };
  const blocked = start({ storage: { getItem: refuse, setItem: refuse }, ready: Promise.resolve("paper") });
  await Promise.resolve();
  assert.equal(blocked.classes.size, 0);
});
