"use strict";
const assert = require("node:assert/strict");
const { createTasksHarness } = require("./tasks_harness");
const fs = require("node:fs");
const { scriptPaths } = require("./load_plugin_scripts");
const { runtimePath, requireSource, runSource } = require("./plugin_paths");
const { text } = require("./ui_harness");

async function firstVisitGuide() {
  const closed = h => h.calls.filter(args => args.mode === "closeGuide").length;
  const guide = h => h.nodes(node => node.type === "Dialog" && node.props.ariaLabel === "How DirtyTasks works")[0];
  const shown = h => text(h.nodes(node => node.props?.className === "dirty-tasks-guide-count")[0]);
  const activeTab = h => text(h.nodes(node => node.props?.role === "tab" && node.props["aria-selected"])[0]);
  const openRows = h =>
    h.nodes(node => node.props?.className === "dirty-ui-row-summary" && node.props["aria-expanded"]).length;
  const row = "#dirty-tasks-panel-organization .dirty-ui-row-summary";
  const rules = [
    { id: "big", name: "Big files", enabled: false, profile: "", condition: { find: {}, scene: {}, query: "" } },
  ];
  const h = createTasksHarness({ combined: true, migration: { guide: true }, settings: { rules } });
  h.load();
  await h.advance(1000);
  const before = openRows(h);
  assert.equal(shown(h), "1 of 19");
  assert.equal(activeTab(h), "File organization");
  // Next presses the button the bubble points at. The harness does not draw menus, so those two stops are passed over.
  await h.click("Next");
  await h.advance(3000);
  assert.deepEqual(h.clicked, [row]);
  assert.equal(openRows(h), before + 1, "the row really opens");
  assert.equal(shown(h), "4 of 19");
  await h.click("Next");
  await h.advance(100);
  assert.deepEqual(h.clicked, [row], "Preview is only pointed at");
  const modes = h.nodes(node => node.props?.className === "dirty-tasks-guide-list")[0];
  assert.equal(shown(h), "5 of 19");
  assert.deepEqual(
    modes.children.flat().map(item => text(item.children[0])),
    ["Manual only", "Run after Scan", "Run after Identify", "Run on a schedule"],
  );
  assert(
    modes.children.flat().every(item => text(item.children[1])),
    "every mode is explained",
  );
  await h.click("Next");
  await h.advance(100);
  // Pressing the page's own button goes on as well.
  h.document.querySelector("#dirty-tasks-tab-encoding").click();
  await h.advance(100);
  assert.equal(shown(h), "7 of 19");
  assert.equal(activeTab(h), "Encoding");
  await h.click("Back");
  await h.advance(100);
  assert.equal(shown(h), "6 of 19");
  assert.equal(activeTab(h), "File organization", "going back shows the tab again");
  const stops = [];
  while (!h.button("Done")) {
    await h.click("Next");
    await h.advance(100);
    stops.push(shown(h).split(" ")[0] + " " + activeTab(h));
  }
  assert.deepEqual(stops, [
    "7 Encoding",
    "8 Encoding",
    "9 Encoding",
    "10 Encoding",
    "11 Encoding",
    "12 Encoding",
    "13 Encoding",
    "14 Encoding",
    "15 Encoding",
    "16 Encoding",
    "17 Catalogue",
    "18 Catalogue",
    "19 Backup",
  ]);
  const sections = [" > summary", " .dirty-tasks-encoding-advanced > summary"].map(
    name => h.document.querySelector(".dirty-tasks-encoding-profiles" + name).parentElement,
  );
  assert(
    sections.every(section => section.open),
    "the profiles and their advanced settings really open",
  );
  assert.equal(closed(h), 0, "an unfinished guide shows again");
  await h.click("Done");
  await h.advance(100);
  assert.equal(guide(h), undefined);
  assert.equal(closed(h), 1);
  assert.equal(openRows(h), before, "what the guide opened closes again");
  assert(!sections.some(section => section.open));
  assert.equal(activeTab(h), "File organization");
  assert.deepEqual([h.writes, h.backupWrites], [[], []], "the guide changes no setting");
  assert(!h.calls.some(args => /preview$|startRun/i.test(args.mode) && args.mode !== "latestPreview"));
  // The ? starts at the open tab and has nothing to remember.
  h.document.querySelector("#dirty-tasks-tab-backup").click();
  await h.flush();
  h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === "How DirtyTasks works")[0].props.onClick();
  await h.advance(100);
  assert.equal(shown(h), "19 of 19");
  guide(h).props.onClose();
  await h.advance(100);
  assert.equal(guide(h), undefined);
  assert.equal(closed(h), 1);
  h.unmount();
  assert.equal(h.timers.size, 0, "a closed guide follows nothing");
  for (const options of [{}, { migration: { guide: true }, capture: true }]) {
    const quiet = createTasksHarness({ combined: true, ...options });
    quiet.load();
    await quiet.flush();
    assert.equal(guide(quiet), undefined, "only a first visit opens the guide, and never a documentation capture");
    quiet.unmount();
  }
  // The address opens it whatever was saved, and closing it then saves nothing.
  const asked = createTasksHarness({ combined: true, search: "?tab=interface&plugin=dirtyTasks&guide=1" });
  asked.load();
  await asked.flush();
  assert.equal(shown(asked), "1 of 19");
  guide(asked).props.onClose();
  await asked.flush();
  assert.equal(guide(asked), undefined);
  assert.equal(closed(asked), 0);
  asked.unmount();
  const { placeBubble } = runSource("DirtyTasks", "src/Guide.tsx", { window: {} });
  const place = (left, top, height = 40) => ({
    ...placeBubble(
      { left, top, bottom: top + height, width: 80 },
      { width: 300, height: 120 },
      { width: 360, height: 740 },
    ),
  });
  assert.deepEqual(place(140, 200), { left: 30, top: 254, arrow: 150, side: "below" });
  assert.deepEqual(place(0, 200), { left: 12, top: 254, arrow: 28, side: "below" }, "it stays inside the window");
  assert.deepEqual(place(140, 660), { left: 30, top: 526, arrow: 150, side: "above" });
  assert.deepEqual(place(140, 50, 680), { left: 30, top: 608, arrow: 150, side: "over" }, "no room on either side");
  assert.equal(place(140, 1200).top, 608, "a button that is out of sight never takes the bubble with it");
}

