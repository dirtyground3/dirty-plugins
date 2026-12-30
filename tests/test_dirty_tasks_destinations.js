"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { createOrganizationHarness } = require("./tasks_organization_harness");
const { findAll, text } = require("./ui_harness");
const { requireSource } = require("./plugin_paths");
const { previewSlice } = requireSource("DirtyTasks", "src/organization/domain/preview.ts");

const sceneFilter = {
  scene: { organized: false, tags: { modifier: "INCLUDES", value: ["11"] } },
  find: { q: "example", sort: "date", direction: "DESC" },
  query: "q=example&c=first&c=second&page=4",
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
  const h = createOrganizationHarness({
    settings: { moveEnabled: true, hierarchyLevels: ["{year}"] },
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
  // A new rule starts with the default filters and no folder levels, above the one that takes every other scene.
  assert.equal(h.control("Rule 1 · Folder level 1"), undefined);
  assert.equal(h.control("Rule 2 · Folder level 1").props.value, "{year}");
  assert.match(text(h.tree), /All other scenes/);
  assert.equal(h.button("Save").props.disabled, false);
  h.nodes(n => n.props.ariaLabel === "Move rule 1 down")[0].props.onClick();
  await h.flush();
  assert.match(text(h.tree), /Only the last rule can go without a filter/);
  assert(h.button("Run…").props.disabled);
  assert(h.button("Save").props.disabled);
  await h.click("Choose filter");
  const modal = h.nodes(n => n.type === "SceneFilterEditor" && n.props.open)[0];
  modal.props.onChange(sceneFilter);
  modal.props.onClose();
  await h.flush();
  assert.equal(h.button("Save").props.disabled, false, "the second rule has the default filter");
  assert.match(text(h.tree), /StashID is set · Organized: yes/);
  h.nodes(n => n.type === "Button" && text(n) === "Edit filter")[1].props.onClick();
  await h.flush();
  const second = h.nodes(n => n.type === "SceneFilterEditor" && n.props.open)[0];
  second.props.onChange({ find: { q: "another" }, scene: {}, query: "q=another" });
  second.props.onClose();
  await h.flush();
  assert.equal(h.button("Run…").props.disabled, false);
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
  assert(h.button("Run…").props.disabled);
  await h.change("Rule 2 · Folder level 1", "{year}");
  assert(h.nodes(n => n.props.ariaLabel === "Move rule 2 · folder level 2 down")[0].props.disabled);
  await h.click("Save");
  const saved = h.writes.at(-1);
  assert.deepEqual(saved.moveRules, [
    {
      name: "",
      condition: { find: { q: "another" }, scene: {}, query: "q=another" },
      requireVariables: true,
      destinationRoot: roots[1],
      hierarchyLevels: [],
    },
    { name: "Studios", condition: sceneFilter, destinationRoot: "", hierarchyLevels: ["{year}", "{studio}"] },
  ]);
  await h.unmount();
});

test("reapplying a filter with Stash's default sorting preserves approval and restoring it undoes a real change", async () => {
  const h = await editor({
    settings: {
      moveEnabled: true,
      moveRequireStashId: true,
      automationMode: "scan",
      approvedStrategyHash: "a".repeat(64),
    },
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

test("counts and one random example per rule update automatically without saving", async () => {
  const h = await editor({
    settings: {
      moveRules: [
        { ...makeRule(), requireVariables: true },
        { ...makeRule(), name: "Second" },
      ],
    },
    operation: args => ({
      rules: [
        {
          count: 2,
          example: {
            scene_id: "8",
            source_path: "/old/clip.mp4",
            destination_path: "/new/" + args.settings.moveRules[0].hierarchyLevels[0] + "/clip.mp4",
          },
        },
        { count: 0, example: null },
      ],
      total: 3,
      unmatched: 1,
    }),
  });
  assert.equal(h.button("Use default filters"), undefined);
  assert.equal(h.button("Show random examples"), undefined);
  assert.equal(h.button("Shuffle examples"), undefined);
  assert.match(text(h.tree), /Counting scenes/);
  assert(
    h.nodes(n => n.props.role === "img" && n.props.title.includes("missing variables appear as “Unknown”")).length,
  );
  await h.tick();
  assert.equal(h.calls.length, 1, "both rules use one request");
  assert.equal(h.calls[0].mode, "ruleSummary");
  assert.equal(h.calls[0].action, "move");
  assert.match(text(h.tree), /Matches 2 of 3 scenes \(66.7%\)/);
  assert.match(text(h.tree), /Matches 0 of 3 scenes \(0%\)/);
  assert.match(text(h.tree), /No match · 1 of 3 scenes \(33.3%\)/);
  assert.match(text(h.tree), /\/old\/clip.mp4/);
  assert.equal(h.nodes(n => n.props.className === "dirty-tasks-organization-example").length, 1);
  await h.change("Name of rule 1", "New name");
  await h.tick();
  assert.equal(h.calls.length, 1, "renaming a rule does not query the library");
  await h.toggle("Require all variables used by this rule", false);
  await h.change("Rule 1 · Folder level 1", "Archive");
  assert.doesNotMatch(text(h.tree), /\/old\/clip.mp4/);
  await h.tick();
  assert.match(text(h.tree), /\/new\/Archive\/clip.mp4/);
  assert.equal(h.calls.at(-1).settings.moveRules[0].requireVariables, undefined);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].seed, h.calls[1].seed);
  assert.equal(h.writes.length, 0);
  assert.equal(h.requests.length, 0);
  await h.unmount();
});

test("a rule can leave out a scene's other files", async () => {
  for (const [key, label, row] of [
    ["moveRules", "Move only primary files", ""],
    ["renameRules", "Rename only primary files", "Rename files"],
  ]) {
    const { condition, hierarchyLevels } = makeRule();
    const h = await editor({
      settings: {
        moveEnabled: true,
        moveRules: [{ condition, hierarchyLevels }],
        renameEnabled: true,
        renameRules: [{ condition, pattern: "{title}" }],
      },
    });
    if (row) h.nodes(n => n.type === "button" && text(n).startsWith(row))[0].props.onClick();
    await h.flush();
    const toggle = () => h.nodes(n => n.type === "SettingsToggle" && text(n.props.label) === label)[0].props;
    assert.equal(toggle().checked, false);
    assert(h.nodes(n => n.props.role === "img" && n.props.title.includes("Nothing is overwritten")).length);
    await h.toggle(label, true);
    await h.click("Save");
    assert.equal(h.writes.at(-1)[key][0].primaryOnly, true);
    assert.equal(toggle().checked, true, "the saved option is read back");
    await h.toggle(label, false);
    await h.click("Save");
    assert.equal("primaryOnly" in h.writes.at(-1)[key][0], false, "off leaves the rule as it was");
    await h.unmount();
  }
});

test("stale counts and examples cannot replace the latest draft", async () => {
  const requests = [];
  const h = await editor({ operation: () => new Promise(resolve => requests.push(resolve)) });
  await h.tick();
  await h.change("Folder level 1", "New");
  await h.tick();
  assert.equal(requests.length, 1, "full-library counts run one at a time");
  requests[0]({
    rules: [{ count: 1, example: { scene_id: "1", source_path: "old", destination_path: "stale" } }],
    total: 1,
    unmatched: 0,
  });
  await h.flush();
  assert.doesNotMatch(text(h.tree), /stale|100%/);
  requests[1]({ rules: [{ count: 0, example: null }], total: 1, unmatched: 1 });
  await h.flush();
  assert.match(text(h.tree), /No match · 1 of 1 scene \(100%\)/);
  await h.unmount();
});

test("filename counts handle empty libraries and explain the missing-value policy", async () => {
  const h = await editor({ operation: () => ({ rules: [{ count: 0, example: null }], total: 0, unmatched: 0 }) });
  h.nodes(n => n.type === "button" && text(n).startsWith("Rename files"))[0].props.onClick();
  await h.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].action, "rename");
  assert.match(text(h.tree), /No match · 0 of 0 scenes \(0%\)/);
  assert(h.nodes(n => n.props.title?.includes("missing variables are skipped in filenames")).length);
  await h.unmount();
});

test("a single rule can filter scenes and rejects invalid characters without changing the saved folder", async () => {
  const h = await editor({ settings: { moveEnabled: true, moveRules: [makeRule()] } });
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
    assert.equal(h.button("Run…").props.disabled, false);
  }
  assert.equal(h.writes.length, 0);
  await h.unmount();
});

