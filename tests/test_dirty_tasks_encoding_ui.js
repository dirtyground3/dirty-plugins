"use strict";

const assert = require("node:assert/strict");
const { requireSource, runSource } = require("./plugin_paths");
const { createTasksHarness } = require("./tasks_harness");
const { text } = require("./ui_harness");
const rules = requireSource("DirtyTasks", "src/encoding/domain/rules.ts");
const { promise, stateTone } = requireSource("DirtyTasks", "src/encoding/domain/workflow.ts");
const profile = { ...rules.newProfile(), name: "Fixture profile" };
const rule = { ...rules.newRule(), condition: { all: true }, name: "Fixture rule", profile: profile.id };
const settings = { profiles: [profile], rules: [rule] };
const file = {
  id: "op",
  sceneId: "1",
  title: "Synthetic",
  source: "synthetic.mp4",
  rule: { ...profile, ...rule },
  status: "ready",
  dimensions: [320, 180],
  savings: 100,
};
const preview = {
  id: "preview",
  status: "ready",
  total: 16,
  page: 1,
  pages: 2,
  operations: [file],
  counts: { ready: 1, unchanged: 12, blocked: 3 },
  readyActions: { repair: 0 },
  skipReasons: [
    ["Already at or below target bitrate", 12],
    ["Scene has files shared with another scene", 3],
  ],
};
const run = { id: "run", status: "running", total: 1, page: 1, pages: 1, operations: [file] };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

async function close(h) {
  h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === "Close")[0].props.onClick();
  await h.flush();
}

/** Opens a rule or profile by clicking its row, which shows every setting at once. */
async function open(h, name) {
  const row = h.nodes(node => node.type === "button" && node.props.className === "dirty-ui-row-summary");
  row.find(node => text(node).includes(name)).props.onClick();
  await h.flush();
}

async function editingAndSaving() {
  const h = createTasksHarness({ settings, preview });
  h.load();
  await h.flush();
  assert.equal(h.dirty.at(-1), false);
  assert(h.nodes(node => node.type === "Metric" && node.props.label === "Estimated size difference").length);
  assert.equal(h.nodes(node => node.type === "table").length, 0);
  assert.equal(
    text(h.nodes(node => node.props?.className === "dirty-tasks-encoding-skipped")[0]),
    "Why 15 files were skipped12 Already at or below target bitrate3 Scene has files shared with another scene",
  );
  await h.click("Show files");
  assert.equal(h.nodes(node => node.type === "table").length, 1);
  const menu = h.nodes(node => node.type === "ActionMenu" && /^Actions for/.test(node.props.ariaLabel))[0];
  assert.deepEqual(
    Array.from(menu.props.items, item => item.label),
    ["Move up", "Move down", "Duplicate", "Delete rule"],
  );
  await open(h, "Fixture rule");
  const labels = Array.from(
    h.nodes(node => node.type === "Field"),
    node => node.props.label,
  );
  assert.deepEqual(labels.slice(0, 2), ["Name", "Profile"]);
  assert(!labels.includes("Quality"), "a rule only chooses a filter and a profile");
  await open(h, "balanced · 1 rule");
  assert(h.nodes(node => node.type === "Field" && node.props.label === "Quality").length);
  assert.equal(h.nodes(node => node.type === "Field" && /bitrate/i.test(node.props.label)).length, 0);
  await h.field("Quality", "custom");
  await h.field("Video bitrate (Mbps)", "");
  assert.equal(h.dirty.at(-1), true);
  assert.equal(h.button("Run…").props.disabled, true);
  assert.equal(h.nodes(node => node.type === "SaveStatus")[0].props.state, "invalid");
  await h.advance(500);
  assert.equal(h.writes.length, 0, "invalid raw input cannot persist");
  const raw = h.nodes(node => node.type === "input" && node.props.type === "number")[0];
  assert.equal(raw.props.value, "", "keep the invalid input visible");
  assert.equal(
    h.nodes(node => node.type === "SettingsSection" && node.props.title === "Preview").length,
    0,
    "edits invalidate the preview",
  );
  await h.field("Video bitrate (Mbps)", "2.5");
  await h.advance(500);
  assert.equal(h.writes.length, 1);
  assert.equal(
    h.writes[0].profiles[0].mbps,
    "2.5",
    "preserve raw settings representation until the existing backend normalizes it",
  );
  assert.equal(h.dirty.at(-1), false);
  await h.click("Choose filter");
  const filter = h.nodes(node => node.type === "SceneFilterEditor")[0];
  assert.equal(filter.props.open, true);
  const condition = {
    all: false,
    scene: { rating100: { modifier: "GREATER_THAN", value: 50 } },
    find: {},
    query: "c=fixture",
  };
  filter.props.onChange(condition);
  filter.props.onClose();
  await h.flush();
  await h.advance(500);
  const { all: _all, ...saved } = condition;
  assert.deepEqual(
    h.writes.at(-1).rules[0].condition,
    saved,
    "native filter payload remains untouched, without the All flag",
  );
  const updatedMenu = h.nodes(node => node.type === "ActionMenu" && /^Actions for/.test(node.props.ariaLabel))[0];
  updatedMenu.props.items[2].onSelect();
  await h.flush();
  await h.advance(500);
  const duplicated = h.writes.at(-1).rules[1];
  assert.equal(duplicated.enabled, false);
  assert.equal(duplicated.mode, undefined);
  assert.notEqual(duplicated.id, rule.id);
  assert(h.nodes(node => node.type === "option" && node.props.value === "nvenc").length);
  assert.equal(h.calls.filter(call => call.mode === "capabilities").length, 1, "encoders are detected once, unasked");
  h.unmount();
  assert.equal(h.timers.size, 0);
  assert.equal(h.dirty.at(-1), false);
}

