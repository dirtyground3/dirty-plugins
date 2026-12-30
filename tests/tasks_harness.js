"use strict";

const vm = require("node:vm");
const { runEntry } = require("./load_plugin_scripts");
const { createRenderer, findAll, text } = require("./ui_harness");
const copy = value => JSON.parse(JSON.stringify(value));

/** Finds a node of the rendered tree by a selector of tags, IDs, classes and attributes, with " " and ">". */
function matchSelector(tree, selector) {
  const parts = selector
    .replace(/\s*>\s*/g, " >")
    .split(" ")
    .map(part => ({ direct: part[0] === ">", tests: part.match(/[#.]?[\w-]+/g) }));
  const matches = ({ type, props }, { tests }) =>
    tests.every(test =>
      test[0] === "#"
        ? props?.id === test.slice(1)
        : test[0] === "."
          ? (props?.className || "").split(" ").includes(test.slice(1))
          : type === test,
    );
  const above = (parents, index) => {
    if (index < 0) return true;
    const candidates = parts[index + 1].direct ? parents.slice(-1) : parents;
    return candidates.some(
      node => matches(node, parts[index]) && above(parents.slice(0, parents.indexOf(node)), index - 1),
    );
  };
  function visit(node, parents) {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = visit(child, parents);
        if (found) return found;
      }
      return undefined;
    }
    if (!node || typeof node !== "object") return undefined;
    if (matches(node, parts.at(-1)) && above(parents, parts.length - 2))
      return { node, hidden: [...parents, node].some(item => item.props?.hidden) };
    return visit(node.children, typeof node.type === "string" ? [...parents, node] : parents);
  }
  return visit(tree, []);
}

// Host React owns element creation and hook state. Shared save/job behavior is
// real staged hub code; only Stash transport, controls, clock and media are fake.
function createTasksHarness(options = {}) {
  let panel,
    appPatch,
    now = 0,
    nextTimer = 0;
  let jobs = 0;
  let settings = copy(options.settings || { rules: [] });
  let execution = copy(options.execution || { move: "manual", rename: "manual", tags: "manual" });
  let backup = copy(options.backup || {});
  const backupWrites = [];
  let preview = options.preview || null,
    run = options.run || null;
  let event = null;
  const timers = new Map(),
    calls = [],
    queries = [],
    writes = [],
    dirty = [];
  const folderPickers = [];
  const notifications = [],
    registrations = [],
    patches = [];
  const listeners = new Map();
  const renderer = createRenderer({
    host(node) {
      // Field and StateView render their action slots.
      if (node.type === "Field") return [node.props.action];
      if (node.type === "Dialog") return [node.props.backdrop];
      if (/^(dirty-ui-dialog )?dirty-tasks-guide/.test(node.props.className) && node.props.ref)
        node.props.ref.current ||= { style: { setProperty() {} }, dataset: {}, offsetWidth: 300, offsetHeight: 120 };
      if (node.type === "StateView") return [node.props.actions];
    },
  });
  const React = {
    ...renderer.hooks,
    Fragment: Symbol("Stash React.Fragment"),
    createElement(type, props, ...children) {
      return { type, props: { ...props, children }, children };
    },
  };
  const schedule = (fn, delay, interval) => {
    const id = ++nextTimer;
    timers.set(id, { fn, at: now + delay, interval });
    return id;
  };
  const clock = {
    setTimeout: (fn, delay) => schedule(fn, delay),
    clearTimeout: id => timers.delete(id),
    setInterval: (fn, delay) => schedule(fn, delay, delay),
    clearInterval: id => timers.delete(id),
  };
  const ui = Object.fromEntries(
    [
      "SettingsSection",
      "SettingsToggle",
      "Badge",
      "Button",
      "Field",
      "SceneFilterEditor",
      "StateView",
      "Pagination",
      "SaveStatus",
      "Dialog",
      "ActionMenu",
      "Metric",
      "IconButton",
    ].map(name => [name, name]),
  );
  const hub = {
    react: ui,
    notifyConfigurationChanged() {},
    captureEnabled: () => Boolean(options.capture),
    captureUrl: to => (options.capture ? to + (to.includes("?") ? "&" : "?") + "docsCapture=1" : to),
    ui: { notify: message => notifications.push(message), pickFolder: options => folderPickers.push(options) },
    registerSettingsPanel(id, component) {
      registrations.push(id);
      panel = component;
      options.register?.(id, component);
    },
    graphql: async query => (
      queries.push(query),
      {
        configuration: { general: { stashes: [], stashBoxes: [] } },
        findScenes: {
          count: 1,
          filesize: 100e6,
          scenes: [
            { files: [{ size: 100e6, duration: 100, width: 1920, height: 1080, bit_rate: 50e6, frame_rate: 30 }] },
          ],
        },
      }
    ),
    runPluginOperation: async (id, args) => {
      if (id !== "dirtyTasks") throw Error("Unexpected plugin ID");
      if (args.mode === "getTaskSettings") {
        if (options.loadSettings) await options.loadSettings(args.section);
        return {
          settings: copy(
            args.section === "organization"
              ? options.organization || {}
              : args.section === "execution"
                ? execution
                : args.section === "backup"
                  ? backup
                  : settings,
          ),
          revision: writes.length,
        };
      }
      if (args.mode === "saveTaskSettings") {
        if (args.section === "execution") {
          writes.push(copy(args.settings));
          if (options.saveExecution) await options.saveExecution(args.settings);
          execution = copy(args.settings);
          return { revision: writes.length };
        }
        if (args.section === "organization") {
          writes.push(copy(args.settings));
          return { revision: writes.length };
        }
        if (args.section === "backup") {
          backupWrites.push(copy(args.settings));
          backup = { ...backup, ...copy(args.settings) };
          return { revision: backupWrites.length };
        }
        if (args.section !== "encoding") throw Error("Unexpected settings section");
        writes.push(copy(args.settings));
        if (options.save) await options.save(args.settings);
        settings = copy(args.settings);
        return { revision: writes.length };
      }
      if (args.mode === "migrationStatus") return options.migration ? copy(options.migration) : {};
      calls.push(copy(args));
      if (options.operation) {
        const value = await options.operation(args);
        if (value !== undefined) return value;
      }
      switch (args.mode) {
        case "ruleSummary":
          return {
            rules: args.settings[args.action + "Rules"].map(() => ({ count: 0, example: null })),
            total: 0,
            unmatched: 0,
          };
        case "backupStatus":
          return { path: "D:/Backups", folder: { count: 2, time: 1767225600, size: 2097152 } };
        case "organizationRecoveryStatus":
          return { required: false };
        case "listRuns":
          return run ? [run] : [];
        case "latestPreview":
          return preview;
        case "getPreview":
          return preview;
        case "getRun":
          return run;
        case "preview":
          return preview;
        case "startRun":
          preview = null;
          return run;
        case "startRepair":
          return run;
        case "cancelPreview":
          preview = { ...preview, cancelRequested: true };
          return { requested: true };
        case "discardPreview":
          preview = null;
          return {};
        case "capabilities":
          return { encoders: { h264: ["cpu", "nvenc"], hevc: ["cpu", "nvenc"] } };
        default:
          return {};
      }
    },
  };
  const window = {
    ...clock,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(event) {
      for (const listener of listeners.get(event.type) || []) listener(event);
      return true;
    },
    location: { search: options.search || (options.capture ? "?docsCapture=1" : "") },
    DirtyPlugins: hub,
    PluginApi: {
      React,
      libraries: {},
      GQL: { useJobsSubscribeSubscription: () => ({ data: { jobsSubscribe: event } }) },
      patch: {
        after(name, callback) {
          patches.push(name);
          appPatch = callback;
          options.patch?.(name, callback);
        },
      },
    },
  };
  window.requestAnimationFrame = fn => schedule(fn, 16);
  window.cancelAnimationFrame = id => timers.delete(id);
  // The page's elements, read from the rendered tree and clicked through their own handlers.
  const elements = new Map();
  const clicked = [];
  const document = {
    documentElement: { clientWidth: 1000, clientHeight: 800 },
    querySelector(selector) {
      const current = () => matchSelector(renderer.tree, selector);
      if (!current()) return null;
      if (!elements.has(selector)) {
        const pressed = new Set();
        elements.set(selector, {
          tagName: current().node.type.toUpperCase?.(),
          parentElement: { open: false },
          get isConnected() {
            return Boolean(current());
          },
          getAttribute: name => (current()?.node.props[name] == null ? null : String(current().node.props[name])),
          getClientRects: () => (current() && !current().hidden ? [{}] : []),
          getBoundingClientRect: () => ({ left: 100, top: 200, bottom: 240, width: 200, height: 40 }),
          addEventListener: (type, listener) => pressed.add(listener),
          removeEventListener: (type, listener) => pressed.delete(listener),
          click() {
            clicked.push(selector);
            const { onClick } = current().node.props;
            for (const listener of [...pressed]) listener();
            // The browser opens and closes a details element by itself.
            if (this.tagName === "SUMMARY") this.parentElement.open = !this.parentElement.open;
            else onClick();
          },
        });
      }
      return elements.get(selector);
    },
  };
  // The browser's Event, as far as the panel uses it.
  class Event {
    constructor(type) {
      this.type = type;
    }
  }
  const context = vm.createContext({ window, document, Event, URLSearchParams, ...clock, console });
  const errors = [];
  require("./shared_runtime").installRegistration(window, { error: (...args) => errors.push(args) });
  hub.createSaveController = require("./shared_runtime").loadFeature(window, "Save").createSaveController;
  hub.createJobHook = require("./shared_runtime").loadFeature(window, "Jobs").createJobHook;
  hub.react.useSettingsDraft = require("./shared_runtime")
    .loadFeature(window, "SettingsDraft")
    .createSettingsDraftHook(React);
  function load() {
    if (options.combined) runEntry("DirtyTasks", context);
    else
      panel = require("./plugin_paths").runSource(
        "DirtyTasks",
        "src/encoding/components/Settings.tsx",
        context,
      ).Settings;
  }
  const render = () =>
    renderer.render([
      panel &&
        React.createElement(panel, {
          plugin: { id: "dirtyTasks" },
          configuration: options.combined ? { encoding: settings } : settings,
          onDirtyChange: options.combined ? (id, value) => dirty.push(value) : value => dirty.push(value),
        }),
      appPatch && appPatch(React.createElement("host-app", {})),
    ]);
  const flush = () => renderer.flush(render);
  async function advance(duration) {
    const until = now + duration;
    await flush();
    for (;;) {
      const entry = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry) break;
      const [id, timer] = entry;
      now = timer.at;
      if (timer.interval) timer.at += timer.interval;
      else timers.delete(id);
      timer.fn();
      await flush();
    }
    now = until;
    await flush();
  }
  return {
    window,
    context,
    errors,
    hub,
    load,
    flush,
    advance,
    calls,
    queries,
    writes,
    backupWrites,
    dirty,
    notifications,
    folderPickers,
    document,
    clicked,
    registrations,
    patches,
    timers,
    listeners,
    async focus() {
      listeners.get("focus")?.forEach(listener => listener());
      await flush();
    },
    get tree() {
      return renderer.tree;
    },
    get panel() {
      return panel;
    },
    get appPatch() {
      return appPatch;
    },
    nodes: predicate => findAll(renderer.tree, predicate),
    button(label) {
      return findAll(renderer.tree, node => node.type === "Button" && text(node) === label)[0];
    },
    async click(label) {
      const button = this.button(label);
      if (!button) throw Error("Missing button: " + label);
      button.props.onClick();
      await flush();
    },
    async field(label, value) {
      const field = findAll(renderer.tree, node => node.type === "Field" && node.props.label === label)[0];
      if (!field) throw Error("Missing field: " + label);
      const control = findAll(field, node => node.type === "select" || node.type === "input")[0];
      control.props.onChange({ target: { value } });
      await flush();
    },
    async event(value) {
      event = value;
      renderer.invalidate();
      await flush();
    },
    async preview(value) {
      preview = value;
      await this.encodingJob();
    },
    async run(value) {
      run = value;
      await this.encodingJob();
    },
    // Stash tells every page about each step of a job.
    async encodingJob(description = "Running plugin task: DirtyTasks: encoding: next file") {
      await this.event({ type: "ADD", job: { id: String(++jobs), status: "RUNNING", description } });
    },
    unmount() {
      renderer.unmount();
      panel = null;
      appPatch = null;
    },
  };
}
module.exports = { createTasksHarness };
