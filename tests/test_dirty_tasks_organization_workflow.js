"use strict";
const assert = require("node:assert/strict"),
  { requireSource } = require("./plugin_paths");
const { createWorkflow } = requireSource("DirtyTasks", "src/organization/workflow.ts");
const { settingsFromConfiguration } = requireSource("DirtyTasks", "src/organization/domain/settings.ts");
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function setup(options = {}) {
  const writes = [],
    queued = [],
    events = [],
    notifications = [];
  const workflow = createWorkflow(options.settings, {
    getSettings: options.load || (async () => options.settings || {}),
    configurePlugin: async settings => {
      writes.push(settings);
      events.push("save");
      if (options.save) await options.save(settings);
    },
    runPreview:
      options.preview ||
      (async settings => ({
        settings: settingsFromConfiguration(settings),
        strategy_hash: "a".repeat(64),
        plan_digest: "b".repeat(64),
        total: 1,
        summary: { ready: 1 },
        operations: [],
      })),
    queueExecution: async (hash, digest) => {
      events.push("queue");
      queued.push({ hash, digest });
      if (options.queue) return options.queue(hash, digest);
      return "123";
    },
    notify: value => notifications.push(value),
  });
  return { workflow, writes, queued, events, notifications };
}
const rename = pattern => [{ name: "", condition: { scene: {}, find: {}, query: "" }, pattern }];
(async () => {
  const h = setup(),
    w = h.workflow;
  await w.load();
  assert.equal(w.dirty(), false);
  w.changed({ renameEnabled: true, renameRules: rename("  {title}  ") });
  assert.equal(w.dirty(), true);
  assert.equal(h.writes.length, 0);
  await w.generatePreview();
  assert.equal(h.writes.length, 0, "preview never persists a draft");
  assert.equal(w.state.draft.renameRules[0].pattern, "{title}");
  assert.equal(w.dirty(), true);
  w.openConfirmation();
  assert.equal(w.state.confirming, true);
  w.view({ confirming: false });
  assert.equal(h.queued.length, 0, "opening/cancelling confirmation cannot queue work");
  const apply = w.applyPlan(true);
  await w.applyPlan(true);
  await apply;
  assert.deepEqual(h.events, ["save", "queue"]);
  assert.deepEqual(h.queued[0], { hash: "a".repeat(64), digest: "b".repeat(64) });
  assert.equal(w.dirty(), false);
  assert.equal(w.state.preview, null);
  assert.equal(w.state.confirming, false);
  assert.match(w.state.status, /Queued as Stash job 123/);

  let previewNumber = 0;
  const independentPreview = async settings => ({
    settings,
    strategy_hash: "a".repeat(64),
    plan_digest: String(++previewNumber).repeat(64),
    total: previewNumber,
    summary: { ready: previewNumber },
    operations: [],
  });
  const firstTab = setup({ preview: independentPreview }),
    secondTab = setup({ preview: independentPreview });
  await firstTab.workflow.generatePreview();
  firstTab.workflow.openConfirmation();
  await secondTab.workflow.generatePreview();
  await firstTab.workflow.applyPlan(true);
  assert.deepEqual(firstTab.queued, [{ hash: "a".repeat(64), digest: "1".repeat(64) }]);
  assert.equal(secondTab.workflow.state.preview.plan_digest, "2".repeat(64));
  secondTab.workflow.openConfirmation();
  await secondTab.workflow.generatePreview();
  assert.equal(secondTab.workflow.state.confirming, false, "a new preview requires a new confirmation");
  assert.equal(secondTab.workflow.state.preview.plan_digest, "3".repeat(64));

  const isolated = setup({ settings: { tagUpdateEnabled: false } });
  isolated.workflow.changed({ renameRules: rename("{title}") });
  const loadingPlan = isolated.workflow.generatePreview();
  isolated.workflow.changed({ tagUpdateEnabled: true, taggerEndpoint: "https://example.test/graphql" }, false);
  isolated.workflow.setRunMode("scan");
  await loadingPlan;
  assert.ok(isolated.workflow.state.preview, "tag edits during preview do not invalidate a file plan");
  assert.equal(isolated.workflow.state.draft.automationMode, "scan");
  await isolated.workflow.applyPlan(false);
  assert.equal(isolated.writes[0].tagUpdateEnabled, false);
  assert.equal(isolated.writes[0].approvedStrategyHash, "a".repeat(64));
  assert.equal(isolated.workflow.tagsDirty(), true, "approval preserves unsaved tags");
  assert.equal(isolated.workflow.strategyDirty(), false);
  assert.equal(isolated.workflow.state.draft.taggerEndpoint, "https://example.test/graphql");

  const automation = setup({ settings: { automationMode: "scan" } });
  await automation.workflow.generatePreview();
  await automation.workflow.applyPlan(false);
  assert.equal(automation.writes[0].approvedStrategyHash, "a".repeat(64));
  assert.equal(automation.writes[0].approvedPlanDigest, "b".repeat(64));
  assert.equal(automation.queued.length, 0);
  assert.match(automation.workflow.state.status, /Scheduled organization actions are approved/);
  automation.workflow.changed({ automationMode: "generate" }, false);
  assert.ok(automation.workflow.state.preview);
  assert.equal(automation.workflow.state.draft.approvedStrategyHash, "a".repeat(64));
  automation.workflow.changed({ tagUpdateEnabled: true, taggerEndpoint: "https://stashdb.org/graphql" }, false);
  assert.ok(automation.workflow.state.preview, "tag settings preserve the reviewed file plan");
  assert.equal(automation.workflow.state.draft.approvedStrategyHash, "a".repeat(64));
  await automation.workflow.applyPlan(false);
  assert.equal(automation.writes[1].automationMode, "generate");
  automation.workflow.changed({ renameRules: rename("new") });
  assert.equal(automation.workflow.state.preview, null);
  assert.equal(automation.workflow.state.draft.approvedPlanDigest, "");
  const original = automation.workflow.state.savedSettings;
  automation.workflow.updateLevel(0, "{title} - test", 0);
  automation.workflow.changed({ renameRules: rename(original.renameRules[0].pattern) });
  assert.equal(automation.workflow.state.draft.approvedStrategyHash, "", "a partial revert still needs approval");
  automation.workflow.updateLevel(0, original.moveRules[0].hierarchyLevels[0], 0);
  assert.equal(automation.workflow.state.draft.approvedStrategyHash, original.approvedStrategyHash);
  assert.equal(automation.workflow.state.draft.approvedPlanDigest, original.approvedPlanDigest);
  assert.equal(automation.workflow.strategyDirty(), false);
  automation.workflow.updateLevel(0, "{title}/test", 0);
  assert.equal(automation.workflow.strategyDirty(), false, "a rejected character never changes the strategy");
  assert.equal(automation.workflow.state.draft.approvedStrategyHash, original.approvedStrategyHash);
  assert.equal(automation.workflow.tagsDirty(), true, "unsaved tag edits are independent of file approval");
  assert.equal(automation.workflow.state.preview, null, "restoring automation approval never revives a manual plan");
  await automation.workflow.applyPlan(true);
  assert.equal(automation.queued.length, 0);

  const replacing = deferred();
  const pending = setup({ settings: original, save: () => replacing.promise });
  pending.workflow.changed({ renameRules: rename("new strategy") });
  const replacement = pending.workflow.saveStrategy();
  pending.workflow.changed({ renameRules: rename(original.renameRules[0].pattern) });
  assert.equal(pending.workflow.state.draft.approvedStrategyHash, original.approvedStrategyHash);
  replacing.resolve();
  await replacement;
  assert.equal(pending.workflow.state.draft.approvedStrategyHash, "", "a new save supersedes the old approval");
  assert.equal(pending.workflow.state.draft.approvedPlanDigest, "");
  assert.equal(pending.workflow.strategyDirty(), true);
  pending.workflow.changed({ renameRules: rename("new strategy") });
  assert.equal(pending.workflow.strategyDirty(), false);
  assert.equal(pending.workflow.state.draft.approvedStrategyHash, "", "reverting cannot grant a new approval");
  const unapproved = setup({ settings: { automationMode: "scan" } });
  await unapproved.workflow.generatePreview();
  unapproved.workflow.view({ approve: false });
  await unapproved.workflow.applyPlan(true);
  assert.equal(unapproved.writes[0].approvedStrategyHash, "");

  const save = deferred(),
    saving = setup({ save: () => save.promise });
  saving.workflow.changed({ renameRules: rename("first") });
  const pendingSave = saving.workflow.saveStrategy();
  saving.workflow.changed({ renameRules: rename("second") });
  await saving.workflow.saveStrategy();
  assert.equal(saving.writes.length, 1);
  save.resolve();
  await pendingSave;
  assert.equal(saving.workflow.state.draft.renameRules[0].pattern, "second");
  assert.equal(saving.workflow.state.savedSettings.renameRules[0].pattern, "first");
  assert.equal(saving.workflow.dirty(), true);
  const result = deferred(),
    previewing = setup({ preview: () => result.promise });
  const pendingPreview = previewing.workflow.generatePreview();
  previewing.workflow.changed({ renameRules: rename("new edit") });
  result.resolve({
    settings: { renamePattern: "stale" },
    strategy_hash: "old",
    plan_digest: "old",
    summary: {},
    operations: [],
  });
  await pendingPreview;
  assert.equal(previewing.workflow.state.preview, null);
  assert.equal(previewing.workflow.state.draft.renameRules[0].pattern, "new edit");
  const load = deferred(),
    loading = setup({ load: () => load.promise });
  const pendingLoad = loading.workflow.load();
  await loading.workflow.generatePreview();
  load.resolve({ renamePattern: "stale load" });
  await pendingLoad;
  assert.notEqual(loading.workflow.state.draft.renameRules[0].pattern, "stale load");

  for (const phase of ["save", "preview", "apply"]) {
    const wait = deferred(),
      destroyed = setup({ save: () => wait.promise, preview: () => wait.promise });
    if (phase === "apply")
      destroyed.workflow.state.preview = {
        strategy_hash: "a",
        plan_digest: "b",
        summary: { ready: 1 },
        operations: [],
      };
    const task =
      phase === "save"
        ? destroyed.workflow.saveStrategy()
        : phase === "preview"
          ? destroyed.workflow.generatePreview()
          : destroyed.workflow.applyPlan(true);
    destroyed.workflow.destroy();
    wait.resolve({ settings: {}, strategy_hash: "a", plan_digest: "b", summary: {}, operations: [] });
    await task;
    assert.equal(destroyed.queued.length, 0);
    assert.equal(destroyed.notifications.length, 0);
  }
  const staleSave = deferred(),
    edited = setup({ save: () => staleSave.promise });
  await edited.workflow.generatePreview();
  const pendingApply = edited.workflow.applyPlan(true);
  edited.workflow.changed({ renameRules: rename("changed during confirm save") });
  staleSave.resolve();
  await pendingApply;
  assert.equal(edited.queued.length, 0);
  assert.equal(edited.workflow.dirty(), true);
  assert.match(edited.workflow.state.status, /Generate a new preview/);
  const conflict = setup({
    save: () => {
      throw Error("revision conflict");
    },
  });
  await conflict.workflow.generatePreview();
  conflict.workflow.openConfirmation();
  await conflict.workflow.applyPlan(true);
  assert.equal(conflict.queued.length, 0);
  assert.equal(conflict.workflow.state.confirming, true);
  assert.match(conflict.workflow.state.error, /revision conflict/);
  const failedQueue = setup({
    queue: () => {
      throw Error("stale plan");
    },
  });
  await failedQueue.workflow.generatePreview();
  failedQueue.workflow.openConfirmation();
  await failedQueue.workflow.applyPlan(true);
  assert.equal(failedQueue.workflow.dirty(), false);
  assert.ok(failedQueue.workflow.state.preview);
  assert.equal(failedQueue.workflow.state.confirming, true);
  assert.match(failedQueue.workflow.state.error, /stale plan/);
  const levels = setup().workflow;
  levels.moveLevel(0, 1, 0);
  assert.deepEqual(levels.state.draft.moveRules[0].hierarchyLevels, ["{year}", "{studio}"]);
  levels.removeLevel(0, 0);
  levels.addLevel(0);
  assert.deepEqual(levels.state.draft.moveRules[0].hierarchyLevels, ["{studio}", "{title}"]);
  console.log(
    "DirtyTasks manual save, preview/confirm/approval, ordering, races, failure recovery and destruction passed",
  );
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