async function serializedSavesAndFailures() {
  const first = deferred();
  let saves = 0;
  const h = createTasksHarness({ settings, save: () => (++saves === 1 ? first.promise : Promise.resolve()) });
  h.load();
  await h.flush();
  await h.click("Add rule");
  await h.field("Name", "First draft");
  await h.advance(500);
  assert.equal(h.writes.length, 1);
  await h.field("Name", "Second draft");
  await h.advance(500);
  assert.equal(h.writes.length, 1, "writes are serialized while the first request is in flight");
  first.resolve();
  await h.flush();
  await h.advance(500);
  assert.equal(h.writes.at(-1).rules[1].name, "Second draft");
  assert.equal(h.dirty.at(-1), false);
  await h.field("Name", "Cancelled pending save");
  h.unmount();
  await h.advance(500);
  assert.equal(h.writes.length, 2, "unmount cancels the pending draft save");
  let failure = true;
  const broken = createTasksHarness({
    settings,
    save: async () => {
      if (failure) throw Error("conflict fixture");
    },
  });
  broken.load();
  await broken.flush();
  await broken.click("Add rule");
  await broken.advance(500);
  assert.equal(broken.nodes(node => node.type === "SaveStatus")[0].props.state, "error");
  assert.match(
    text(broken.nodes(node => node.type === "StateView" && /attention/.test(node.props.title))[0].props.detail),
    /conflict fixture/,
  );
  await broken.field("Name", "Blocked draft");
  await broken.advance(500);
  assert.equal(broken.writes.length, 1, "a failed save waits for explicit reload");
  failure = false;
  await broken.click("Reload saved settings");
  await broken.click("Add rule");
  await broken.advance(500);
  assert.equal(broken.writes.length, 2);
  assert.equal(broken.dirty.at(-1), false);
  broken.unmount();
}

async function checkThenRepair() {
  const metric = (h, label) => h.nodes(node => node.type === "Metric" && node.props.label === label)[0]?.props.value;
  const operation = { ...file, savings: 0, rule: { action: "repair", name: "Repair" } };
  const repairs = {
    ...preview,
    operations: [operation],
    readyActions: { repair: 1 },
  };
  const h = createTasksHarness({ settings, preview });
  h.load();
  await h.flush();
  assert.equal(h.button("Check 1 file"), undefined, "offered only when a repair is ready");
  await h.preview({ ...repairs, counts: { ready: 3 }, estimatedSavings: 2048 });
  assert(h.button("Check 1 file") && h.button("Encode 2 files"), "repairs are checked, the other files encoded");
  assert.equal(metric(h, "Estimated size difference"), "2.00 KiB without repairs");
  await h.preview(repairs);
  assert.equal(h.button("Encode 1 file"), undefined, "a repair starts only from what was found");
  assert.deepEqual(
    [metric(h, "Need a repair"), metric(h, "To check in full"), metric(h, "Estimated size difference")],
    ["0 files", "1 file", "Not calculated yet"],
  );
  assert.equal(h.button("Check 1 file").props.tone, "primary");
  assert.equal(h.button("Repair 2 files"), undefined);
  // The preview has already found some; the others still have to be read in full.
  await h.preview({
    ...repairs,
    total: 9,
    counts: { ready: 1, found: 2, unchanged: 5, blocked: 1 },
    healthy: 4,
    repairable: 2,
    replaces: true,
    checkSeconds: 7200,
    skipReasons: [["Too damaged to read", 1]],
  });
  assert.deepEqual(
    ["Need a repair", "To check in full", "No damage found", "Skipped"].map(label => metric(h, label)),
    ["2 files", "1 file", "4 files", "2"],
  );
  assert.equal(metric(h, "Ready"), undefined);
  const about = h.nodes(node => node.props?.title === "Preview")[0].props.status;
  assert(
    about.startsWith("Looked at 9 files and left out those that need no repair or cannot be repaired. Nothing has"),
  );
  assert(
    about.includes("Check reads 1 file in full to find damage inside, which takes about 2 h.") &&
      about.includes("will replace their originals"),
  );
  assert.deepEqual(
    [h.button("Repair 2 files").props.tone, h.button("Check 1 file").props.tone],
    ["primary", "secondary"],
  );
  await h.click("Repair 2 files");
  const repair = h.calls.find(call => call.mode === "startRepair");
  assert.deepEqual([repair.id, repair.expected], [preview.id, 2], "the server compares what the page listed");
  assert(h.button("Check 1 file"), "the preview stays for its check");
  h.calls.length = 0;
  await h.preview(repairs);
  await h.click("Show files");
  assert(text(h.nodes(node => node.type === "table")[0]).includes("Not calculated yet"));
  const check = {
    ...run,
    checkOnly: true,
    status: "completed",
    total: 2,
    counts: { found: 1, unchanged: 1 },
    repairable: 1,
    replaces: true,
    operations: [
      { ...operation, status: "found", reason: "Damaged or cut off" },
      { ...operation, id: "fine", sceneId: "2", status: "unchanged", reason: "No damage found" },
    ],
    fileActions: undefined,
  };
  await h.run(check);
  await h.click("Check 1 file");
  const started = h.calls.find(call => call.mode === "startRun" && call.task === "encoding");
  assert.deepEqual([started.id, started.checkOnly], [preview.id, true]);
  assert(text(h.tree).includes("Damaged or cut off"), "the findings are listed at once");
  assert(h.nodes(node => node.props?.status?.includes("Repaired files will replace their originals.")).length);
  assert.equal(h.button("Make all new files primary"), undefined);
  const choices = h.nodes(
    node => node.type === "SettingsToggle" && /^Include scene/.test(text(node.props.label) || ""),
  );
  assert.equal(choices.length, 1, "only what the check found can be left out");
  await h.click("Repair 1 file");
  assert.equal(h.calls.find(call => call.mode === "startRepair").id, run.id);
  const says = () => h.nodes(node => /^Check/.test(node.props?.title || ""))[0].props.status;
  const later = { ...check, repairable: undefined, replaces: undefined };
  await h.run({ ...later, counts: { repaired: 1, unchanged: 1 } });
  assert.equal(h.button("Repair 1 file"), undefined, "a repaired file is not offered again");
  assert.deepEqual([metric(h, "Repaired"), says()], ["1", "Nothing is left to repair."]);
  await h.run({ ...later, repairable: 1, counts: { repaired: 1, found: 1 } });
  assert.equal(says(), "1 file left to repair.");
  await h.run({ ...later, counts: { failed: 2, unchanged: 1 } });
  assert.equal(says(), "2 files could not be checked. No other file needs a repair.");
  await h.run({ ...later, counts: { unchanged: 3 } });
  assert.equal(says(), "No file needs a repair.");
}

