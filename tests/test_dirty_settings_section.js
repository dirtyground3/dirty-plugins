"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHubHarness } = require("./hub_harness");
const { requireSource } = require("./plugin_paths");

const { sectionOpen, sectionUrl } = requireSource("DirtyPlugins", "src/shared/settingsSection.ts");
const PANEL = "SettingsInterfacePanel";

function goTo(h, address) {
  const url = new URL(address, "http://fixture");
  Object.assign(h.window.location, { pathname: url.pathname, search: url.search, href: url.href, key: address });
}

/** Stash's settings page as far as the section uses it: the menu entry it follows and the panes it joins. */
function settingsPage(h, { phone = false } = {}) {
  const page = { menu: ["Plugins"], panes: [], scrolled: 0 };
  h.document.createElement = () => {
    const element = {
      remove: () =>
        [page.menu, page.panes].forEach(list => list.splice(0, list.length, ...list.filter(item => item !== element))),
    };
    element.scrollIntoView = () => page.scrolled++;
    return element;
  };
  const plugins = { after: element => page.menu.splice(1, 0, element) };
  h.document.getElementById = id =>
    id === "configuration-tabs-tab-plugins" ? { closest: () => plugins } : { focus() {} };
  h.document.querySelector = () => ({ append: element => page.panes.push(element) });
  h.window.matchMedia = () => ({ matches: phone });
  return page;
}

function openSettings(h, address) {
  goTo(h, address);
  h.load();
  h.mount(h.patches.find(patch => patch.name === PANEL).callback({}, {}, "Stash's Interface settings"));
}

const entry = h => h.nodes(node => node.props.className?.includes("dirty-plugins-menu-link"))[0];
const pages = h => h.nodes(node => node.props.className?.startsWith("dirty-plugins-page") && node.type === "main");

test("the section's address is one Stash knows, with the plugin it shows", () => {
  assert.equal(sectionUrl(""), "/settings?tab=interface&plugin=dirtyPlugins");
  assert.equal(sectionUrl("?plugin=dirtyRank&docsCapture=1"), "/settings?plugin=dirtyRank&docsCapture=1&tab=interface");
  assert.equal(sectionOpen({ pathname: "/settings", search: "?tab=interface&plugin=dirtyRank" }), true);
  assert.equal(sectionOpen({ pathname: "/settings", search: "?tab=interface" }), false);
  assert.equal(sectionOpen({ pathname: "/plugins/dirty-plugins", search: "?plugin=dirtyRank" }), false);
});

test("the old address leads to the section, also before Stash has loaded its settings page", async () => {
  for (const loaded of [true, false]) {
    const h = createHubHarness({
      api(PluginApi) {
        if (loaded) PluginApi.components[PANEL] = "panel";
        PluginApi.loadableComponents = { Settings: "settings bundle" };
        PluginApi.utils = { loadComponents: async () => (PluginApi.components[PANEL] = "panel") };
      },
    });
    h.load();
    const tree = await h.settle();
    assert.equal(tree.type, "redirect");
    assert.equal(tree.props.to, "/settings?plugin=multiscreen&tab=interface");
    h.unmount();
  }
});

test("a Stash without a place for the section keeps the settings as a page", async () => {
  const route = createHubHarness();
  route.load();
  await route.settle();
  assert.equal(pages(route).length, 1);
  route.unmount();
  const h = createHubHarness();
  settingsPage(h);
  h.document.getElementById = () => null;
  openSettings(h, "/settings?tab=interface&plugin=multiscreen");
  await h.settle();
  assert.equal(entry(h), undefined);
  assert.equal(pages(h).length, 1, "the settings show on the Interface page instead");
  h.unmount();
});

test("Stash's settings have a Dirty Plugins section", async () => {
  const h = createHubHarness();
  const page = settingsPage(h);
  const reads = () => h.requests.filter(request => request.query.includes("query DirtyPluginsSettings")).length;
  openSettings(h, "/settings?tab=tasks");
  await h.settle();
  assert.equal(page.menu.length, 2, "the entry follows Plugins");
  assert.equal(entry(h).props["aria-selected"], false);
  assert.equal(entry(h).props.to, "/settings?tab=interface&plugin=dirtyPlugins");
  assert.equal(pages(h).length, 0, "other sections do not load the settings");
  assert.equal(reads(), 0);

  goTo(h, "/settings?tab=interface&plugin=multiscreen");
  h.render();
  await h.settle();
  assert.equal(entry(h).props["aria-selected"], true);
  const [pane] = h.nodes(node => node.type === "portal" && node.props.container === page.panes[0]);
  assert.equal(pane.children.length, 1);
  assert.equal(pages(h).length, 1);
  assert.equal(reads(), 1);
  assert.equal(
    h.nodes(node => node.props["aria-selected"] === true && node.type === "button")[0].props.id,
    "dirty-plugins-tab-multiscreen",
  );
  assert.equal(page.scrolled, 0);

  let prevented = 0;
  const click = () => entry(h).props.onClick({ preventDefault: () => prevented++ });
  click();
  assert.equal(prevented, 0, "the entry leads from a plugin's settings to the first ones");
  goTo(h, "/settings?tab=interface&plugin=dirtyPlugins");
  click();
  assert.equal(prevented, 1, "the same address again keeps the page and what it is saving");

  h.unmount();
  assert.deepEqual([page.menu, page.panes], [["Plugins"], []]);
});

test("the section opens below Stash's menu on a phone", async () => {
  const h = createHubHarness();
  const page = settingsPage(h, { phone: true });
  openSettings(h, "/settings?tab=interface");
  await h.settle();
  assert.equal(page.scrolled, 0);
  goTo(h, "/settings?tab=interface&plugin=dirtyPlugins");
  h.render();
  await h.settle();
  assert.equal(page.scrolled, 1);
  h.unmount();
});

test("the header button is lit in the section", async () => {
  const h = createHubHarness();
  h.load();
  h.mount(h.patches.find(patch => patch.name === "MainNavBar.UtilityItems").callback({}, null));
  await h.settle();
  const [button] = h.nodes(node => node.props.className?.includes("dirty-plugins-nav"));
  assert.equal(button.props.isActive(null, { pathname: "/settings", search: "?tab=interface&plugin=dirtyRank" }), true);
  assert.equal(button.props.isActive(null, { pathname: "/settings", search: "?tab=interface" }), false);
  h.unmount();
});
