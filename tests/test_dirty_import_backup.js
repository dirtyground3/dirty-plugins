"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createHubHarness } = require("./hub_harness");
const { runSource } = require("./plugin_paths");

const NEWEST = { path: "D:\\backups\\dirty-backup-20261223_220000.zip", time: 1798059600 };
const OLDER = { path: "D:\\backups\\dirty-backup-20261117_225112.zip", time: 1794952272 };
const CONTENTS = {
  [NEWEST.path]: [{ id: "multiscreen" }, { id: "dirtyRank", battles: 285 }, { id: "dirtyTasks" }],
  [OLDER.path]: [{ id: "dirtyRank", battles: -1 }, { id: "dirtyTasks" }],
};

/** The import window over a server with the given answers. An Error is refused. */
async function openWindow(answers = {}) {
  const calls = [];
  const h = createHubHarness({
    fetch: async request => {
      const args = request.variables?.args;
      if (!args?.mode?.startsWith("backup")) return undefined;
      calls.push(args);
      const answer = {
        backupList: () => ({ backups: [NEWEST, OLDER] }),
        backupContents: () => ({ plugins: CONTENTS[args.path] }),
        backupImport: () => ({}),
        ...answers,
      }[args.mode](args);
      const body = answer instanceof Error ? { error: answer.message } : { output: answer };
      return { ok: true, json: async () => ({ data: { runPluginOperation: JSON.stringify(body) } }) };
    },
  });
  h.load();
  await h.settle();
  const seen = { closed: 0, reloads: 0, folder: null };
  h.window.location.reload = () => seen.reloads++;
  h.window.DirtyPlugins.ui.pickFolder = options => (seen.folder = options);
  const { ImportBackup } = runSource("DirtyPlugins", "src/components/ImportBackup.tsx", h.context);
  h.mount(h.window.PluginApi.React.createElement(ImportBackup, { onClose: () => seen.closed++ }));
  await h.settle();
  const label = node =>
    [node.children]
      .flat(Infinity)
      .map(child => (child?.children ? label(child) : child || ""))
      .join("");
  const button = name => h.nodes(node => node.type === "button" && label(node).trim() === name)[0];
  const rows = () => h.nodes(node => node.type === "label" && label(node) !== "Backup");
  return {
    ...h,
    calls,
    seen,
    button,
    labels: () => rows().map(label),
    ticked: () =>
      h.nodes(node => node.type === "input" && node.props.type === "checkbox").map(node => node.props.checked),
    async tick(name, checked = true) {
      const index = rows().findIndex(row => label(row).startsWith(name));
      h.nodes(node => node.type === "input" && node.props.type === "checkbox")[index].props.onChange({
        target: { checked },
      });
      await h.settle();
    },
    async click(name) {
      button(name).props.onClick({ currentTarget: null });
      await h.settle();
    },
    async choose(path) {
      h.nodes(node => node.type === "select")[0].props.onChange({ target: { value: path } });
      await h.settle();
    },
  };
}

test("the newest backup opens with nothing chosen", async () => {
  const h = await openWindow();
  assert.deepEqual(h.labels(), [
    "Everything",
    "DirtyMultiscreen with saved grids and layouts",
    "DirtyRank with 285 battles",
    "DirtyTasks",
  ]);
  assert.deepEqual(h.ticked(), [false, false, false, false]);
  assert.equal(h.button("Import").props.disabled, true);
});

test("only the chosen plugins are imported, then the page reloads", async () => {
  const h = await openWindow();
  await h.tick("Everything");
  assert.deepEqual(h.ticked(), [true, true, true, true]);
  await h.tick("DirtyRank", false);
  assert.deepEqual(h.ticked(), [false, true, false, true]);
  // DirtyMultiscreen is not in the older backup, so its tick does not count there.
  await h.choose(OLDER.path);
  assert.deepEqual(h.labels(), [
    "Everything",
    "DirtyRank without battles, which are from an older version",
    "DirtyTasks",
  ]);
  assert.deepEqual(h.ticked(), [false, false, true]);
  await h.click("Import");
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1))), {
    mode: "backupImport",
    path: OLDER.path,
    plugins: ["dirtyTasks"],
  });
  assert.match(h.text(), /Backup imported/);
  assert.match(h.text(), /DirtyTasks: back to /);
  await h.click("Reload page");
  assert.deepEqual([h.seen.reloads, h.seen.closed], [1, 0], "the page may not stay with the settings from before");
});

test("another folder is searched for backups", async () => {
  const h = await openWindow({ backupList: ({ folder }) => ({ backups: folder === "E:\\" ? [OLDER] : [] }) });
  assert.match(h.text(), /No backup in this folder/);
  assert.equal(h.button("Import").props.disabled, true);
  await h.click("Other folder…");
  await assert.rejects(h.seen.folder.onSelect("F:\\"), /No backup in this folder/, "the folder window stays open");
  await h.seen.folder.onSelect("E:\\");
  await h.settle();
  assert.deepEqual(h.labels().length, 3);
});

test("a failure is shown and changes nothing on the page", async () => {
  let fail = true;
  const h = await openWindow({
    backupContents: ({ path }) =>
      path === OLDER.path ? new Error("This backup is damaged") : { plugins: CONTENTS[path] },
    backupImport: () => (fail ? new Error("The import failed") : {}),
  });
  await h.choose(OLDER.path);
  assert.match(h.text(), /This backup is damaged/);
  assert.deepEqual(h.labels(), []);
  await h.choose(NEWEST.path);
  assert.doesNotMatch(h.text(), /damaged/);
  await h.tick("DirtyTasks");
  await h.click("Import");
  assert.match(h.text(), /The import failed/);
  fail = false;
  await h.click("Import");
  assert.match(h.text(), /Backup imported/);
  const cancelled = await openWindow();
  await cancelled.click("Cancel");
  assert.deepEqual([cancelled.seen.closed, cancelled.seen.reloads], [1, 0]);
});

/** The General tab. DirtyTasks counts as installed once it has registered its settings. */
async function general({ tasks }) {
  const h = createHubHarness();
  h.window.location.search = "?plugin=dirtyPlugins";
  h.load();
  if (tasks) h.window.DirtyPlugins.registerSettingsPanel("dirtyTasks", () => null);
  await h.settle();
  const field = () => h.nodes(node => node.type === "input" && node.props.id === "dirty-plugins-backup-folder")[0];
  const button = name => h.nodes(node => node.type === "button" && node.children.flat().join("").includes(name))[0];
  return { ...h, field, button };
}

test("General shows and resets the backup folder, with or without DirtyTasks", async () => {
  for (const tasks of [true, false]) {
    const h = await general({ tasks });
    assert.equal(h.field().props.value, "D:\\backups");
    assert.equal(/DirtyTasks saves its backups/.test(h.text()), tasks, "the note is only for people with DirtyTasks");
    assert.doesNotMatch(h.text(), /are lost with it/);
    h.button("Use Stash").props.onClick();
    await h.settle();
    assert.equal(h.field().props.value, "C:\\stash");
    assert.equal(h.button("Use Stash"), undefined);
    assert.match(h.text(), /in Stash's own folder and are lost with it/);
    h.button("Create backup").props.onClick();
    await h.settle();
    assert.match(h.text(), /Backup saved\./);
  }
});
