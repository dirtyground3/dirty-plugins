"use strict";
const assert = require("node:assert/strict");
const { createHubHarness } = require("./hub_harness");
const { loadFeature } = require("./shared_runtime");
const { requireSource } = require("./plugin_paths");

/** The scene filter window notes the filter in place of Stash's own scenes, on every page that opens it. */
async function sceneFilterWindow() {
  const h = createHubHarness();
  h.load();
  const sceneList = h.patches.find(item => item.name === "SceneList").callback;
  const scenes = { type: "stash-scenes", props: {}, children: [] };
  const filter = {
    makeFindFilter: () => ({}),
    makeQueryParameters: () => "c=high",
    makeFilter: () => ({ bitrate: { value: 20000000 } }),
  };
  h.window.PluginApi.components.FilteredSceneList = () => sceneList({ filter }, () => scenes);
  assert.equal(
    sceneList({ filter }, () => scenes),
    scenes,
    "Stash's own pages keep their list",
  );
  for (const pathname of ["/plugins/multiscreen", "/settings"]) {
    h.window.location.pathname = pathname;
    let used;
    const props = { open: true, value: {}, onChange: value => (used = value), onClose() {} };
    h.mount(h.window.PluginApi.React.createElement(h.window.DirtyPlugins.react.SceneFilterEditor, props));
    await h.settle();
    assert.equal(h.nodes(node => node.type === "stash-scenes").length, 0, pathname);
    const use = h.nodes(node => node.type === "button" && /Use filter/.test(node.children.flat().join("")))[0];
    assert.equal(use.props.disabled, false, pathname);
    use.props.onClick();
    assert.equal(used.query, "c=high");
    h.unmount();
  }
  assert.equal(
    sceneList({ filter }, () => scenes),
    scenes,
    "a closed window leaves the lists alone",
  );
}