/** The preview and a check can be open together, and scenes may be in both. */
async function separateLists() {
  const found = { ...file, status: "found", rule: { action: "repair", name: "Repair" } };
  const checked = {
    ...run,
    checkOnly: true,
    status: "completed",
    counts: { found: 1 },
    repairable: 1,
    operations: [found],
  };
  const h = createTasksHarness({
    settings,
    preview: { ...preview, operations: [found], counts: { found: 1 }, readyActions: {}, repairable: 1 },
    run: { ...checked, fileActionPending: true, fileAction: { mode: "replaceOriginals", status: "running" } },
  });
  h.load();
  await h.flush();
  await h.advance(2000);
  const closes = () => h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === "Close").length;
  assert.equal(closes(), 0, "a run whose files are still being replaced opens by itself and stays");
  await h.run(checked);
  assert.equal(closes(), 1);
  const lists = () => h.nodes(node => node.type === "SettingsToggle" && /^Include scene/.test(text(node.props.label)));
  assert.equal(lists().length, 2);
  lists()[0].props.onChange(false);
  await h.flush();
  assert.deepEqual(
    Array.from(lists(), node => node.props.checked),
    [false, true],
  );
  assert.deepEqual([Boolean(h.button("Repair selected files")), Boolean(h.button("Repair 1 file"))], [true, true]);
  h.unmount();
}

async function jobsReviewAndCleanup() {
  const planning = { ...preview, status: "planning", progress: { stage: "Checking synthetic files", progress: 0.2 } };
  const h = createTasksHarness({ settings, preview: planning });
  h.load();
  await h.flush();
  assert(h.button("Cancel preview"));
  assert.equal(h.button("Encode 1 file"), undefined);
  assert.equal(h.nodes(node => node.type === "progress")[0].props.value, 0.2);
  await h.click("Cancel preview");
  assert.equal(h.button("Stopping…").props.disabled, true);
  assert(h.calls.some(call => call.mode === "cancelPreview" && call.id === preview.id));
  await h.preview(null);
  assert.equal(h.nodes(node => node.props?.title === "Preview").length, 0, "a preview that is gone closes");
  assert.equal(h.nodes(node => node.props?.title === "Encoding needs attention").length, 0);
  await h.preview(preview);
  assert(h.button("Show files"), "a preview from another page opens");
  await h.click("Run…");
  await h.advance(2000); // the fixture's new preview has the same ID
  await h.click("Show files");
  const include = h.nodes(node => node.type === "SettingsToggle" && /Include scene/.test(text(node.props.label)))[0];
  include.props.onChange(false);
  await h.flush();
  await h.run(run); // Transport fixture returns this run for startRun.
  await h.click("Encode selected files");
  const started = h.calls.find(call => call.mode === "startRun" && call.task === "encoding");
  assert.deepEqual([started.id, ...started.excludedScenes], [preview.id, "1"], "the reviewed preview runs as shown");
  assert.equal(h.nodes(node => node.type === "video").length, 0);
  assert.equal(h.button("Accept and replace"), undefined);
  await h.run({ ...run, status: "recovery" });
  await h.click("Retry recovery");
  assert(h.calls.some(call => call.mode === "retryRecovery"));
  assert.equal(h.button("Restore original"), undefined);
  await h.run({ ...run, status: "running" });
  await h.click("Cancel run");
  assert(h.calls.some(call => call.mode === "cancelRun"));
  await h.click("Pause");
  assert(h.calls.some(call => call.mode === "pauseRun" && call.id === run.id));
  await h.run({ ...run, pauseRequested: true });
  assert.equal(h.button("Pausing…").props.disabled, true);
  await h.run({ ...run, status: "paused" });
  assert.equal(h.button("Pause"), undefined);
  assert(h.button("Cancel run"), "a paused run can still be cancelled");
  await h.click("Resume");
  assert(h.calls.some(call => call.mode === "resumeRun" && call.id === run.id));
  await h.run({ ...run, progress: { stage: "Validating", progress: 0.46 } });
  assert.equal(h.nodes(node => node.type === "progress")[0].props.value, 0.46);
  assert(text(h.nodes(node => node.props?.className === "dirty-tasks-encoding-progress")[0]).includes("46%"));
  await h.run({ ...run, progress: { stage: "Checking encoded file details", progress: null } });
  assert.equal(h.nodes(node => node.type === "progress")[0].props.value, undefined);
  assert.equal(
    text(h.nodes(node => node.props?.className === "dirty-tasks-encoding-progress")[0]),
    "Checking encoded file detailsWorking…",
    "steps without a measurable fraction show activity instead of a stale percentage",
  );
  // Encoded versions are kept beside their originals: report the size of the new file, not disk growth.
  const encoded = { ...file, status: "completed", addedBytes: 600, identity: { size: 1000 } };
  await h.run({
    ...run,
    status: "completed",
    counts: { completed: 1 },
    addedBytes: 600,
    originalBytes: 1000,
    operations: [encoded],
  });
  await h.click("Show files");
  assert(text(h.tree).includes("Created a 40% smaller file"));
  assert(text(h.tree).includes("created a 40% smaller file"), "run history compares sizes too");
  assert(!/B added|Added to disk/.test(text(h.tree)));
  assert.equal(rules.createdFiles(1100, 1000, 3), "Created 10% larger files");
  assert.equal(rules.sizeComparison(1000, 1000), "the same size");
  await close(h);
  const historyButton = h.nodes(node => node.type === "Button" && text(node).startsWith("View run · "))[0];
  assert(historyButton);
  historyButton.props.onClick();
  await h.flush();
  assert.equal(h.calls.filter(call => call.mode === "getRun").at(-1).id, run.id);
  // Finished Scans queue automation on the server, never from the page.
  await h.event({
    type: "REMOVE",
    job: { id: "scan-1", startTime: "2026-10-04T09:00:00Z", status: "FINISHED", description: "Scanning..." },
  });
  assert.equal(h.calls.filter(call => call.mode === "queueAutomation").length, 0);
  const before = h.calls.length;
  h.unmount();
  await h.advance(4000);
  assert.equal(h.calls.length, before);
  assert.equal(h.timers.size, 0);
  const capture = createTasksHarness({ settings, run, capture: true });
  capture.load();
  await capture.flush();
  assert.equal(capture.nodes(node => node.type === "video").length, 0);
  await capture.click("Show files");
  assert(!text(capture.tree).includes("synthetic.mp4"));
  capture.unmount();
  // Pending read completions after unmount cannot restart polling or dirty state.
  const pending = deferred();
  const stale = createTasksHarness({ operation: args => (args.mode === "listRuns" ? pending.promise : undefined) });
  stale.load();
  await stale.flush();
  stale.unmount();
  pending.resolve([run]);
  await stale.flush();
  assert.equal(stale.timers.size, 0);
  assert.equal(stale.dirty.at(-1), false);
}

