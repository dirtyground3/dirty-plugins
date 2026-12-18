"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createCompactorHarness } = require("./compactor_harness");
const { text } = require("./ui_harness");

async function settings(options = {}) {
  const h = createCompactorHarness({ combined: true, ...options });
  const stored = new Map(),
    focused = [];
  h.window.localStorage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) };
  h.context.document = h.window.document = { getElementById: id => ({ focus: () => focused.push(id) }) };
  h.load();
  await h.flush();
  h.tab = id => h.nodes(n => n.props.id === "dirty-tasks-tab-" + id)[0];
  h.visible = () => h.nodes(n => n.props.role === "tabpanel" && !n.props.hidden).map(n => n.props.id);
  h.select = async id => {
    h.tab(id).props.onClick();
    await h.flush();
    assert.equal(h.tab(id).props["aria-selected"], true);
    assert.deepEqual(h.visible(), [h.tab(id).props["aria-controls"]]);
  };
  h.shortcut = async (key, extra = {}) => {
    let prevented = false;
    h.window.dispatchEvent({
      type: "keydown",
      key,
      ctrlKey: true,
      preventDefault() {
        prevented = true;
      },
      ...extra,
    });
    await h.flush();
    return prevented;
  };
  h.input = label => h.nodes(n => n.props["aria-label"] === label)[0];
  h.focused = focused;
  return h;
}

test("task tabs keep unsaved drafts, group typing, and scope shortcuts to the active editor", async () => {
  const h = await settings({
    organization: {
      hierarchyLevels: ["{studio}"],
      approvedStrategyHash: "a".repeat(64),
      approvedPlanDigest: "b".repeat(64),
    },
  });
  assert.deepEqual(h.visible(), ["dirty-tasks-panel-organization"]);
  assert.equal(h.nodes(n => n.props.role === "tab" && n.props.tabIndex === 0).length, 1);
  assert.equal(h.button("Undo"), undefined);
  assert.equal(h.button("Redo"), undefined);
  assert.equal(await h.shortcut("z"), false);
  assert.equal(await h.shortcut("y"), false);
  h.tab("organization").props.onKeyDown({ key: "ArrowLeft", preventDefault() {} });
  await h.flush();
  assert.deepEqual(h.visible(), ["dirty-tasks-panel-settings"]);
  assert.equal(h.focused.at(-1), "dirty-tasks-tab-settings");
  assert.equal(h.window.localStorage.getItem("dirtyTasks.settings.tab"), "settings");
  h.tab("settings").props.onKeyDown({ key: "Home", preventDefault() {} });
  await h.flush();
  assert.equal(h.tab("organization").props.tabIndex, 0);
  h.nodes(n => n.type === "button" && text(n).startsWith("Move into folders"))[0].props.onClick();
  await h.flush();
  const level = () => h.input("Folder level 1");
  h.context.document.activeElement = { matches: () => true };
  for (const value of ["a", "ab", "abc"]) {
    level().props.onChange({ target: { value } });
    await h.flush();
  }
  h.context.document.activeElement = null;
  assert.equal(h.dirty.at(-1), true);
  assert(text(h.tab("organization")).includes("Unsaved changes"));
  await h.select("backup");
  assert.equal(await h.shortcut("z"), false);
  assert.equal(level().props.value, "abc");
  await h.select("organization");
  for (const extra of [
    { defaultPrevented: true },
    { ctrlKey: false },
    { altKey: true },
    { isComposing: true },
    { target: {} },
  ])
    assert.equal(await h.shortcut("z", extra), false);
  assert.equal(await h.shortcut("Z"), true);
  assert.equal(level().props.value, "{studio}");
  assert.equal(h.dirty.at(-1), false, "the saved strategy including its current approval is restored");
  assert.equal(await h.shortcut("z"), false);
  assert.equal(h.button("Redo"), undefined);
  assert.equal(await h.shortcut("y"), true);
  assert.equal(level().props.value, "abc");
  assert.equal(h.button("Undo"), undefined);
  await h.shortcut("z");
  assert.equal(await h.shortcut("z", { ctrlKey: false, metaKey: true, shiftKey: true }), true);
  await h.shortcut("z");
  await h.click("+ Add folder level");
  assert.equal(await h.shortcut("y"), false, "a new edit discards redo");
  assert.equal(h.writes.length, 0, "history never saves or applies file moves");
  h.unmount();
  assert.equal(h.listeners.get("keydown").size, 0);
});