test("the preview names each file's rule and offers no other destination, and queues only the reviewed plan", async () => {
  const h = await editor({
    settings: { moveEnabled: true, automationMode: "scan", moveRules: [makeRule()] },
    operation: args => ({
      settings: args.settings,
      strategy_hash: "a".repeat(64),
      plan_digest: "b".repeat(64),
      summary: { ready: 1, moves: 1, cross_source: 1 },
      total: 1,
      operations: [
        {
          file_id: "17",
          scene_id: "9",
          status: "ready",
          source_path: "/current/clip.mp4",
          destination_path: "/archive/Example/2025/clip.mp4",
          destination_rule: 1,
          cross_source: true,
          actions: ["move"],
          warnings: [],
        },
      ],
    }),
  });
  await h.click("Run…");
  await h.click("Show files");
  const table = h.nodes(n => n.type === "table")[0];
  assert.match(text(table), /Between sources\/archive\/Example\/2025\/clip.mp4Archive/);
  assert.equal(findAll(table, n => n.type === "select").length, 0);
  await h.click("Approve…");
  await h.click("Approve and run now");
  assert.equal(h.requests.at(-1).variables.args.expectedPlanDigest, "b".repeat(64));
  assert.equal(h.writes[0].approvedStrategyHash, "a".repeat(64));
  assert.equal(h.writes[0].moveRules[0].destinationRoot, roots[1]);
  await h.unmount();
});

