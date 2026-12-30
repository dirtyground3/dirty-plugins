"use strict";
const assert = require("node:assert/strict"),
  { requireSource } = require("./plugin_paths");
const a = requireSource("DirtyTasks", "src/organization/domain/settings.ts");
const clean = value => JSON.parse(JSON.stringify(value));
const defaults = {
  moveEnabled: false,
  moveRules: [
    {
      name: "",
      condition: { scene: {}, find: {}, query: "" },
      destinationRoot: "",
      hierarchyLevels: ["{studio}", "{year}"],
    },
  ],
  renameEnabled: false,
  renameRules: [{ name: "", condition: { scene: {}, find: {}, query: "" }, pattern: "{date} - {studio} - {title}" }],
  maxFilenameLength: 0,
  multiValueSeparator: "-",
  automationMode: "manual",
  tagUpdateEnabled: false,
  taggerEndpoint: "",
  tagUpdateMode: "merge",
  tagCreateMissing: true,
  performerUpdateEnabled: false,
  performerEndpoint: "",
  performerUpdateMode: "merge",
  performerSkippedFields: [],
  approvedStrategyHash: "",
};
assert.deepEqual(
  clean(a.settingsFromConfiguration(undefined)),
  defaults,
  "missing configuration uses the shared defaults",
);

const canonical = a.settingsFromConfiguration({
  hierarchyLevels: ["  {studio} ", "", " {year}"],
  renamePattern: "  {title}  ",
  maxFilenameLength: "250",
  multiValueSeparator: "abcdefghijklmnop",
  automationMode: " Scan ",
  moveEnabled: "yes",
  tagUpdateEnabled: "yes",
  taggerEndpoint: " https://stashdb.org/graphql ",
  tagUpdateMode: "replace",
  performerUpdateEnabled: "yes",
  performerEndpoint: " https://stashdb.org/graphql ",
  performerUpdateMode: "everything",
  performerSkippedFields: ["urls", "name", "career", "urls"],
});
assert.deepEqual(clean(canonical.moveRules[0].hierarchyLevels), ["{studio}", "{year}"]);
assert.equal(canonical.renameRules[0].pattern, "{title}");
assert.equal(canonical.maxFilenameLength, 250);
assert.equal(canonical.multiValueSeparator, "abcdefghij");
assert.equal(canonical.automationMode, "scan");
assert.equal(canonical.moveEnabled, true);
assert.equal(canonical.tagUpdateEnabled, true);
assert.equal(canonical.taggerEndpoint, "https://stashdb.org/graphql");
assert.equal(canonical.tagUpdateMode, "replace");
assert.equal(canonical.performerUpdateEnabled, true);
assert.equal(canonical.performerEndpoint, "https://stashdb.org/graphql");
assert.equal(canonical.performerUpdateMode, "merge", "unknown modes fall back to Merge");
assert.deepEqual(clean(canonical.performerSkippedFields), ["career", "urls"], "only known details, in menu order");
assert.equal(a.settingsFromConfiguration({ taggerEndpoint: [] }).taggerEndpoint, "");

// The backend must never see different values than the panel shows: an explicit
// empty list stays empty instead of reverting to the defaults it would never plan with.
const empties = a.settingsFromConfiguration({
  hierarchyLevels: [],
  renamePattern: "",
  multiValueSeparator: null,
  maxFilenameLength: null,
});
assert.deepEqual(clean(empties.moveRules[0].hierarchyLevels), []);
assert.equal(empties.renameRules[0].pattern, "");
assert.equal(empties.multiValueSeparator, "-");
assert.equal(empties.maxFilenameLength, 0);

assert.deepEqual(
  clean(a.settingsFromConfiguration({ hierarchyLevels: null }).moveRules[0].hierarchyLevels),
  ["{studio}", "{year}"],
  "a missing list falls back to the defaults, but an explicit empty list does not",
);

// Adopting the server's normalized settings and normalizing again is a no-op.
assert.deepEqual(clean(a.settingsFromConfiguration(canonical)), clean(canonical));
assert.deepEqual(clean(a.settingsFromConfiguration(empties)), clean(empties));
assert.deepEqual(
  clean(a.settingsFromConfiguration(JSON.stringify(canonical))),
  defaults,
  "pre-1.0 JSON-string configurations are not parsed",
);