/** Each look at a finished run asks Stash and reads files, so an idle page only looks when something may have changed. */
async function looksOnlyWhenSomethingGoesOn() {
  let failing = false,
    slow = null;
  const h = createTasksHarness({
    settings,
    operation: async args => {
      if (args.mode === "listRuns" && slow) await slow.promise;
      if (args.mode === "listRuns" && failing) throw Error("Controlled refresh failure");
      if (args.mode === "preview") throw Error("Controlled preview failure");
    },
  });
  const looks = async work => {
    const before = h.calls.filter(call => call.mode === "listRuns").length;
    await work();
    return h.calls.filter(call => call.mode === "listRuns").length - before;
  };
  const wait = () => h.advance(10000);
  const attention = () => h.nodes(node => node.type === "StateView" && /attention/.test(node.props.title))[0];
  const saveState = () => h.nodes(node => node.type === "SaveStatus")[0].props;
  h.load();
  await h.flush();
  assert.equal(await looks(wait), 0, "nothing goes on");
  assert.equal(await looks(() => h.focus()), 1);
  assert.equal(await looks(() => h.encodingJob("Scanning...")), 0);
  assert.equal(await looks(() => h.encodingJob()), 1);
  await h.run(run);
  assert(h.button("Pause"), "a run from another page opens");
  assert.equal(await looks(wait), 5);
  for (const waiting of ["paused", "recovery"]) {
    await h.run({ ...run, status: waiting });
    assert.equal(await looks(wait), 0, waiting + " runs wait for the user");
  }
  const finished = { ...run, status: "completed", counts: { completed: 1 } };
  await h.run({ ...finished, fileAction: { mode: "makePrimary", status: "running", reasons: [] } });
  assert.equal(await looks(wait), 5, "a file action goes on");
  await h.run({ ...finished, fileActions: { error: "Could not check available files. Retrying…" } });
  assert.equal(await looks(wait), 5);
  await h.run(finished);
  assert.equal(await looks(wait), 0);
  await h.preview({ ...preview, status: "planning" });
  assert.equal(await looks(wait), 5);
  await h.preview(preview);
  assert.equal(await looks(wait), 0);
  // A job that ends during a request may be missing from its answer.
  slow = deferred();
  await h.focus();
  await h.encodingJob();
  assert.equal(
    await looks(async () => {
      slow.resolve();
      await h.flush();
    }),
    1,
  );
  slow = null;
  // A look that failed is repeated until one succeeds.
  failing = true;
  await h.focus();
  assert.match(attention().props.detail, /refresh failure/);
  assert.deepEqual([saveState().state, saveState().message], ["saved", "Saved"], "the settings are saved");
  failing = false;
  assert.equal(await looks(wait), 1);
  assert.equal(attention(), undefined);
  await h.click("Run…");
  await h.focus();
  await h.advance(4000);
  assert.match(attention().props.detail, /preview failure/, "an error of the user's own action stays");
  assert.equal(saveState().state, "saved");
  h.unmount();
  assert.equal(h.timers.size, 0);
  assert.equal(await looks(() => h.focus()), 0);
}

/** Saving over settings this page never showed would undo another page's changes. */
async function savesNeedALoad() {
  const calls = [];
  const window = {
    DirtyPlugins: {
      runPluginOperation: async (_, args) => calls.push(args.mode) && { settings: {}, revision: 3 },
      notifyConfigurationChanged() {},
    },
    PluginApi: { React: {} },
  };
  const { loadSettings, saveSettings } = runSource("DirtyTasks", "src/settings.ts", { window });
  await assert.rejects(saveSettings("backup", {}), /did not load/);
  assert.deepEqual(calls, []);
  await loadSettings("backup");
  await saveSettings("backup", {});
  assert.deepEqual(calls, ["getTaskSettings", "saveTaskSettings"]);
  window.DirtyPlugins.runPluginOperation = async () => {
    throw Error("offline");
  };
  await assert.rejects(loadSettings("backup"), /offline/);
  await assert.rejects(saveSettings("backup", {}), /did not load/, "an earlier load does not count for a later one");
}

/** A run opened while an action on another one goes on stays open, and a failed discard keeps the preview. */
async function actionsKeepWhatIsShown() {
  const fileActions = { makePrimary: true, deleteOriginals: true };
  const completed = { ...run, status: "completed", counts: { completed: 1 }, fileActions };
  const other = { ...completed, id: "other-run", created: 86400 * 365 };
  let answer;
  const h = createTasksHarness({
    settings,
    preview,
    run: completed,
    operation: async args => {
      if (args.mode === "listRuns") return [completed, other];
      if (args.mode === "getRun") return args.id === other.id ? other : completed;
      if (args.mode === "makePrimary") await new Promise(resolve => (answer = resolve));
      if (args.mode === "discardPreview") throw Error("Controlled discard failure");
    },
  });
  h.load();
  await h.flush();
  const view = index => h.nodes(node => node.type === "Button" && text(node).startsWith("View run"))[index];
  const shown = () => h.nodes(node => node.type === "SettingsSection" && /^Run/.test(node.props.title))[0].props.title;
  view(0).props.onClick();
  await h.flush();
  await h.click("Make all new files primary");
  view(1).props.onClick();
  await h.flush();
  assert.match(shown(), /1971/);
  answer();
  await h.flush();
  assert.match(shown(), /1971/);
  await h.click("Discard");
  assert(h.button("Discard"), "the preview that still exists stays");
  assert(h.nodes(node => node.props?.detail === "Controlled discard failure").length);
  h.unmount();
}