test("undo and redo of a strategy discard its old preview without starting a job", async () => {
  const h = await settings({
    organization: { moveEnabled: true, hierarchyLevels: ["{studio}"] },
    operation: async args =>
      args.mode === "preview"
        ? {
            settings: args.settings,
            summary: { ready: 1, moves: 1 },
            operations: [],
            total: 1,
            strategy_hash: "a".repeat(64),
            plan_digest: "b".repeat(64),
          }
        : undefined,
  });
  h.nodes(n => n.type === "button" && text(n).startsWith("Move into folders"))[0].props.onClick();
  await h.flush();
  await h.click("+ Add folder level");
  await h.click("Preview");
  assert(h.button("Run 1 operation…"));
  await h.select("tags");
  await h.select("organization");
  assert(h.button("Run 1 operation…"));
  await h.shortcut("z");
  assert.equal(h.button("Run 1 operation…"), undefined);
  await h.shortcut("y");
  assert.equal(h.button("Run 1 operation…"), undefined);
  assert.equal(h.calls.filter(call => call.mode === "preview").length, 1);
  assert.equal(h.writes.length, 0);
  h.unmount();
});

test("tag and strategy saves and their histories never overwrite the other tab's edits", async () => {
  const h = await settings({
    organization: {
      hierarchyLevels: ["{studio}"],
      taggerEndpoint: "https://example.test/graphql",
      tagUpdateEnabled: false,
    },
  });
  h.nodes(n => n.type === "button" && text(n).startsWith("Move into folders"))[0].props.onClick();
  await h.flush();
  h.input("Folder level 1").props.onChange({ target: { value: "{title}" } });
  await h.flush();
  await h.select("tags");
  const tags = () => h.nodes(n => n.type === "SettingsToggle" && text(n.props.label) === "Update scene tags")[0];
  tags().props.onChange(true);
  await h.flush();
  await h.advance(500);
  assert.deepEqual(h.writes.at(-1).moveRules[0].hierarchyLevels, ["{studio}"]);
  assert.equal(h.writes.at(-1).tagUpdateEnabled, true);
  assert.equal(h.dirty.at(-1), true);
  await h.shortcut("z");
  assert.equal(tags().props.checked, false);
  await h.select("organization");
  await h.click("Save");
  assert.equal(h.writes.at(-1).tagUpdateEnabled, true);
  assert.deepEqual(h.writes.at(-1).moveRules[0].hierarchyLevels, ["{title}"]);
  assert.equal(h.dirty.at(-1), true);
  await h.select("tags");
  await h.shortcut("y");
  assert.equal(tags().props.checked, true);
  assert.equal(h.dirty.at(-1), false);
  h.unmount();
});

test("rule edits, performance, backup and trigger undo/redo use existing serialized saves", async () => {
  const h = await settings();
  const trigger = async (label, mode) => {
    h.input(label + " trigger").props.onChange({ target: { value: mode } });
    await h.flush();
  };
  await h.select("encoding");
  await h.click("Add rule");
  await h.advance(500);
  const rule = h.writes.at(-1).rules[0];
  await trigger(rule.name, "schedule");
  await h.advance(500);
  await h.select("backup");
  await trigger("Back up library data", "scan");
  await h.advance(500);
  await h.select("encoding");
  await h.shortcut("z");
  await h.advance(500);
  assert.deepEqual(h.writes.at(-1).encoding, {});
  assert.deepEqual(h.writes.at(-1).schedules, {});
  assert.equal(h.writes.at(-1).backup, "scan");
  await h.shortcut("z");
  await h.advance(500);
  assert.deepEqual(h.writes.at(-1).rules, []);
  await h.shortcut("y");
  await h.advance(500);
  assert.equal(h.writes.at(-1).rules[0].id, rule.id);
  await h.shortcut("y");
  await h.advance(500);
  assert.equal(h.writes.at(-1).schedules["encoding:" + rule.id].time, "03:00");
  const scheduleTips = () => h.nodes(n => n.props.role === "img" && n.props.title?.includes("10 minutes late")).length;
  assert.equal(scheduleTips(), 1);
  const menu = h.nodes(node => node.type === "ActionMenu" && node.props.ariaLabel === "Actions for " + rule.name)[0];
  menu.props.items.find(item => item.label === "Delete rule").onSelect();
  await h.flush();
  await h.click("Delete rule");
  assert.equal(scheduleTips(), 0, "a deleted rule loses its tooltip");
  await h.shortcut("z");
  assert.equal(scheduleTips(), 1, "undo restores the scheduled rule and its tooltip");
  await h.field("Performance profile", "balanced");
  await h.shortcut("z");
  assert(text(h.tree).includes("Performance & parallelism · Sequential"));
  await h.shortcut("y");
  await h.advance(500);
  assert.equal(h.writes.at(-1).performance.profile, "balanced");
  await h.select("backup");
  await h.field("Keep newest backups", "7");
  await h.advance(500);
  await h.field("Keep newest backups", "");
  await h.advance(500);
  assert.equal(h.backupWrites.length, 1);
  await h.shortcut("z");
  assert.equal(h.button("Reload backup settings"), undefined, "undo clears a stale validation message");
  await h.shortcut("z");
  await h.advance(500);
  assert.notEqual(h.backupWrites.at(-1).keep, 7);
  await h.shortcut("y");
  await h.advance(500);
  assert.equal(h.backupWrites.at(-1).keep, 7);
  assert.equal(h.dirty.at(-1), false);
  assert(!h.calls.some(call => ["startRun", "execute", "updateTags", "deleteOriginals"].includes(call.mode)));
  h.unmount();
});