const { groupVariables, previewSlice } = requireSource("DirtyTasks", "src/organization/domain/preview.ts");
const groups = groupVariables([
  ["studio", "Studio name", "Studio"],
  ["year", "Year", "Date"],
  ["parent_studio", "Parent studio", "Studio"],
]);
assert.deepEqual(
  groups.map(group => [group.header, group.variables.map(variable => variable[0])]),
  [
    ["Studio", ["studio", "parent_studio"]],
    ["Date", ["year"]],
  ],
);
const operations = Array.from({ length: 120 }, (_, index) => ({
  file_id: String(index),
  status: index < 65 ? "ready" : "blocked",
  actions: index % 2 ? ["move"] : ["rename"],
}));
const page = previewSlice({ operations }, "ready", 2);
assert.equal(page.total, 65);
assert.equal(page.pages, 2);
assert.equal(page.visible.length, 15);
assert.equal(page.visible[0].file_id, "50");
assert.equal(previewSlice({ operations }, "move", 1).total, 60);
assert.equal(previewSlice(null, "all", 1).pages, 1);
assert.deepEqual(a.parseLevels([" {year} ", null, "", 0, { template: "{studio}" }, " {title} "]), [
  "{year}",
  "{title}",
]);
assert.deepEqual(
  a.parseLevels('["{title}"]'),
  defaults.moveRules[0].hierarchyLevels,
  "pre-1.0 JSON-string levels are not parsed",
);
// The former "only scenes with a Stash ID" becomes the lone rule's Stash filter; saved rules are kept as they are.
const legacy = a.settingsFromConfiguration({
  moveRequireStashId: true,
  destinationRoot: "/archive",
  hierarchyLevels: ["{year}"],
});
assert.deepEqual(clean(legacy.moveRules), [
  {
    name: "",
    condition: {
      scene: { stash_id_endpoint: { modifier: "NOT_NULL" } },
      find: {},
      query: "c=%28%22type%22%3A%22stash_id_endpoint%22%2C%22modifier%22%3A%22NOT_NULL%22%29",
    },
    destinationRoot: "/archive",
    hierarchyLevels: ["{year}"],
  },
]);
assert.equal(a.settingsFromConfiguration({ moveRules: [], hierarchyLevels: ["{year}"] }).moveRules.length, 0);
// The former rename pattern and "only scenes with a Stash ID" become the lone filename rule.
const legacyRename = a.settingsFromConfiguration({ renamePattern: " {title} ", renameRequireStashId: true });
assert.deepEqual(clean(legacyRename.renameRules), [
  { name: "", condition: clean(legacy.moveRules[0].condition), pattern: "{title}" },
]);
const renameRules = a.settingsFromConfiguration({
  renamePattern: "ignored",
  renameRules: [{ name: " Mine ", condition: { scene: { organized: true } }, pattern: " {date} " }, null],
}).renameRules;
assert.deepEqual(clean(renameRules), [
  { name: "Mine", condition: { scene: { organized: true }, find: {}, query: "" }, pattern: "{date}" },
  { name: "", condition: { scene: {}, find: {}, query: "" }, pattern: "" },
]);
assert.equal(a.renameRuleError(a.newRenameRule(true), false), "");
for (const create of [a.newRule, a.newRenameRule]) {
  const [first, second] = a.addRule(a.addRule([], create), create);
  assert.deepEqual(first.condition.scene, { stash_id_endpoint: { modifier: "NOT_NULL" }, organized: true });
  assert.deepEqual(second.condition, { scene: {}, find: {}, query: "" }, "only the first rule starts with filters");
  assert(first.requireVariables && second.requireVariables);
}
assert.match(a.renameRuleError(a.newRenameRule(false), false), /Only the last rule/);
assert.match(a.renameRuleError({ ...a.newRenameRule(true), pattern: " " }, true), /filename pattern/);
assert.equal(a.patternError({ ...a.newRenameRule(true), pattern: "{title}" }), "");
const unfiltered = a.newRule(false);
assert.equal(a.ruleError(unfiltered, true), "", "the last rule may take every other scene");
assert.match(a.ruleError(unfiltered, false), /Only the last rule/);
const filtered = a.newRule(true);
const names = rules => rules.map(rule => (rule === unfiltered ? "all others" : rule === filtered ? "filtered" : "new"));
assert.deepEqual(names(a.addRule([filtered, unfiltered], a.newRule)), ["filtered", "new", "all others"]);
assert.deepEqual(names(a.addRule([filtered], a.newRule)), ["filtered", "new"]);
assert.deepEqual(names(a.addRule([unfiltered], a.newRule)), ["new", "all others"]);
assert.deepEqual(a.addRule([unfiltered], a.newRule)[0].condition, filtered.condition, "it is the first rule now");
assert.match(a.ruleError({ ...legacy.moveRules[0], hierarchyLevels: ["{studio}/{year}"] }, false), /instead of “\/”/);
assert.equal(a.levelError("{title} - {year}"), "");
assert.match(a.levelError("a\\b"), /instead of/);
assert.match(a.levelError("What?"), /cannot contain/);
assert.match(a.levelError("{studio/year}"), /One folder per level/);
assert.match(a.levelError("{title:year}"), /cannot contain/);
for (const [value, expected] of [
  [15, 16],
  [256, 255],
  [123.7, 123],
  ["123.7", 0],
  [Infinity, 0],
  [0, 0],
  ["0", 0],
  [" -20 ", 16],
])
  assert.equal(a.parseMaxFilenameLength(value), expected);
for (const [value, expected] of [
  ["no", false],
  ["OFF", false],
  ["yes", true],
  ["unknown", true],
  [null, false],
  [0, false],
])
  assert.equal(a.parseBoolean(value, false), expected);
assert.equal(
  a.settingsFromConfiguration({ approvedStrategyHash: "A".repeat(64) }).approvedStrategyHash,
  "a".repeat(64),
);
assert.equal(a.settingsFromConfiguration({ approvedStrategyHash: "invalid" }).approvedStrategyHash, "");
console.log("DirtyTasks typed normalization, grouping and preview pagination passed");