/** Before the stored settings are there, an edit would be lost when they arrive. */
async function editsWaitForTheLoad() {
  let arrive;
  const h = createTasksHarness({ settings, loadSettings: () => new Promise(resolve => (arrive = resolve)) });
  h.load();
  await h.flush();
  assert.equal(h.button("Add rule"), undefined);
  arrive();
  await h.flush();
  assert(h.button("Add rule"));
  h.unmount();
  const failed = createTasksHarness({
    settings,
    loadSettings: async () => {
      throw Error("Controlled load failure");
    },
  });
  failed.load();
  await failed.flush();
  assert(failed.button("Reload saved settings"));
  assert.equal(failed.button("Add rule"), undefined);
  failed.unmount();
}

async function workflowErrorAfterSave() {
  const h = createTasksHarness({
    settings,
    operation: async args => {
      if (args.mode === "preview") throw Error("Controlled preview failure");
    },
  });
  h.load();
  await h.flush();
  await h.click("Run…");
  assert(h.nodes(node => node.type === "StateView" && /attention/.test(node.props.title)).length);
  await open(h, "Fixture rule");
  await h.field("Name", "Edited after preview failure");
  await h.advance(500);
  assert.equal(
    h.nodes(node => node.type === "StateView" && /attention/.test(node.props.title)).length,
    0,
    "a successful settings save clears the previous workflow error as before extraction",
  );
  h.unmount();
}

async function finishedJobFileActions() {
  const h = createTasksHarness({ settings, run });
  h.load();
  await h.flush();
  assert.equal(h.button("Make all new files primary"), undefined, "active jobs cannot manage files");
  const completed = {
    ...run,
    status: "completed",
    counts: { completed: 28 },
    total: 28,
    pages: 2,
    fileActions: { makePrimary: true, deleteOriginals: true },
  };
  await h.run(completed);
  const details = h.nodes(node => node.type === "SettingsSection" && /^Run/.test(node.props.title))[0];
  assert(text(details).includes("Make all new files primary"), "the buttons belong to job details");
  assert(text(details).includes("Delete all old files…"));
  await h.click("Make all new files primary");
  const primary = h.calls.find(call => call.mode === "makePrimary");
  assert.equal(primary.id, run.id);
  assert.equal(primary.page, undefined, "the action covers all pages of this job");
  assert.equal(primary.task, "encoding");
  await h.click("Delete all old files…");
  let dialog = h.nodes(
    node => node.type === "Dialog" && node.props.ariaLabel === "Delete this job's original files",
  )[0];
  assert.equal(dialog.props.open, true);
  assert(text(dialog).includes("Files are checked again before deletion."));
  assert(!h.calls.some(call => call.mode === "deleteOriginals"), "deletion waits for confirmation");
  await h.click("Keep old files");
  assert(!h.calls.some(call => call.mode === "deleteOriginals"));
  await h.click("Delete all old files…");
  await h.click("Delete old files");
  const deletion = h.calls.find(call => call.mode === "deleteOriginals");
  assert.equal(deletion.id, run.id);
  assert.equal(deletion.confirmed, true);
  const fileAction = {
    mode: "deleteOriginals",
    status: "running",
    changed: 3,
    skipped: 1,
    failed: 0,
    reasons: [["Original is missing or changed; retained", 1]],
  };
  await h.run({ ...completed, fileAction });
  assert.equal(h.button("Make all new files primary").props.disabled, true);
  assert.equal(h.button("Delete all old files…").props.disabled, true);
  assert(text(h.tree).includes("3 changed · 1 skipped · 0 failed"));
  const recovery = h.nodes(node => node.type === "ActionMenu" && node.props.ariaLabel === "File action recovery")[0];
  recovery.props.items[0].onSelect();
  await h.flush();
  await h.click("Delete old files");
  assert.equal(h.calls.filter(call => call.mode === "deleteOriginals").at(-1).retry, true);
  await h.run({ ...completed, fileAction: { ...fileAction, status: "completed" } });
  assert.equal(h.button("Delete all old files…").props.disabled, false);
  await h.run({ ...completed, fileActions: { makePrimary: false, deleteOriginals: true } });
  assert.equal(h.button("Make all new files primary").props.disabled, true, "all replacements are already primary");
  assert.equal(h.button("Delete all old files…").props.disabled, false, "eligible originals still remain");
  await h.click("Delete all old files…");
  await h.run({ ...completed, fileActions: { makePrimary: false, deleteOriginals: false } });
  assert.equal(h.button("Make all new files primary").props.disabled, true);
  assert.equal(h.button("Delete all old files…").props.disabled, true, "no eligible originals remain");
  assert.equal(h.button("Delete old files").props.disabled, true, "confirmation follows the latest availability too");
  await h.click("Keep old files");
  await h.run({ ...completed, fileActions: undefined });
  assert.equal(h.button("Make all new files primary").props.disabled, true, "unknown availability is disabled");
  assert.equal(h.button("Delete all old files…").props.disabled, true);
  await h.run({
    ...completed,
    fileActions: { makePrimary: false, deleteOriginals: false, error: "Could not check files" },
  });
  assert(text(h.tree).includes("Could not check files"));
  assert.equal(h.button("Delete all old files…").props.disabled, true);
  await close(h);
  assert.equal(h.button("Make all new files primary"), undefined, "closing details hides both actions");
  h.unmount();
}

