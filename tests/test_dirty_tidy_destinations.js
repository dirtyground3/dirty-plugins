"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createTidyHarness } = require("./tidy_harness");
const { text } = require("./ui_harness");
const { requireSource } = require("./plugin_paths");
const { createWorkflow } = requireSource("DirtyTasks", "src/organization/workflow.ts");
const { previewSlice } = requireSource("DirtyTasks", "src/organization/domain/preview.ts");

const sceneFilter = {
  scene: { organized: false, tags: { modifier: "INCLUDES", value: ["11"] } },
  find: { q: "example", sort: "date", direction: "DESC" },
  query: "q=example&c=first&c=second&page=4",
  all: false,
};
const roots = ["/current", "/archive", "/library"];
const makeRule = () => ({
  name: "Archive",
  condition: sceneFilter,
  destinationRoot: roots[1],
  hierarchyLevels: ["{studio}", "{year}"],
});
const copy = v => JSON.parse(JSON.stringify(v));
async function editor(options = {}) {
  const h = createTidyHarness({
    settings: { hierarchyLevels: ["{year}"] },
    roots: [...roots.map(path => ({ path })), { path: "/images", excludeVideo: true }],
    ...options,
  });
  h.load();
  await h.flush();
  h.nodes(n => n.type === "button" && text(n).startsWith("Move into folders"))[0].props.onClick();
  await h.flush();
  h.control = label => h.nodes(n => n.props["aria-label"] === label)[0];
  h.change = async (label, value) => {
    h.control(label).props.onChange({ target: { value } });
    await h.flush();
  };
  return h;
}

test("move rules use the native scene dialog, names, compound criteria, destinations and order", async () => {
  const h = await editor();
  assert.match(text(h.tree), /All scenes → Current source \/ \{year\}/);
  assert(!text(h.tree).includes("/images"));
  await h.click("+ Add destination rule");
  // A new rule starts empty instead of copying the first, and with two rules each needs a filter.
  assert.equal(h.control("Rule 2 · Folder level 1"), undefined);
  assert(h.button("Preview").props.disabled);
  assert(h.button("Save").props.disabled);
  await h.click("Choose filter");
  const modal = h.nodes(n => n.type === "SceneFilterEditor" && n.props.open)[0];
  modal.props.onChange(sceneFilter);
  modal.props.onClose();
  await h.flush();
  assert(h.button("Save").props.disabled, "the second rule still needs a filter");
  await h.click("Choose filter");
  const second = h.nodes(n => n.type === "SceneFilterEditor" && n.props.open)[0];
  second.props.onChange({ find: { q: "another" }, scene: {}, query: "q=another" });
  second.props.onClose();
  await h.flush();
  assert.equal(h.button("Preview").props.disabled, false);
  const link = h.nodes(n => n.type === "a" && text(n) === "View scenes")[0];
  assert.equal(link.props.href, "/scenes?q=example&c=first&c=second");
  await h.change("Name of rule 1", "Studios");
  await h.click("+ Add folder level");
  await h.change("Rule 1 · Folder level 2", "{studio}");
  await h.change("Rule 2 · Destination source", roots[1]);
  assert.match(text(h.tree), /Final folder \/archive/);
  h.nodes(n => n.props.ariaLabel === "Move rule 1 up")[0].props.disabled || assert.fail("first rule cannot move up");
  h.nodes(n => n.props.ariaLabel === "Move rule 2 up")[0].props.onClick();
  await h.flush();
  await h.change("Rule 2 · Folder level 1", "a/b");
  assert.match(text(h.tree), /One folder per level/);
  assert.equal(h.control("Rule 2 · Folder level 1").props.value, "{year}", "a rejected paste leaves the level intact");
  assert(h.button("Save").props.disabled, "invalid folder names block saving");
  assert(h.button("Preview").props.disabled);
  await h.change("Rule 2 · Folder level 1", "{year}");
  assert(h.nodes(n => n.props.ariaLabel === "Move rule 2 · folder level 2 down")[0].props.disabled);
  await h.click("Save");
  const saved = h.writes.at(-1);
  assert.deepEqual(saved.moveRules, [
    {
      name: "",
      condition: { find: { q: "another" }, scene: {}, query: "q=another" },
      destinationRoot: roots[1],
      hierarchyLevels: [],
    },
    { name: "Studios", condition: sceneFilter, destinationRoot: "", hierarchyLevels: ["{year}", "{studio}"] },
  ]);
  await h.unmount();
});