async function registration() {
  const h = createTasksHarness({ combined: true });
  h.load();
  h.load();
  assert.deepEqual(h.registrations, ["dirtyTasks"]);
  assert.deepEqual(h.patches, ["App"]);
  assert.equal(h.window.__dirtyTasksEncodingRules, undefined);
  assert.equal(h.window.__dirtyTasksEncodingAutomation, undefined);
  assert.equal(h.appPatch("host-result").type, h.window.PluginApi.React.Fragment);
  assert.equal(h.appPatch("host-result").children[0], "host-result");
  // Reentrant loads see the guard while the first registration is in progress.
  let reentrant;
  reentrant = createTasksHarness({
    combined: true,
    register() {
      reentrant.load();
    },
  });
  reentrant.load();
  assert.equal(reentrant.registrations.length, 1);
  const absent = createTasksHarness({ combined: true });
  delete absent.window.DirtyPlugins;
  absent.load();
  assert.equal(absent.registrations.length, 0, "without the hub nothing registers");
  const partial = createTasksHarness({
    combined: true,
    patch() {
      throw Error("patch fixture");
    },
  });
  partial.load();
  partial.load();
  assert.equal(partial.patches.length, 1, "a failed registration is logged once and never retried");
  assert.match(String(partial.errors[0][0]), /\[dirtyTasks\] registration failed/);
  assert.deepEqual(
    scriptPaths("DirtyTasks").map(file => require("node:path").basename(file)),
    ["dirtyTasks.js"],
  );
  const bundle = fs.readFileSync(runtimePath("DirtyTasks", "dirtyTasks.js"), "utf8");
  assert(!bundle.includes("sourceMappingURL"), "release bundles carry no source map");
  // Importing a component module registers nothing and needs no host to evaluate.
  assert.equal(typeof runSource("DirtyTasks", "src/schedules.tsx", { window: {} }).ScheduleMonitor, "function");
}