async function viewFilteredScenes() {
  const h = createTasksHarness({ settings: { ...settings, rules: [{ ...rule, condition: {} }] } });
  h.load();
  await h.flush();
  await open(h, "Fixture rule");
  assert.equal(h.button("View scenes").props.disabled, true, "an empty filter takes every scene");
  assert(text(h.tree).includes("All scenes"));
  assert.equal(
    h.nodes(node => node.type === "SettingsToggle" && node.props.label === "All scenes").length,
    0,
    "an empty filter replaces the All scenes switch",
  );
  const query =
    'q=beach%20%26%20sun&c=("type":"tags","value":("items":[("id":"1","label":"A%2BB")]))' +
    '&c=("type":"rating100","value":("value":50))&sortby=date&p=9';
  const filter = h.nodes(node => node.type === "SceneFilterEditor")[0];
  filter.props.onChange({ all: false, scene: { tags: {} }, find: { q: "beach & sun" }, query });
  await h.flush();
  const link = h.nodes(node => node.type === "a" && text(node) === "View scenes")[0];
  assert.equal(link.props.href, "/scenes?" + query.replace("&p=9", ""));
  assert.equal(link.props.target, "_blank");
  assert.equal(link.props.rel, "noopener noreferrer");
  const controls = h.nodes(
    node => node.props.className === "dirty-ui-control-row" && text(node).includes("Edit filter"),
  )[0];
  assert(text(controls).includes("View scenes"), "the link is beside the filter selector");
  await h.advance(500);
  assert.equal("all" in h.writes.at(-1).rules[0].condition, false, "the editor's All scenes flag is not saved");
  h.unmount();
  const captured = createTasksHarness({ settings, capture: true });
  captured.load();
  await captured.flush();
  await open(captured, "Fixture rule");
  captured.nodes(node => node.type === "SceneFilterEditor")[0].props.onChange({ scene: { tags: {} }, find: {}, query });
  await captured.flush();
  assert.equal(
    captured.nodes(node => node.type === "a" && text(node) === "View scenes")[0].props.href,
    "/scenes?" + query.replace("&p=9", "") + "&docsCapture=1",
    "the scene list retains documentation capture mode",
  );
  captured.unmount();
}

async function performanceAndProgress() {
  const h = createTasksHarness({ settings, combined: true });
  h.load();
  await h.flush();
  assert(text(h.tree).includes("PerformanceBalanced"));
  await h.field("Performance profile", "sequential");
  await h.advance(500);
  assert.equal(h.writes.at(-1).performance.profile, "sequential");
  await h.field("Performance profile", "custom");
  await h.field("Simultaneous files", "17");
  await h.advance(500);
  assert.equal(h.writes.length, 1, "invalid limits cannot be saved");
  await h.field("Simultaneous files", "4");
  await h.field("FFmpeg processes", "2");
  await h.field("NVIDIA GPU index", "0");
  await h.field("Process priority", "low");
  await h.field("Hardware fallback", "wait");
  h.button("Add folder…").props.onClick({ currentTarget: "folder" });
  h.folderPickers[0].onSelect("/mnt/archive");
  await h.flush();
  await h.field("Files", "2");
  await h.field("Fixture rule", "2");
  await h.advance(500);
  assert.deepEqual(h.writes.at(-1).performance, {
    profile: "custom",
    files: 4,
    ffmpeg: 2,
    gpu: 0,
    priority: "low",
    fallback: "wait",
    folders: [{ path: "/mnt/archive", files: 2 }],
  });
  assert.equal(h.writes.at(-1).rules[0].maxFiles, 2);
  await h.field("Fixture rule", "");
  await h.field("FFmpeg processes", "");
  await h.advance(500);
  assert.equal(h.writes.at(-1).rules[0].maxFiles, undefined);
  assert.equal(h.writes.at(-1).performance.ffmpeg, undefined);
  h.unmount();
  const live = {
    ...run,
    status: "running",
    parallelism: 3,
    filesPerHour: 6,
    remainingSeconds: 1800,
    progress: {
      stage: "Preparing",
      progress: null,
      active: [
        { id: "1", fileId: "10", name: "private.mp4", stage: "Encoding", progress: 0.6, encoder: "libx264" },
        { id: "2", fileId: "11", name: "private.mkv", stage: "Validating", progress: 0.3 },
      ],
      limits: { ffmpeg: 3, software: 1 },
      used: { ffmpeg: 2, software: 1 },
    },
  };
  for (const capture of [false, true]) {
    const view = createTasksHarness({
      settings: { ...settings, performance: { profile: "balanced", folders: [{ path: "/mnt/archive", files: 1 }] } },
      run: live,
      capture,
    });
    view.load();
    await view.flush();
    const visible = text(view.tree);
    assert(visible.includes("Processing 2 / 3 files") && visible.includes("6 files/hour"));
    assert(visible.includes("30 min left") && visible.includes("Validating") && visible.includes("60%"));
    assert.equal(visible.includes("private.mp4"), !capture);
    assert.equal(visible.includes("/mnt/archive"), !capture);
    await view.run({ ...live, checkOnly: true, total: 1700, checked: 2, toCheck: 1689, counts: { found: 11 } });
    assert.deepEqual(
      view.nodes(node => node.type === "Metric").map(node => node.props.value),
      ["2 of 1689", "11", "0"],
      "what the preview found is not counted as checked",
    );
    assert(text(view.tree).includes("Checking 2 / 3 files"));
    await view.run({ ...live, checkOnly: true, filesPerHour: undefined, progress: undefined });
    assert(text(view.tree).includes("about 30 min left"), "the preview's estimate shows from the start");
    view.unmount();
  }
}