async function main() {
  const values = requireSource("DirtyPlugins", "src/shared/values.ts");
  const domain = requireSource("DirtyPlugins", "src/settings.ts");
  assert.deepEqual(values.asObject("[1,2]"), {});
  assert.deepEqual(values.pluginResult('{"output":"{\\"ok\\":true}"}'), { ok: true });
  assert.throws(() => values.pluginResult('{"error":"operation failed"}'), /operation failed/);
  assert.equal(values.parseMaybeJson("invalid JSON"), "invalid JSON");
  assert.equal(values.coerceBoolean(" FALSE ", true), false);
  assert.equal(values.clampInteger("bad", 3, 1, 10), 3);
  assert.equal(domain.serializeFieldValue({ name: "amount", type: "NUMBER" }, "5"), 5);
  assert.throws(() => domain.serializeFieldValue({ name: "amount", type: "NUMBER" }, "bad"), /must be a number/);
  const inertWindow = {};
  for (const name of ["Save", "Jobs", "SettingsDraft", "Register"]) loadFeature(inertWindow, name);
  assert.deepEqual(inertWindow, {}, "imports have no browser registration effects");

  for (const missing of ["React", "register", "patch", "Link", "hook"]) {
    const h = createHubHarness({
      api(api) {
        if (missing === "React") delete api.React;
        if (missing === "register") delete api.register.route;
        if (missing === "patch") delete api.patch.instead;
        if (missing === "Link") delete api.libraries.ReactRouterDOM.Link;
        if (missing === "hook") delete api.React.useState;
      },
    });
    h.load();
    assert.equal(h.window.DirtyPlugins, undefined);
    assert.equal(h.patches.length, 0);
    assert.equal(h.registrations.length, 0);
  }
  for (const failure of ["SceneList", "PluginSettings", "route"]) {
    const h = createHubHarness({
      patch(name) {
        if (failure === name) throw new Error("controlled registration failure");
      },
      register() {
        if (failure === "route") throw new Error("controlled route failure");
      },
    });
    h.load();
    assert.equal(h.window.handlers.get("error")?.size || 0, 0, "failed initialization cleans up owned listeners");
    const before = [h.patches.length, h.registrations.length, h.requests.length];
    h.load();
    assert.deepEqual(
      [h.patches.length, h.registrations.length, h.requests.length],
      before,
      "failed guard prevents duplicate integrations",
    );
  }
  const h = createHubHarness();
  h.load();
  // The hub's own listeners stay for the page's life; the settings route must remove every one of its own.
  const listeners = name => h.window.handlers.get(name)?.size || 0;
  const hubListeners = Object.fromEntries(
    [
      "beforeunload",
      "dirty-plugins:configuration-changed",
      "dirty-plugins:field-actions-changed",
      "dirty-plugins:settings-panels-changed",
    ].map(name => [name, listeners(name)]),
  );
  assert.equal(typeof h.window.DirtyPlugins.registerPlugin, "function", "the published hub is the registration guard");
  assert.deepEqual(
    h.patches.map(item => item.name),
    ["SceneList", "PluginSettings", "MainNavBar.UtilityItems", "SettingsInterfacePanel"],
  );
  const before = [h.patches.length, h.registrations.length, h.requests.length];
  h.load();
  assert.deepEqual([h.patches.length, h.registrations.length, h.requests.length], before);
  const hub = h.window.DirtyPlugins;
  for (const name of [
    "graphql",
    "runPluginOperation",
    "configurePlugin",
    "getPluginSettings",
    "createSaveController",
    "createJobHook",
    "registerPlugin",
    "registerSettingsPanel",
    "registerSettingsAddon",
    "registerSettingControl",
  ])
    assert.equal(typeof hub[name], "function", name);
  for (const name of [
    "Button",
    "Field",
    "SettingsCard",
    "Dialog",
    "SceneFilterEditor",
    "NativeSceneFilter",
    "StateView",
    "ActionMenu",
    "StatisticSelector",
    "usePageTitle",
    "useSettingsDraft",
  ])
    assert.equal(typeof hub.react[name], "function", name);
  // Members no plugin used were removed from the public API (pre-1.0 compatibility and internals).
  for (const name of [
    "runSharedOperation",
    "completedJob",
    "createReplayTracker",
    "fieldDefinition",
    "isInternalScan",
    "serializeSceneFilter",
    "fieldActions",
    "settingsPanels",
    "debugLogThrottled",
    "debugDescribe",
    "debugEnabled",
    "debugElapsed",
    "dumpDebugLogs",
    "settingsMetadata",
    "values",
    "unregisterFieldAction",
    "unregisterSettingsPanel",
    "unregisterSettingsAddon",
  ])
    assert.equal(hub[name], undefined, name);
  for (const name of ["html", "SettingsField"]) assert.equal(hub.react[name], undefined, name);
  assert.deepEqual(Object.keys(hub.ui).sort(), ["manageDialog", "notify", "pickFolder"]);
  assert.equal(hub.theme.load, undefined);
  const definition = (pluginId, name) => h.settingsDefinitions[pluginId].settings[name];
  const numberField = domain.fieldDefinition("multiscreen", {
    name: "markerDuration",
    display_name: "Marker length",
    type: "NUMBER",
    metadata: definition("multiscreen", "markerDuration"),
  });
  assert.equal(numberField.kind, "number");
  assert.equal(numberField.min, 1);
  assert.equal(numberField.max, 600);
  assert.equal(numberField.placeholder, undefined);
  assert.equal(definition("dirtyPlugins", "visualTheme").options.length, 8);
  const orderField = domain.fieldDefinition("multiscreen", {
    name: "sceneOrder",
    type: "STRING",
    metadata: definition("multiscreen", "sceneOrder"),
  });
  assert.equal(orderField.kind, "select");
  assert.deepEqual(
    orderField.options.map(option => option.value),
    ["random", "fresh", "unwatched", "favorites", "newest", "mix", "list"],
  );
  assert.equal(domain.fieldDefinition("multiscreen", { name: "spreadScenes", type: "BOOLEAN" }).kind, "checkbox");
  // An unset Stats header setting shows its schema default, as Stats itself applies it.
  const statsMenu = { name: "showInMenu", type: "BOOLEAN", metadata: definition("dirtyStats", "showInMenu") };
  assert.equal(domain.initialFieldValue(statsMenu, {}), true);
  assert.equal(domain.initialFieldValue(statsMenu, { showInMenu: false }), false);
  const patch = h.patches.find(item => item.name === "PluginSettings").callback;
  assert.equal(
    patch({ id: "unmanaged" }, () => "native settings"),
    "native settings",
  );
  assert.equal(patch({ id: "multiscreen" }, () => "native settings").props.pluginId, "multiscreen");
  const filter = requireSource("DirtyPlugins", "src/components/SceneFilter.tsx").serializeSceneFilter({
    makeFindFilter: () => ({ page: 2, per_page: 10, q: "fixture" }),
    makeQueryParameters: () => "page=2&per_page=10&q=fixture",
    makeFilter: () => ({ rating100: { value: 80 } }),
  });
  assert.deepEqual(JSON.parse(JSON.stringify(filter)), {
    all: false,
    find: { q: "fixture" },
    query: "q=fixture",
    scene: { rating100: { value: 80 } },
  });

  await sceneFilterWindow();

  await h.settle();
  assert.deepEqual(
    h.nodes(node => node.props.role === "tab").map(node => node.props.id),
    ["dirty-plugins-tab-dirtyPlugins", "dirty-plugins-tab-multiscreen"],
  );
  assert.equal(h.document.title, "Settings - DirtyMultiscreen");
  const inputs = h.nodes(node => node.type === "input");
  assert.deepEqual(
    inputs.map(node => node.props.id),
    ["dirty-plugin-multiscreen-markerDuration", "dirty-plugin-multiscreen-recentGrids"],
    "settings follow their schema sections",
  );
  assert.deepEqual(
    h.nodes(node => node.type === "h3").map(node => node.props.children),
    ["Playback", "Saved grids"],
    "only sections with reported settings render",
  );
  const duration = () => h.nodes(node => node.props.id === "dirty-plugin-multiscreen-markerDuration")[0];
  duration().props.onChange({ target: { value: "8" } });
  await h.settle();
  assert.match(h.text(), /Unsaved changes/);
  assert.equal(h.window.handlers.get("beforeunload").size, 1);
  // Stash's saved filters and menu items are href="#" links that its <base href="/"> resolves to the home
  // page: choosing one stays on the page without a warning.
  const linkClick = href => {
    const anchor = {
      href: new URL(href, "http://fixture/").href,
      target: "",
      hasAttribute: () => false,
      getAttribute: () => href,
    };
    const target = Object.assign(new h.window.Element(), { closest: () => anchor });
    const event = {
      type: "click",
      button: 0,
      target,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {},
    };
    h.document.emit("click", event);
    return event;
  };
  assert.equal(linkClick("#").defaultPrevented, undefined);
  assert.deepEqual(h.window.confirmations, []);
  linkClick("/scenes");
  assert.deepEqual(h.window.confirmations, ["You have unsaved Dirty Plugins settings. Leave without saving them?"]);
  assert.equal(h.requests.filter(request => request.variables?.args?.mode === "setSettings").length, 0);
  await h.tick();
  assert.equal(h.settings.multiscreen.markerDuration, 8);
  assert.match(h.text(), /Saved automatically/);
  assert.equal(h.window.handlers.get("beforeunload").size, 0);
  const write = h.requests.find(request => request.variables?.args?.mode === "setSettings").variables.args;
  assert.equal(write.expectedRevision, 1);
  assert.equal(write.settings.recentGrids, 5);
  duration().props.onChange({ target: { value: "invalid" } });
  await h.settle();
  await h.tick();
  assert.match(h.text(), /must be a number/);
  assert.equal(duration().props.value, "invalid", "invalid drafts keep the raw input");
  assert.equal(h.settings.multiscreen.markerDuration, 8);
  duration().props.onChange({ target: { value: "9" } });
  await h.settle();
  h.unmount();
  await h.tick();
  assert.equal(h.settings.multiscreen.markerDuration, 8, "unmount cancels pending saves");
  for (const [name, count] of Object.entries(hubListeners)) assert.equal(listeners(name), count, name);
  assert.equal(h.document.handlers.get("click")?.size || 0, 0);
  // The settings button follows the native items and every plugin's button; the hub setting hides it.
  const nav = createHubHarness();
  nav.load();
  const hubSettingsListeners = nav.window.handlers.get("dirty-plugins:configuration-changed")?.size || 0;
  const utilityItems = nav.patches.find(item => item.name === "MainNavBar.UtilityItems").callback;
  nav.mount(utilityItems({ children: "Native" }, "Native and plugin buttons"));
  let navTree = await nav.settle();
  assert.equal(navTree.children[0], "Native and plugin buttons");
  assert.equal(navTree.children[1].props.className, "nav-utility dirty-ui-nav-action dirty-plugins-nav");
  assert.equal(navTree.children[1].props.to, "/plugins/dirty-plugins");
  const settingsReads = () =>
    nav.requests.filter(request => ["getSettings", "getAllSettings"].includes(request.variables?.args?.mode)).length;
  const reads = settingsReads();
  nav.window.emit("dirty-plugins:configuration-changed", { detail: { pluginId: "multiscreen" } });
  await nav.settle();
  assert.equal(settingsReads(), reads, "other plugins' changes do not reread hub settings");
  nav.settings.dirtyPlugins.showSettingsInMenu = false;
  nav.window.emit("dirty-plugins:configuration-changed", { detail: { pluginId: "dirtyPlugins" } });
  navTree = await nav.settle();
  assert.equal(navTree.children[1], null, "the hub setting hides the button");
  nav.unmount();
  assert.equal(nav.window.handlers.get("dirty-plugins:configuration-changed")?.size || 0, hubSettingsListeners);
  // A setting that does not apply to another setting's choice is shown disabled until it applies.
  const ordered = createHubHarness({
    settings: { dirtyPlugins: { visualTheme: "classic" }, multiscreen: { sceneOrder: "list", spreadScenes: true } },
    plugins: [
      {
        id: "multiscreen",
        name: "DirtyMultiscreen",
        enabled: true,
        settings: [
          { name: "spreadScenes", type: "BOOLEAN" },
          { name: "sceneOrder", type: "STRING" },
        ],
      },
      { id: "dirtyPlugins", name: "DirtyPlugins", enabled: true, settings: [] },
    ],
  });
  ordered.load();
  await ordered.settle();
  const spread = () => ordered.nodes(node => node.props.id === "dirty-plugin-multiscreen-spreadScenes")[0];
  assert.equal(spread().props.disabled, true, "spreading does not apply to the list order");
  ordered
    .nodes(node => node.props.id === "dirty-plugin-multiscreen-sceneOrder")[0]
    .props.onChange({
      target: { value: "random" },
    });
  await ordered.settle();
  assert.equal(spread().props.disabled, false);
  ordered.unmount();

  const tv = createHubHarness({
    plugins: [
      {
        id: "multiscreen",
        name: "DirtyMultiscreen",
        enabled: true,
        settings: [
          { name: "tvMode", type: "BOOLEAN" },
          { name: "tvModeDuration", type: "NUMBER" },
        ],
      },
    ],
  });
  tv.load();
  await tv.settle();
  const tvDuration = tv.nodes(node => node.props.id === "dirty-plugin-multiscreen-tvModeDuration")[0];
  const toggle = tv.nodes(node => node.props.id === "dirty-plugin-multiscreen-tvMode")[0];
  assert.equal(toggle.props.checked, false);
  assert.equal(tvDuration.props.type, "number");
  assert.equal(tvDuration.props.min, 10);
  assert.equal(tvDuration.props.max, 600);
  assert.equal(tvDuration.props.step, 1);
  assert.equal(tvDuration.props.value, 30);
  toggle.props.onChange({ target: { checked: true } });
  await tv.settle();
  tvDuration.props.onChange({ target: { value: "600" } });
  await tv.settle();
  await tv.tick();
  assert.equal(tv.settings.multiscreen.tvMode, true);
  assert.equal(tv.settings.multiscreen.tvModeDuration, 600);
  tv.unmount();

  // Both real compiled bundles cooperate: hook dirty reports drive the existing
  // hub route's browser/tab protection, including rejecting a leave attempt.
  const combined = createHubHarness({
    confirm: false,
    settings: {
      dirtyPlugins: { visualTheme: "classic" },
      dirtyTasks: { encoding: { schemaVersion: 1, rules: [], automationPaused: true } },
    },
    plugins: [
      { id: "dirtyPlugins", name: "DirtyPlugins", enabled: true, settings: [] },
      { id: "dirtyTasks", name: "DirtyTasks", enabled: true, settings: [] },
    ],
  });
  combined.load();
  combined.loadTasks();
  await combined.settle();
  combined.nodes(node => node.props.id === "dirty-plugins-tab-dirtyTasks")[0].props.onClick();
  await combined.settle();
  combined
    .nodes(node => node.type === "button" && require("./ui_harness").text(node) === "Add rule")[0]
    .props.onClick();
  await combined.settle();
  assert.equal(combined.window.handlers.get("beforeunload").size, 1);
  combined.window.DirtyPlugins.notifyConfigurationChanged("dirtyPlugins");
  await combined.settle();
  assert.equal(
    combined.nodes(node => node.type === "input" && node.props.value === "New rule").length,
    1,
    "unrelated settings refresh keeps the custom panel mounted and its workflow intact",
  );
  assert.equal(combined.window.handlers.get("beforeunload").size, 1);
  const unload = {
    preventDefault() {
      this.prevented = true;
    },
  };
  combined.window.emit("beforeunload", unload);
  assert.equal(unload.prevented, true);
  assert.equal(unload.returnValue, "");
  combined.nodes(node => node.props.id === "dirty-plugins-tab-dirtyPlugins")[0].props.onClick();
  await combined.settle();
  assert.equal(
    combined.nodes(node => node.props.id === "dirty-plugins-tab-dirtyTasks")[0].props["aria-selected"],
    true,
  );
  assert.equal(combined.nodes(node => node.type === "input" && node.props.value === "New rule").length, 1);
  combined.unmount();
  await combined.tick(1000);
  assert.equal(combined.requests.filter(request => request.variables?.args?.mode === "setSettings").length, 0);
  assert.equal(combined.window.handlers.get("beforeunload").size, 0);
  // An action menu item with items of its own opens them beneath it, inside the menu, and they fold up with the menu.
  const menuHost = createHubHarness();
  menuHost.load();
  const chosen = [];
  menuHost.mount(
    menuHost.window.PluginApi.React.createElement(menuHost.window.DirtyPlugins.react.ActionMenu, {
      ariaLabel: "Menu",
      items: [
        { key: "edit", label: "Edit", onSelect: () => chosen.push("edit") },
        false,
        {
          key: "orders",
          label: "Orders",
          items: [
            { key: "a", label: "A", onSelect: () => chosen.push("a") },
            null,
            { key: "b", label: "B", tone: "danger", disabled: true, onSelect: () => chosen.push("b") },
          ],
        },
        {
          key: "sizes",
          label: "Sizes",
          // Content such as a picker renders as it is and may close the menu itself.
          items: [
            { key: "picker", content: close => menuHost.window.PluginApi.React.createElement("picker", { close }) },
          ],
        },
      ],
    }),
  );
  await menuHost.settle();
  const dropdown = () => menuHost.nodes(node => node.type === "dropdown")[0].props;
  const trigger = (index = 0) =>
    menuHost.nodes(node => node.type === "button" && node.props.className?.includes("dirty-ui-action-menu-submenu"))[
      index
    ];
  const content = () => menuHost.nodes(node => node.props.className?.includes("dirty-ui-action-menu-content"))[0];
  const shownItems = () =>
    menuHost
      .nodes(node => node.type === "dropdown-item" && !node.props["aria-hidden"])
      .map(node => [node.props.eventKey, node.props.className]);
  assert.deepEqual(shownItems(), [["0", undefined]], "a submenu's items stay hidden until it opens");
  // Hidden, they keep their width so the open menu does not widen past the window; they cannot be reached.
  assert.deepEqual(
    menuHost
      .nodes(node => node.type === "dropdown-item" && node.props["aria-hidden"])
      .map(node => [node.props.eventKey, node.props.disabled, node.props.className.includes("subitem-hidden")]),
    [
      ["1.0", true, true],
      ["1.1", true, true],
    ],
  );
  assert.equal(trigger().props.className, "dropdown-item dirty-ui-action-menu-submenu", "arrow keys reach it");
  assert.equal(trigger().props["aria-expanded"], false);
  trigger().props.onClick();
  await menuHost.settle();
  assert.equal(trigger().props["aria-expanded"], true);
  assert.deepEqual(shownItems(), [
    ["0", undefined],
    ["1.0", "dirty-ui-action-menu-subitem"],
    ["1.1", "dirty-ui-action-menu-subitem dirty-ui-action-menu-danger"],
  ]);
  for (const key of ["1.0", "1.1", "0"]) dropdown().onSelect(key);
  assert.deepEqual(chosen, ["a", "edit"], "a submenu item is chosen by its own key; a disabled one is not");
  dropdown().onToggle(false);
  await menuHost.settle();
  assert.deepEqual(shownItems(), [["0", undefined]], "the submenu folds up when the menu closes");
  // Content stays laid out but hidden while its submenu is closed, and its close function closes the menu.
  assert.equal(
    content().props.className,
    "dirty-ui-action-menu-content dirty-ui-action-menu-subitem dirty-ui-action-menu-subitem-hidden",
  );
  assert.equal(content().props["aria-hidden"], true);
  dropdown().onToggle(true);
  trigger(1).props.onClick();
  await menuHost.settle();
  assert.equal(dropdown().show, true);
  assert.equal(content().props["aria-hidden"], undefined);
  menuHost.nodes(node => node.type === "picker")[0].props.close();
  await menuHost.settle();
  assert.equal(dropdown().show, false, "content closes the menu");
  assert.equal(content().props["aria-hidden"], true, "and its submenu folds up");
  menuHost.unmount();
  console.log(
    "DirtyPlugins modules, host guards, partial failure, public compatibility, filters, tabs, autosave, validation and cleanup passed",
  );
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
