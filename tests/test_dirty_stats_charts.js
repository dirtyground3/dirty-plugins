"use strict";
const { runSource } = require("./plugin_paths");
const assert = require("node:assert/strict");
const timers = [];
const window = { setTimeout: callback => timers.push(callback), clearTimeout: id => (timers[id - 1] = null) };
const { fitPositions, mountChart, pinForceLayout } = runSource(
  "DirtyStats",
  "src/domain/charts.ts",
  { window },
  {
    external: ["./echarts"],
    modules: { "./echarts": {} },
  },
);
const calls = [],
  listeners = new Map(),
  ref = { current: null };
const chart = { resize: () => calls.push("resize"), isDisposed: () => false, dispose: () => calls.push("dispose") };
const dependencies = {
  init: () => chart,
  Observer: class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      calls.push("observe");
    }
    disconnect() {
      calls.push("disconnect");
    }
  },
  events: {
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
  },
};
const cleanup = mountChart(
  {
    node: {},
    chartRef: ref,
    configure: () => calls.push("configure"),
    resize: () => calls.push("map geometry"),
    beforeDispose: () => calls.push("save zoom"),
    onError: error => {
      throw error;
    },
  },
  dependencies,
);
assert.equal(ref.current, chart, "export reference points at mounted chart");
listeners.get("resize")();
cleanup();
cleanup();
assert.deepEqual(calls, ["configure", "observe", "resize", "map geometry", "disconnect", "save zoom", "dispose"]);
assert.equal(ref.current, null);
assert.equal(listeners.size, 0);
let error;
mountChart(
  {
    node: {},
    chartRef: ref,
    configure: () => {
      throw Error("invalid option");
    },
    onError: value => {
      error = value;
    },
  },
  dependencies,
);
assert.equal(error.message, "invalid option");
assert.equal(ref.current, null, "partially initialized charts are released after setup failure");
const throwingCleanup = mountChart(
  { node: {}, chartRef: ref, configure() {}, onError() {} },
  {
    ...dependencies,
    init: () => ({
      ...chart,
      dispose() {
        throw Error("native disposal");
      },
    }),
  },
);
assert.throws(throwingCleanup, /native disposal/);
assert.equal(ref.current, null, "a native dispose failure cannot leave a stale export reference");
throwingCleanup();

const plain = value => JSON.parse(JSON.stringify(value));
assert.deepEqual(
  plain(
    fitPositions(
      [
        [-500, 10],
        [1500, 20],
        [500, 30],
      ],
      200,
      100,
    ),
  ),
  [
    [0, 0],
    [200, 50],
    [100, 100],
  ],
  "far-flung nodes fill the chart exactly",
);
assert.deepEqual(plain(fitPositions([[7, 7]], 200, 100)), [[100, 50]], "a single node sits in the middle");

{
  let layout = [
      [0, 0],
      [10, 10],
    ],
    disposed = false;
  const events = {},
    applied = [];
  const graph = {
    isDisposed: () => disposed,
    getWidth: () => 200,
    getHeight: () => 100,
    getModel: () => ({ getSeriesByIndex: () => ({ getData: () => ({ getItemLayout: index => layout[index] }) }) }),
    on: (name, callback) => (events[name] = callback),
    off: name => delete events[name],
  };
  const series = { layout: "force", data: [{ id: "a" }, { id: "b" }] };
  const pin = () => pinForceLayout(graph, series, option => applied.push(option));
  const tick = () => timers.at(-1)();
  pin();
  tick();
  layout = [
    [0, 0],
    [900, 900],
  ];
  tick();
  assert.equal(applied.length, 0, "moving nodes are left to the simulation");
  tick();
  assert.equal(applied[0].series[0].layout, "none", "settled nodes are pinned");
  assert.deepEqual(plain(applied[0].series[0].data), [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 200, y: 100 },
  ]);
  pin();
  for (let check = 1; check <= 15; check++) {
    assert.equal(applied.length, 1, "a drifting graph gets a few seconds");
    layout = [
      [0, 0],
      [900 + check * 50, 900],
    ];
    tick();
  }
  assert.equal(applied.length, 2, "then it is fitted anyway");
  pin();
  events.graphroam();
  assert.equal(timers.at(-1), null, "panning or zooming keeps the user's view");
  pin();
  disposed = true;
  tick();
  assert.equal(applied.length, 2, "a removed chart is not touched");
}
console.log("Stats chart resize, export reference, graph fitting, zoom cleanup and setup failure passed");