async function sharedProfiles() {
  const second = { ...rule, id: "rule-second", name: "Second rule" };
  const profiles = [profile, ...rules.DEFAULT_PROFILES];
  const h = createTasksHarness({
    settings: { ...settings, profiles, rules: [rule, second] },
    preview,
    operation: args =>
      args.mode === "checkProfile"
        ? args.profile.options === "-tune flim"
          ? { encoder: "libx264", problem: "invalid tune 'flim'" }
          : { encoder: "libx264", command: "ffmpeg" }
        : undefined,
  });
  h.load();
  await h.flush();
  const menu = label => h.nodes(node => node.type === "ActionMenu" && node.props.ariaLabel === label)[0].props.items;
  const choose = async (label, item) => {
    menu(label)
      .find(entry => entry.label === item)
      .onSelect();
    await h.flush();
  };
  const labels = items => Array.from(items, item => item.label);
  const last = () => h.writes.at(-1);
  assert(text(h.tree).includes("All scenes → Fixture profile"));
  assert(text(h.tree).includes("Resize · max 1080p · H.265 · balanced · 2 rules"));
  assert.deepEqual(labels(menu("Profile actions for Balanced 1080p")), ["Duplicate", "Export", "Delete profile"]);
  const removal = menu("Profile actions for Fixture profile").at(-1);
  assert.equal(removal.label, "Delete profile (2 rules)");
  assert.equal(removal.disabled, true);

  // Renaming a profile keeps the preview; changing what it does discards it, for every rule that uses it.
  const shown = () => h.nodes(node => node.type === "SettingsSection" && node.props.title === "Preview").length;
  await open(h, "2 rules");
  await h.field("Name", "Shared");
  assert.equal(shown(), 1);
  await h.field("Quality level", 52 - 27);
  assert.equal(shown(), 0);
  await h.advance(500);
  assert.equal(last().profiles[0].quality, "small");
  assert.equal(last().rules[0].quality, undefined, "a rule stores only which profile it uses");

  // A duplicate, which opens at once, separates one rule from the others.
  await choose("Profile actions for Shared", "Duplicate");
  await open(h, "Fixture rule");
  const copy = h.nodes(node => node.type === "option" && text(node) === "Shared copy")[0].props.value;
  await h.field("Profile", copy);
  await h.field("Quality level", 52 - 21);
  await h.advance(500);
  const shared = last().profiles[0],
    copied = last().profiles[1];
  assert.deepEqual([shared.quality, copied.quality, copied.name], ["small", "high", "Shared copy"]);
  assert.deepEqual([last().rules[0].profile, last().rules[1].profile], [copied.id, shared.id]);

  // The profiles that settings start with can change like any other.
  await h.field("Profile", "profile-smaller");
  await open(h, "Reencode · H.265");
  await h.field("Quality level", 52 - 27);
  await h.advance(500);
  const smaller = () => last().profiles.find(item => item.id === "profile-smaller");
  assert.equal(last().rules[0].profile, "profile-smaller");
  assert.equal(smaller().quality, "small");

  // Every control writes its own value, and its default choice stores nothing.
  await h.field("Quality level", 52 - 23);
  await h.field("Encoding speed", 5);
  await h.field("Resolution", "1280x720");
  await h.field("Frame rate", "30");
  await h.field("Color", "10");
  await h.advance(500);
  const advanced = () => text(h.nodes(node => node.props?.className === "dirty-tasks-encoding-advanced")[0]);
  assert(advanced().startsWith("AdvancedSlower · 30 fps · 10-bit"), "a closed section lists what it changes");
  let { quality, crf, speed, action, width, height, fps, bits } = smaller();
  assert.deepEqual(
    [quality, crf, speed, action, width, height, fps, bits],
    ["crf", 23, "slower", "resize", 1280, 720, 30, 10],
  );
  await h.field("Video codec", "h264");
  await h.field("Encoding speed", 3);
  await h.field("Resolution", "same");
  await h.field("Frame rate", "");
  await h.advance(500);
  ({ quality, crf, action } = smaller());
  assert.deepEqual([quality, crf, action], ["crf", 21, "reencode"], "the slider keeps its place in the other codec");
  for (const key of ["speed", "fps", "bits"]) assert(!(key in smaller()), key + " is not stored by default");

  // Converting only the audio is a visible choice in every profile, and looking at it loses nothing.
  const press = async label => {
    const button = h.nodes(node => node.type === "button" && "aria-pressed" in node.props && text(node) === label)[0];
    button.props.onClick();
    await h.flush();
  };
  const fields = () =>
    Array.from(
      h.nodes(node => node.type === "Field"),
      node => node.props.label,
    );
  await h.field("Resolution", "1280x720");
  assert(!fields().includes("Audio"), "resizing always converts audio for browsers");
  await press("Audio only");
  await h.advance(500);
  assert.deepEqual([smaller().action, smaller().audio], ["reencode", "only"]);
  assert(
    text(h.tree).includes("Convert for browsers") && !fields().includes("Quality") && !fields().includes("Video codec"),
  );
  assert(fields().includes("Container"));
  const level = () =>
    h.nodes(node => node.props && "checked" in node.props && text(node.props.label) === "Level volume")[0];
  level().props.onChange(true);
  await h.advance(500);
  assert.equal(smaller().level, true);
  level().props.onChange(false);
  await h.advance(500);
  assert(!("level" in smaller()), "leveling is stored only when it is on");
  await press("Repair");
  await h.advance(500);
  assert.deepEqual([smaller().action, smaller().check], ["repair", "quick"]);
  assert(fields().includes("Quality level") && !fields().includes("Quality") && !fields().includes("Resolution"));
  const toggle = label =>
    h.nodes(node => node.type === "SettingsToggle" && text(node.props.label)?.startsWith(label))[0].props;
  const turn = async (label, on) => {
    toggle(label).onChange(on);
    await h.flush();
  };
  assert.equal(text(toggle("Missing ending").label), "Missing endingCheap", "each check shows what it costs");
  assert.equal(text(toggle("Damaged picture").label), "Damaged pictureExpensive");
  await turn("Always re-encode", true);
  await h.field("If damaged", "replace");
  await turn("Damaged sound", false);
  await turn("Damaged picture", false);
  await h.advance(500);
  assert.deepEqual([smaller().direct, smaller().replace], [true, true]);
  assert.deepEqual(Array.from(smaller().skipChecks), ["audio", "picture"]);
  assert(!fields().includes("Pictures to check"), "offered only when pictures are checked");
  assert(text(h.tree).includes("Repair · 3 cheap checks · replaces the original file"));
  const writes = h.writes.length;
  for (const label of ["Sound browsers", "Jumping", "Missing ending"]) await turn(label, false);
  await h.advance(500);
  assert.equal(h.writes.length, writes, "a repair that looks for nothing is not saved");
  for (const label of ["Sound browsers", "Jumping", "Missing ending", "Damaged sound", "Damaged picture"])
    await turn(label, true);
  await turn("Always re-encode", false);
  await h.field("If damaged", "");
  await h.field("Pictures to check", "");
  await h.advance(500);
  assert.equal(text(toggle("Damaged picture").label), "Damaged pictureVery expensive");
  for (const key of ["check", "direct", "replace", "skipChecks"])
    assert(!(key in smaller()), key + " is not stored by default");
  await press("Audio only");
  await press("Video");
  await h.advance(500);
  assert.deepEqual([smaller().action, smaller().height, smaller().audio], ["resize", 720, undefined]);
  await h.field("Resolution", "same");
  await h.field("Audio", "keep");
  await h.advance(500);
  assert.equal(smaller().audio, "keep");
  assert(!level(), "audio that stays as it is cannot be leveled");
  await h.field("Audio", "aac");
  await h.advance(500);
  assert(!("audio" in smaller()), "the default audio choice is not stored");

  // Extra options wait for a chosen encoder, are tested with FFmpeg and hold back a save while wrong.
  const checks = () => h.calls.filter(call => call.mode === "checkProfile");
  const saved = () => h.writes.length;
  let before = saved();
  await h.field("Extra FFmpeg options (optional)", "-bf 4");
  await h.advance(1000);
  const wrong = label => h.nodes(node => node.type === "Field" && node.props.label === label)[0].props.error;
  assert.match(wrong("Extra FFmpeg options (optional)"), /Choose CPU or a GPU under Encoder/);
  assert.deepEqual([saved(), checks().length], [before, 0]);
  await h.field("Encoder", "cpu");
  await h.advance(1000);
  assert.equal(smaller().options, "-bf 4");
  assert.equal(checks().at(-1).profile.options, "-bf 4");
  assert(checks().at(-1).profile.name, "the server refuses a profile without a name");
  assert(text(h.tree).includes("FFmpeg accepts this with libx264."));
  before = saved();
  await h.field("Extra video filters (optional)", "movie=x");
  await h.advance(1000);
  assert.equal(wrong("Extra video filters (optional)"), "“movie” is not available here");
  assert.equal(saved(), before);
  await h.field("Extra video filters (optional)", "");
  await h.field("Extra FFmpeg options (optional)", "-tune flim");
  await h.advance(1000);
  assert(text(h.tree).includes("FFmpeg refuses this: invalid tune 'flim'."));
  assert(advanced().startsWith("AdvancedCheck the extra FFmpeg options"));
  await h.field("Extra FFmpeg options (optional)", "");
  await h.advance(1000);
  for (const key of ["options", "filters"]) assert(!(key in smaller()), key + " is not stored when empty");

  // An unused profile can be deleted, after confirmation.
  await choose("Profile actions for Shared copy", "Delete profile");
  const dialog = h.nodes(node => node.type === "Dialog" && node.props.ariaLabel === "Delete profile")[0];
  assert.equal(dialog.props.open, true);
  assert(text(dialog).includes("Delete profile: Shared copy?"));
  await h.click("Delete profile");
  await h.advance(500);
  assert.deepEqual(
    Array.from(last().profiles, item => item.name),
    ["Shared", "Balanced 1080p", "Smaller files", "Plays everywhere", "Repair"],
  );
  assert.equal(last().rules.length, 2);
  await choose("Profile actions for Shared", "Duplicate");
  await h.advance(500);
  assert.equal(last().profiles[1].name, "Shared copy", "a duplicate follows its original");
  h.unmount();
}

