"use strict";
const { runSource } = require("./plugin_paths");
const { createRenderer, findAll, text } = require("./ui_harness");
const copy = value => JSON.parse(JSON.stringify(value));
function createOrganizationHarness(options = {}) {
  let panel;
  let configuration = copy(options.settings || {});
  let executionMode = configuration.automationMode || "manual";
  const writes = [],
    calls = [],
    requests = [],
    sourceRequests = [],
    dirty = [],
    notifications = [];
  // A Field renders its action next to the control.
  const renderer = createRenderer({ host: node => (node.type === "Field" ? [node.props.action] : []) });
  const React = {
    ...renderer.hooks,
    Fragment: Symbol("host Fragment"),
    createElement: (type, props, ...children) => ({ type, props: { ...props, children }, children }),
  };
  const controls = Object.fromEntries(
    [
      "SettingsSection",
      "SettingsToggle",
      "Field",
      "Pagination",
      "Button",
      "ActionMenu",
      "SceneFilterEditor",
      "Badge",
      "Dialog",
      "SaveStatus",
    ].map(name => [
      name,
      props => (name === "Dialog" && !props.open ? null : React.createElement(name, props, props.children)),
    ]),
  );
  const hub = {
    react: controls,
    notifyConfigurationChanged() {},
    captureEnabled: () => Boolean(options.capture),
    captureUrl: value => value,
    ui: { notify: message => notifications.push(message) },
    runPluginOperation: async (id, args) => {
      if (args.mode === "getTaskSettings")
        return { settings: options.load ? await options.load() : copy(configuration), revision: writes.length };
      if (args.mode === "saveTaskSettings") {
        writes.push(copy(args.settings));
        if (options.save) await options.save(args.settings);
        configuration = copy(args.settings);
        return { revision: writes.length };
      }
      if (args.mode === "migrationStatus") return {};
      calls.push(copy(args));
      return options.operation
        ? options.operation(args)
        : {
            settings: copy(args.settings || configuration),
            strategy_hash: "b".repeat(64),
            plan_digest: "c".repeat(64),
            total: 1,
            summary: { ready: 1, moves: 1, renames: 0 },
            operations: [
              {
                file_id: "1",
                scene_id: "1",
                scene_title: "Synthetic",
                status: "ready",
                source_path: "/old/a.mp4",
                destination_path: "/new/a.mp4",
                actions: ["move"],
                warnings: [],
              },
            ],
          };
    },
    graphql: async (query, variables) => {
      if (query.includes("DirtyTasksSources")) return { configuration: { general: { stashes: options.roots || [] } } };
      if (query.includes("DirtyTasksTaggers")) {
        sourceRequests.push(query);
        if (options.sources) return options.sources();
        return { configuration: { general: { stashBoxes: [] } } };
      }
      requests.push({ query, variables: copy(variables) });
      return options.queue ? options.queue(variables) : { runPluginTask: "10" };
    },
  };
  const timers = new Map();
  let nextTimer = 0;
  const window = {
    setTimeout(fn) {
      timers.set(++nextTimer, fn);
      return nextTimer;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    location: { search: options.capture ? "?docsCapture=1" : "" },
    DirtyPlugins: hub,
    PluginApi: { React },
  };
  const load = () => {
    panel = runSource("DirtyTasks", "src/organization/components/Settings.tsx", { window }).Settings;
  };
  const render = () =>
    renderer.render(
      panel &&
        React.createElement(panel, {
          configuration,
          executionMode,
          onDirtyChange: value => dirty.push(value),
        }),
    );
  const flush = () => renderer.flush(render);
  return {
    window,
    hub,
    load,
    flush,
    async tick() {
      await flush();
      for (const [id, fn] of [...timers]) {
        if (timers.delete(id)) fn();
      }
      await flush();
    },
    writes,
    calls,
    requests,
    sourceRequests,
    dirty,
    notifications,
    get tree() {
      return renderer.tree;
    },
    nodes: predicate => findAll(renderer.tree, predicate),
    button(label) {
      return findAll(
        renderer.tree,
        node => (node.type === "Button" || node.type === "button") && text(node) === label,
      )[0];
    },
    async click(label) {
      const button = this.button(label);
      if (!button) throw Error("Missing button: " + label);
      button.props.onClick();
      await flush();
    },
    async input(label, value) {
      let control = findAll(renderer.tree, node => node.type === "input" && node.props["aria-label"] === label)[0];
      if (!control)
        control = findAll(
          findAll(renderer.tree, node => node.type === "Field" && node.props.label === label)[0],
          node => node.type === "input",
        )[0];
      if (!control) throw Error("Missing input: " + label);
      control.props.onChange({ target: { value } });
      await flush();
    },
    async toggle(label, value) {
      const node = findAll(
        renderer.tree,
        node => node.type === "SettingsToggle" && text(node.props.label) === label,
      )[0];
      if (!node) throw Error("Missing toggle: " + label);
      node.props.onChange(value);
      await flush();
    },
    async mode(value) {
      executionMode = value;
      renderer.invalidate();
      await flush();
    },
    async unmount() {
      panel = null;
      renderer.invalidate();
      await flush();
    },
  };
}
module.exports = { createOrganizationHarness };