test("reapplying a filter with Stash's default sorting preserves approval and restoring it undoes a real change", async () => {
  const h = await editor({
    settings: { moveRequireStashId: true, automationMode: "scan", approvedStrategyHash: "a".repeat(64) },
  });
  async function apply(condition) {
    await h.click("Edit filter");
    const dialog = h.nodes(n => n.type === "SceneFilterEditor" && n.props.open)[0];
    dialog.props.onChange(condition);
    dialog.props.onClose();
    await h.flush();
  }
  const original = h.nodes(n => n.type === "SceneFilterEditor")[0].props.value;
  const sorted = {
    ...original,
    scene: { stash_id_endpoint: { modifier: "NOT_NULL", endpoint: "" } },
    find: { sort: "date", direction: "ASC" },
    query: original.query + "&sortby=date&sortdir=asc",
    all: false,
  };
  await apply(sorted);
  assert.equal(h.dirty.at(-1), false);
  assert.match(text(h.tree), /Approved/);
  await apply({ ...sorted, find: { ...sorted.find, q: "changed" } });
  assert.equal(h.dirty.at(-1), true);
  assert.match(text(h.tree), /Needs approval/);
  await apply(sorted);
  assert.equal(h.dirty.at(-1), false);
  assert.match(text(h.tree), /Approved/);
  assert.equal(h.writes.length, 0);
  await h.unmount();
});

test("a single rule can filter scenes and rejects invalid characters without changing the saved folder", async () => {
  const h = await editor({ settings: { moveRules: [makeRule()] } });
  assert(h.button("Edit filter"));
  for (const invalid of ["{studio}/", "{studio}\\", "{bad/name}", "{studio}?", "D:"]) {
    await h.change("Folder level 1", invalid);
    const level = h.control("Folder level 1");
    assert.equal(level.props.value, "{studio}");
    assert.equal(level.props["aria-invalid"], "true");
    assert.equal(h.dirty.at(-1), false);
    level.props.onBlur();
    await h.flush();
    assert.equal(h.control("Folder level 1").props["aria-invalid"], undefined);
    assert.equal(h.button("Preview").props.disabled, false);
  }
  assert.equal(h.writes.length, 0);
  await h.unmount();
});

test("overriding one file requires an updated preview, does not approve automation, and queues only the reviewed plan", async () => {
  const h = await editor({
    settings: { automationMode: "scan", moveRules: [makeRule()] },
    operation: args => ({
      roots,
      settings: args.settings,
      overrides: args.overrides,
      strategy_hash: "a".repeat(64),
      plan_digest: (args.overrides["17"] ? "c" : "b").repeat(64),
      summary: { ready: 1, moves: 1, cross_source: 1 },
      total: 1,
      operations: [
        {
          file_id: "17",
          scene_id: "9",
          status: "ready",
          source_path: "/current/clip.mp4",
          destination_path: (args.overrides["17"] || "/archive") + "/Example/2025/clip.mp4",
          can_route: true,
          destination_rule: 1,
          cross_source: true,
          actions: ["move"],
          warnings: [],
        },
      ],
    }),
  });
  await h.click("Preview");
  await h.click("Show files");
  assert.match(text(h.tree), /Between sources/);
  await h.change("Destination for file 17", roots[2]);
  assert.equal(h.button("Run 1 operation…"), undefined);
  assert.equal(h.writes.length, 0);
  await h.click("Update preview");
  assert.deepEqual(h.calls.at(-1).overrides, { 17: roots[2] });
  assert.match(text(h.tree), /\/library\/Example\/2025\/clip.mp4/);
  await h.click("Run 1 operation…");
  assert.equal(h.button("Approve without running"), undefined);
  await h.click("Run now");
  assert.equal(h.requests.at(-1).variables.args.expectedPlanDigest, "c".repeat(64));
  assert.equal(h.writes[0].approvedStrategyHash, "");
  assert.equal(h.writes[0].overrides, undefined);
  assert.equal(h.writes[0].moveRules[0].destinationRoot, roots[1]);
  await h.unmount();
});

test("capture mode hides source paths and private filter details", async () => {
  const h = await editor({
    capture: true,
    settings: { moveRules: [makeRule(), { ...makeRule(), destinationRoot: roots[0] }] },
  });
  assert.doesNotMatch(text(h.tree), /\/archive|\/library|\/current|example/);
  await h.unmount();
});

test("failed override preview cannot run the previous plan and strategy edits clear all overrides", async () => {
  const calls = [];
  const w = createWorkflow(
    {},
    {
      runPreview: async (settings, overrides) => {
        if (Object.keys(overrides).length) throw Error("Unavailable");
        return { settings, overrides, strategy_hash: "a", plan_digest: "b", operations: [], summary: { ready: 1 } };
      },
      configurePlugin: async () => calls.push("save"),
      queueExecution: async () => calls.push("run"),
    },
  );
  await w.generatePreview();
  w.overrideDestination("1", roots[1]);
  await w.generatePreview();
  w.openConfirmation();
  await w.applyPlan(true);
  assert.equal(w.state.confirming, false);
  assert.deepEqual(calls, []);
  w.changed({ moveRules: [{ ...makeRule(), destinationRoot: roots[2] }] });
  assert.equal(w.state.preview, null);
  assert.deepEqual(copy(w.state.overrides), {});
  const result = previewSlice(
    {
      operations: [
        { status: "ready", cross_source: true },
        { status: "blocked", cross_source: true },
        { status: "ready" },
      ],
    },
    "cross_source",
    1,
  );
  assert.equal(result.total, 1);
});