/** What the page promises about the original files, and the colours of their states. */
async function promisesAndColours() {
  const kept = "Your original files are kept.";
  const read = "Your files are only read, not changed.";
  const cases = [
    ["preview", { status: "planning", replaces: true }, read],
    ["preview", { status: "ready", counts: { ready: 2 } }, kept],
    ["preview", { status: "ready", counts: {}, repairable: 1 }, kept],
    ["preview", { status: "ready", counts: { ready: 2 }, replaces: true }, ""],
    ["preview", { status: "ready", counts: { unchanged: 2 } }, ""],
    ["preview", { status: "failed", counts: {} }, ""],
    ["run", { status: "running", checkOnly: true, replaces: true }, read],
    ["run", { status: "completed", checkOnly: true, repairable: 1 }, kept],
    ["run", { status: "completed", checkOnly: true, repairable: 1, replaces: true }, ""],
    ["run", { status: "completed", checkOnly: true }, ""],
    ["run", { status: "running" }, kept],
    ["run", { status: "queued" }, kept],
    ["run", { status: "running", replaces: true }, ""],
    ["run", { status: "completed" }, ""], // its originals may be deleted from here
  ];
  for (const [kind, record, want] of cases) assert.equal(promise(kind, record), want, JSON.stringify([kind, record]));
  assert.deepEqual(["completed", "encoding", "ready", "found", "failed", "unchanged"].map(stateTone), [
    "success",
    "info",
    "waiting",
    "warning",
    "danger",
    "muted",
  ]);
  const h = createTasksHarness({ settings, run });
  h.load();
  await h.flush();
  await h.run(run);
  assert(text(h.tree).includes(kept));
  await h.click("Show files");
  const badge = h.nodes(node => node.type === "Badge" && text(node) === "ready")[0];
  assert.equal(badge.props.className, "dirty-tasks-encoding-state-waiting");
  h.unmount();
}

async function main() {
  await sharedProfiles();
  await promisesAndColours();
  await performanceAndProgress();
  await editingAndSaving();
  await serializedSavesAndFailures();
  await checkThenRepair();
  await separateLists();
  await jobsReviewAndCleanup();
  await savesNeedALoad();
  await actionsKeepWhatIsShown();
  await editsWaitForTheLoad();
  await looksOnlyWhenSomethingGoesOn();
  await workflowErrorAfterSave();
  await finishedJobFileActions();
  await viewFilteredScenes();
  console.log(
    "DirtyTasks compiled TSX, host React, settings, filters, serialized writes, cancellation, attachment and cleanup passed",
  );
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