test("capture mode hides source paths and private filter details", async () => {
  const h = await editor({
    capture: true,
    settings: { moveRules: [makeRule(), { ...makeRule(), destinationRoot: roots[0] }] },
  });
  await h.tick();
  assert.equal(h.calls.length, 0, "capture mode never requests paths");
  assert.doesNotMatch(text(h.tree), /\/archive|\/library|\/current|example/);
  assert.equal(h.button("Show random examples"), undefined);
  await h.unmount();
});

test("the preview can list only the files that move between sources", () => {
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

test("filename rules use their own filters and patterns, and the first matching rule wins", async () => {
  const h = await editor({
    settings: { moveEnabled: false, renameEnabled: true, renamePattern: "{title}", renameRequireStashId: true },
  });
  h.nodes(n => n.type === "button" && text(n).startsWith("Rename files"))[0].props.onClick();
  await h.flush();
  assert.match(text(h.tree), /StashID is set → \{title\}\.ext/, "the former Stash ID requirement is the rule's filter");
  assert.equal(h.control("Filename pattern").props.value, "{title}");
  assert.match(text(h.tree), /Advanced · automatic length · separator “-”/);
  const length = () => {
    const field = h.nodes(n => n.type === "Field" && n.props.label === "Maximum filename length")[0];
    return findAll(field, n => n.type === "input")[0].props;
  };
  assert.equal(length().value, "", "an empty length follows the server's system");
  length().onChange({ target: { value: "120" } });
  await h.flush();
  assert.match(text(h.tree), /Advanced · max 120 characters/);
  length().onChange({ target: { value: "" } });
  await h.flush();
  assert.match(text(h.tree), /Advanced · automatic length/);
  await h.click("+ Add filename rule");
  assert.equal(h.control("Filename rule 2 · Filename pattern").props.value, "{title}");
  await h.change("Filename rule 2 · Filename pattern", "");
  assert(h.button("Save").props.disabled, "an empty pattern blocks saving");
  assert.match(text(h.tree), /Complete the rules in Move into folders and Rename files/);
  await h.change("Filename rule 2 · Filename pattern", "{date} {title}");
  const filters = h.nodes(n => n.type === "SceneFilterEditor");
  filters[filters.length - 1].props.onChange({ scene: { organized: true }, find: {}, query: "c=organized" });
  await h.flush();
  await h.change("Name of filename rule 2", "Organized");
  assert.match(text(h.tree), /2 rules · Rule 1, Organized/);
  await h.click("Save");
  const saved = h.writes.at(-1);
  assert.equal(saved.renamePattern, undefined, "filename rules replace the single pattern");
  assert.deepEqual(
    copy(saved.renameRules).map(rule => [rule.name, rule.pattern, rule.condition.query]),
    [
      ["", "{title}", "c=%28%22type%22%3A%22stash_id_endpoint%22%2C%22modifier%22%3A%22NOT_NULL%22%29"],
      ["Organized", "{date} {title}", "c=organized"],
    ],
  );
  await h.unmount();
});