test("undoing a resolution preset reopens the restored custom dimensions", async () => {
  const h = await settings();
  await h.select("encoding");
  await h.click("Add rule");
  await h.field("Maximum resolution", "custom");
  await h.field("Maximum width", "1600");
  await h.field("Maximum resolution", "1280x720");
  const width = () => h.nodes(n => n.type === "Field" && n.props.label === "Maximum width")[0];
  assert.equal(width(), undefined);
  await h.shortcut("z");
  assert(width(), "the restored non-preset width must be visible");
  await h.advance(500);
  assert.equal(Number(h.writes.at(-1).rules[0].width), 1600);
  await h.shortcut("y");
  assert.equal(width(), undefined);
  h.unmount();
});

test("undo during an in-flight encoding write saves the reversal after that write", async () => {
  let finish;
  const h = await settings({
    save: value =>
      value.rules.length
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve(),
  });
  await h.select("encoding");
  await h.click("Add rule");
  await h.advance(500);
  assert.equal(h.writes.length, 1);
  await h.shortcut("z");
  await h.advance(500);
  assert.equal(h.writes.length, 1);
  finish();
  await h.advance(501);
  assert.deepEqual(
    h.writes.map(value => value.rules.length),
    [1, 0],
  );
  assert.equal(h.dirty.at(-1), false);
  h.unmount();
});

test("Settings opts in to Python, reports its health and restores Browser through undo", async () => {
  let starts = 0,
    checks = 0;
  const h = await settings({
    operation(args) {
      if (args.mode === "listenerStatus") {
        checks++;
        return { state: "connected" };
      }
      if (args.mode === "restartListener") {
        starts++;
        return { state: "starting" };
      }
    },
  });
  await h.select("settings");
  const listener = () => h.input("Automation listener");
  assert.equal(listener().props.value, "browser");
  assert.equal(h.button("Restart listener"), undefined);
  assert.equal(checks, 0);
  listener().props.onChange({ target: { value: "python" } });
  await h.advance(500);
  assert.equal(h.writes.at(-1).listener, "python");
  assert.equal(checks, 1);
  assert.match(text(h.tree), /You can close the browser/);
  await h.click("Restart listener");
  assert.equal(starts, 1);
  assert.match(text(h.tree), /Connecting to Stash/);
  await h.advance(1500);
  assert.equal(checks, 2);
  await h.select("backup");
  await h.advance(16000);
  assert.equal(checks, 2, "status polling stops outside the Settings tab");
  await h.select("settings");
  await h.shortcut("z");
  await h.advance(500);
  assert.equal(h.writes.at(-1).listener, undefined);
  assert.equal(listener().props.value, "browser");
  assert.equal(h.button("Restart listener"), undefined);
});

test("listener status explains a blocked WebSocket and the browser fallback", async () => {
  const h = await settings({
    operation(args) {
      if (args.mode === "listenerStatus") return { state: "reconnecting", issue: "websocket", python: "3.12.1" };
    },
  });
  await h.select("settings");
  h.input("Automation listener").props.onChange({ target: { value: "python" } });
  await h.advance(500);
  assert.match(text(h.tree), /Python 3\.12\.1/);
  assert.match(text(h.tree), /WebSocket support/);
  assert.match(text(h.tree), /Keep a Stash tab open for automatic tasks/);
  assert.doesNotMatch(text(h.tree), /You can close the browser/);
  h.unmount();
});