async function main() {
  await registration();
  await firstVisitGuide();
  const rule = requireSource("DirtyTasks", "src/encoding/domain/rules.ts").newRule();
  const h = createTasksHarness({ combined: true, settings: { rules: [rule], automationPaused: true } });
  h.load();
  h.load();
  await h.flush();
  assert.deepEqual(h.registrations, ["dirtyTasks"]);
  assert.deepEqual(h.patches, ["App"]);
  assert.deepEqual(
    h.nodes(node => node.props?.role === "tab").map(node => text(node.children[0])),
    ["File organization", "Encoding", "Catalogue", "Backup"],
  );
  assert.equal(
    h.nodes(node => node.type === "select" && node.props["aria-label"] === "Move into folders trigger").length,
    1,
  );
  assert.equal(h.nodes(node => node.props["aria-label"] === "Organization automation mode").length, 0);
  assert.equal(h.nodes(node => node.type === "SettingsToggle" && node.props.label === "Automatic runs").length, 0);
  assert.equal(h.dirty.at(-1), false);
  assert.ok(h.calls.some(call => call.task === "encoding" && call.mode === "latestPreview"));
  const folder = h.nodes(node => node.type === "button" && text(node).startsWith("Move into folders"))[0];
  folder.props.onClick();
  await h.flush();
  const input = h.nodes(node => node.type === "input" && node.props["aria-label"] === "Folder level 1")[0];
  input.props.onChange({ target: { value: "{title}" } });
  await h.flush();
  assert.equal(h.dirty.at(-1), true);
  await h.click("Add rule");
  await h.advance(500);
  assert.equal(h.writes.length, 1, "encoding autosaves independently");
  assert.equal(h.writes[0].rules.length, 2);
  assert.equal(h.writes[0].moveRules, undefined, "autosave never includes the unsaved organization draft");
  assert.equal(h.dirty.at(-1), true, "encoding becoming clean cannot clear organization's dirty report");
  h.nodes(node => node.type === "select" && node.props["aria-label"] === "Move into folders trigger")[0].props.onChange(
    {
      target: { value: "identify" },
    },
  );
  await h.advance(500);
  assert.deepEqual(
    h.writes[1],
    {
      move: "identify",
      rename: "manual",
      tags: "manual",
      performers: "manual",
      backup: "manual",
      encoding: {},
      schedules: {},
    },
    "action triggers save in their own section",
  );
  assert.equal(h.dirty.at(-1), true, "saving triggers preserves an unsaved organization draft");
  assert.equal(
    h.nodes(node => node.type === "input" && node.props["aria-label"] === "Folder level 1")[0].props.value,
    "{title}",
  );
  await h.click("Save");
  assert.equal(h.writes.length, 3);
  assert.equal(h.writes[2].moveRules[0].hierarchyLevels[0], "{title}");
  assert.equal(h.writes[2].rules, undefined);
  assert.equal(h.dirty.at(-1), false);
  assert.equal(h.nodes(node => node.props["aria-label"] === "Running strategy").length, 0);
  const encodingText = () => text(h.nodes(node => node.props.id === "dirty-tasks-panel-encoding")[0]);
  assert.doesNotMatch(encodingText(), /Keep a Stash tab open/);
  const changeTrigger = (label, value) =>
    h
      .nodes(node => node.type === "select" && node.props["aria-label"] === label + " trigger")[0]
      .props.onChange({ target: { value } });
  changeTrigger("Rename files", "scan");
  await h.flush();
  changeTrigger("Update scene tags", "identify");
  await h.flush();
  changeTrigger(rule.name, "scan");
  await h.advance(500);
  assert.deepEqual(h.writes.at(-1), {
    move: "identify",
    rename: "scan",
    tags: "identify",
    performers: "manual",
    backup: "manual",
    encoding: { [rule.id]: "scan" },
    schedules: {},
  });
  assert.doesNotMatch(encodingText(), /Keep a Stash tab open/);
  assert.doesNotMatch(encodingText(), /Missed schedules/);
  // A schedule starts every day at 03:00; days and time then change in place.
  changeTrigger("Back up library data", "schedule");
  await h.flush();
  assert.equal(h.nodes(node => node.props["aria-label"] === "Back up library data time")[0].props.value, "03:00");
  h.nodes(node => node.props.ariaLabel === "Back up library data on Sun")[0].props.onClick();
  await h.flush();
  h.nodes(node => node.props["aria-label"] === "Back up library data time")[0].props.onChange({
    target: { value: "04:30" },
  });
  changeTrigger(rule.name, "schedule");
  await h.advance(500);
  assert.equal(h.writes.at(-1).backup, "schedule");
  assert.deepEqual(h.writes.at(-1).schedules, {
    backup: { time: "04:30", days: [0, 1, 2, 3, 4, 5] },
    ["encoding:" + rule.id]: { time: "03:00", days: [0, 1, 2, 3, 4, 5, 6] },
  });
  const lastDay = () => h.nodes(node => node.props.ariaLabel === "Back up library data on " + "Mon")[0];
  for (const day of ["Tue", "Wed", "Thu", "Fri", "Sat"]) {
    h.nodes(node => node.props.ariaLabel === "Back up library data on " + day)[0].props.onClick();
    await h.flush();
  }
  assert.equal(lastDay().props.disabled, true, "a schedule keeps at least one day");
  changeTrigger("Back up library data", "manual");
  await h.advance(500);
  assert.deepEqual(h.writes.at(-1).schedules.backup, { time: "04:30", days: [0] }, "a schedule outlives its trigger");
  assert.equal(h.nodes(node => node.props["aria-label"] === "Back up library data time").length, 0);
  // Backup options autosave in their own section; the folder comes from the hub's picker.
  const folderInput = () =>
    h.nodes(node => node.type === "input" && node.props.placeholder === "Stash's backup folder")[0];
  assert.equal(folderInput().props.readOnly, true);
  assert.equal(h.button("Use Stash's folder"), undefined, "Stash's folder is already in use");
  h.button("Browse…").props.onClick({ currentTarget: "browse-button" });
  assert.equal(h.folderPickers.length, 1);
  assert.equal(h.folderPickers[0].title, "Choose backup folder");
  assert.equal(h.folderPickers[0].initialPath(), "");
  assert.equal(h.folderPickers[0].opener, "browse-button");
  const backupWarning = () => h.nodes(node => node.props.className === "dirty-tasks-backup-warning");
  assert.equal(backupWarning().length, 1, "an empty choice uses Stash's folder");
  h.folderPickers[0].onSelect("/");
  await h.flush();
  assert.equal(backupWarning().length, 0, "root does not match an unknown Stash folder");
  h.folderPickers[0].onSelect("D:/Backups");
  await h.field("Keep newest backups", "7");
  h.nodes(node => node.type === "SettingsToggle" && node.props.label === "Scrapers folder")[0].props.onChange(false);
  await h.advance(500);
  assert.deepEqual(h.backupWrites.at(-1), {
    folder: "D:/Backups",
    keep: 7,
    blobs: true,
    configuration: true,
    scrapers: false,
    dirtyPlugins: true,
  });
  assert.equal(folderInput().props.value, "D:/Backups");
  await h.click("Use Stash's folder");
  await h.advance(500);
  assert.equal(h.backupWrites.at(-1).folder, "", "clearing the folder returns to Stash's backup folder");
  const selectors = h.nodes(node => node.type === "select" && node.props["aria-label"] === "New rule trigger");
  assert.equal(selectors.length, 2);
  assert.equal(selectors[1].props.value, "manual", "new rules start with a Manual trigger");
  assert.equal(h.dirty.at(-1), false, "all trigger saves leave the content editors clean");
  assert.equal(h.nodes(n => n.props.role === "img" && n.props.title?.includes("10 minutes late")).length, 1);
  const failed = createTasksHarness({
    combined: true,
    saveExecution: async () => {
      throw Error("Strategy save failed");
    },
  });
  failed.load();
  await failed.flush();
  failed
    .nodes(node => node.type === "select" && node.props["aria-label"] === "Move into folders trigger")[0]
    .props.onChange({ target: { value: "scan" } });
  await failed.advance(500);
  assert(failed.button("Reload automation settings"));
  assert.equal(failed.dirty.at(-1), true);
  await failed.click("Reload automation settings");
  assert.equal(
    failed.nodes(node => node.type === "select" && node.props["aria-label"] === "Move into folders trigger")[0].props
      .value,
    "manual",
  );
  assert.equal(failed.dirty.at(-1), false);
  failed.window.dispatchEvent({
    type: "keydown",
    key: "z",
    ctrlKey: true,
    preventDefault: () => assert.fail("reloading must clear the rejected trigger edit"),
  });
  failed.unmount();
  assert.equal(h.button("Accept and replace"), undefined);
  assert.equal(h.button("Restore original"), undefined);
  assert(!text(h.tree).includes("Delete scene and files"));
  assert.equal(h.button("Recover organization task"), undefined, "healthy tasks have no recovery action");
  assert.equal(
    h.nodes(node => node.type === "ActionMenu" && node.props.ariaLabel === "More organization actions").length,
    0,
  );
  let recoveryRequired = false;
  let recoveryFails = false;
  let statusFails = false;
  const recovery = createTasksHarness({
    combined: true,
    operation: async args => {
      if (args.mode === "organizationRecoveryStatus") {
        if (statusFails) throw Error("Unavailable");
        return { required: recoveryRequired };
      }
      if (args.mode === "recoverOrganization") {
        if (recoveryFails) throw Error("Recovery failed");
        recoveryRequired = false;
        return { recovered: true };
      }
    },
  });
  recovery.load();
  await recovery.flush();
  assert.equal(recovery.button("Recover organization task"), undefined);
  for (const description of [
    "DirtyTasks: after Scan #12",
    "DirtyTasks: after Identify #13",
    "DirtyTasks: scheduled Move into folders",
  ]) {
    for (const status of ["FAILED", "RUNNING"]) {
      recoveryRequired = status === "FAILED";
      await recovery.event({
        type: "UPDATE",
        job: { id: "6", status, description: "Running plugin task: " + description },
      });
      assert.equal(Boolean(recovery.button("Recover organization task")), recoveryRequired, description);
    }
  }
  recoveryRequired = true;
  await recovery.event({
    type: "REMOVE",
    job: { id: "7", status: "FAILED", description: "DirtyTasks: organization: apply confirmed file organization plan" },
  });
  assert.equal(
    recovery.nodes(
      node =>
        node.type === "StateView" && node.props.role === "alert" && node.props.className === "dirty-tasks-recovery",
    ).length,
    1,
  );
  assert(recovery.button("Recover organization task"));
  recoveryFails = true;
  await recovery.click("Recover organization task");
  assert(recovery.button("Recover organization task"), "a failed recovery keeps the warning actionable");
  assert(
    recovery.nodes(node => node.type === "StateView" && node.props.detail === "Recovery could not finish. Try again.")
      .length,
  );
  recoveryFails = false;
  const recoveryButton = recovery.button("Recover organization task");
  recoveryButton.props.onClick();
  recoveryButton.props.onClick();
  await recovery.flush();
  assert.equal(
    recovery.calls.filter(args => args.mode === "recoverOrganization").length,
    2,
    "one failed attempt and one successful attempt; rapid clicks are ignored",
  );
  assert.equal(recovery.button("Recover organization task"), undefined, "recovery clears the warning");
  statusFails = true;
  await recovery.focus();
  assert.equal(recovery.button("Recover organization task"), undefined, "unknown status never offers recovery");
  assert(recovery.button("Check again"));
  statusFails = false;
  recoveryRequired = true;
  await recovery.click("Check again");
  assert(recovery.button("Recover organization task"));
  recoveryRequired = false;
  await recovery.focus();
  assert.equal(recovery.button("Recover organization task"), undefined);
  recovery.unmount();
  assert.equal(recovery.listeners.get("focus").size, 0, "the status listener is removed when the page closes");
  let dismissFails = true;
  const imported = createTasksHarness({
    combined: true,
    migration: { imported: true, removedDeleteRules: 1 },
    operation: async args => {
      if (args.mode !== "dismissMigrationNotice") return undefined;
      if (dismissFails) throw Error("Unavailable");
      return { imported: true, removedDeleteRules: 1, dismissed: true };
    },
  });
  imported.load();
  await imported.flush();
  const dismissButton = () =>
    imported.nodes(node => node.type === "IconButton" && node.props.ariaLabel === "Dismiss import summary")[0];
  assert(text(imported.tree).includes("Removed Delete rules: 1."));
  dismissButton().props.onClick();
  await imported.flush();
  assert(dismissButton(), "a failed dismissal keeps the summary");
  dismissFails = false;
  dismissButton().props.onClick();
  await imported.flush();
  assert.equal(dismissButton(), undefined);
  assert(!text(imported.tree).includes("Existing task settings imported"));
  assert.equal(imported.calls.filter(args => args.mode === "dismissMigrationNotice").length, 2);
  imported.unmount();
  const dismissed = createTasksHarness({ combined: true, migration: { imported: true, dismissed: true } });
  dismissed.load();
  await dismissed.flush();
  assert(!text(dismissed.tree).includes("Existing task settings imported"), "a dismissed summary stays hidden");
  dismissed.unmount();
  // Slots missed while Stash was closed wait for an answer; unselected ones are skipped.
  const answers = [];
  let missed = [
    { key: "backup", label: "Back up library data", slot: 1767225600 },
    { key: "move", label: "Move into folders", slot: 1767225600 },
  ];
  const prompted = createTasksHarness({
    combined: true,
    operation: async args => {
      if (args.mode === "checkSchedules") return { missed };
      if (args.mode === "resolveMissedSchedules") {
        answers.push(args.choices);
        missed = [];
        return { queued: ["backup"], skipped: ["move"] };
      }
    },
  });
  prompted.load();
  await prompted.flush();
  assert(text(prompted.tree).includes("Missed scheduled tasks"));
  assert(prompted.button("Run now"));
  prompted
    .nodes(node => node.type === "SettingsToggle" && String(node.props.label).startsWith("Move into folders"))[0]
    .props.onChange(false);
  await prompted.flush();
  await prompted.click("Run selected");
  assert.deepEqual(JSON.parse(JSON.stringify(answers)), [
    [
      { key: "backup", slot: 1767225600, run: true },
      { key: "move", slot: 1767225600, run: false },
    ],
  ]);
  assert(!text(prompted.tree).includes("Missed scheduled tasks"));
  prompted.unmount();
  const captured = createTasksHarness({
    combined: true,
    capture: true,
    operation: async args => (args.mode === "checkSchedules" ? { missed } : undefined),
  });
  missed = [{ key: "backup", label: "Back up library data", slot: 1767225600 }];
  captured.load();
  await captured.flush();
  assert(!text(captured.tree).includes("Missed scheduled tasks"), "documentation captures hide the prompt");
  captured.unmount();
  // A finished Scan is reported once per page; the server decides whether anything waits for it.
  const scanJob = { id: 11, startTime: "2026-12-22T10:35:12Z", status: "FINISHED", description: "Scanning..." };
  for (const job of [
    { ...scanJob, status: "CANCELLED" },
    { ...scanJob, description: "Generating..." },
    scanJob,
    scanJob,
  ])
    await h.event({ type: "REMOVE", job: { ...job } });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.filter(call => call.mode === "afterScan"))), [
    { mode: "afterScan", jobId: "11", startTime: scanJob.startTime },
  ]);
  h.unmount();
  await h.flush();
  assert.equal(h.timers.size, 0);
  assert.equal(h.dirty.at(-1), false);
  console.log(
    "DirtyTasks staged combined panel, one registration, isolated saves, aggregate dirty state and cleanup passed",
  );
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
