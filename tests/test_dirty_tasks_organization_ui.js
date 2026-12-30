"use strict";
const assert = require("node:assert/strict"),
  { createOrganizationHarness } = require("./tasks_organization_harness"),
  { text } = require("./ui_harness");
(async () => {
  const h = createOrganizationHarness({ settings: { moveEnabled: true, automationMode: "scan" } });
  h.load();
  await h.flush();
  assert.equal(h.dirty.at(-1), false);
  const row = h.nodes(node => node.type === "button" && text(node).startsWith("Move into folders"))[0];
  row.props.onClick();
  await h.flush();
  await h.input("Folder level 1", "{title}");
  assert.equal(h.dirty.at(-1), true);
  assert.equal(h.writes.length, 0);
  const status = () => h.nodes(node => node.type === "SaveStatus")[0]?.props.message;
  assert.equal(status(), "Unsaved changes");
  const menu = h.nodes(
    node => node.type === "ActionMenu" && node.props.ariaLabel === "Insert variable into folder level 1",
  )[0];
  const inserted = menu.props.items.find(item => item.key === "year");
  inserted.onSelect();
  await h.flush();
  assert.equal(
    h.nodes(node => node.type === "input" && node.props["aria-label"] === "Folder level 1")[0].props.value,
    "{title}{year}",
  );
  await h.click("Save");
  assert.equal(h.nodes(node => node.type === "Dialog")[0].props.ariaLabel, "Approve before saving");
  await h.click("Cancel");
  assert.equal(h.nodes(node => node.type === "Dialog").length, 0);
  assert.equal(h.calls.length, 0);
  await h.click("Save");
  await h.click("Show changes");
  assert.equal(h.nodes(node => node.type === "Dialog").length, 0);
  assert.equal(h.calls[0].mode, "preview");
  assert.equal(h.calls[0].task, "organization");
  assert.equal(h.writes.length, 0);
  await h.click("Show files");
  assert.match(text(h.tree), /\/old\/a.mp4/);
  await h.click("Approve…");
  assert.equal(h.nodes(node => node.type === "Dialog")[0].props.ariaLabel, "Confirm organization plan");
  await h.click("Cancel");
  assert.equal(h.requests.length, 0);
  assert.equal(h.writes.length, 0);
  await h.click("Save");
  assert.ok(h.button("Approve and run now"));
  await h.click("Approve and save");
  assert.equal(status(), "Saved");
  assert.equal(h.writes[0].approvedStrategyHash, "b".repeat(64));
  assert.equal(h.requests.length, 0);
  assert.equal(h.dirty.at(-1), false);
  await h.mode("identify");
  assert.equal(h.dirty.at(-1), false, "the shared mode is not an organization draft edit");
  assert.ok(h.button("Run 1 operation…"));
  await h.click("Run 1 operation…");
  await h.click("Run now");
  assert.equal(h.requests[0].variables.args.mode, "execute");
  assert.equal(h.requests[0].variables.args.expectedStrategyHash, "b".repeat(64));
  assert.equal(h.requests[0].variables.args.expectedPlanDigest, "c".repeat(64));
  const refused = createOrganizationHarness({
    settings: { moveEnabled: true },
    queue: () => {
      throw Error("The library changed after the preview");
    },
  });
  refused.load();
  await refused.flush();
  await refused.click("Run…");
  await refused.click("Run 1 operation…");
  await refused.click("Run now");
  const open = refused.nodes(node => node.type === "Dialog")[0];
  assert.match(text(open), /The library changed after the preview/, "the open window tells why nothing ran");
  assert.equal(h.dirty.at(-1), false);
  assert.match(text(h.tree), /Queued as Stash job 10/);
  const writesBeforeRevert = h.writes.length;
  await h.toggle("Rename files", true);
  assert.match(text(h.tree), /Needs approval/);
  assert.equal(h.dirty.at(-1), true);
  await h.toggle("Rename files", false);
  assert.match(text(h.tree), /Approved/);
  assert.doesNotMatch(text(h.tree), /Needs approval/);
  assert.equal(h.dirty.at(-1), false);
  assert.equal(h.button("Save").props.disabled, true);
  assert.equal(h.writes.length, writesBeforeRevert);
  assert.equal(h.calls.filter(call => call.mode === "preview").length, 1);
  assert.equal(h.requests.length, 1);
  await h.unmount();
  assert.equal(h.dirty.at(-1), false, "unmounting the panel clears its dirty report");
  const stored = createOrganizationHarness({ settings: { moveEnabled: true, automationMode: "scan" } });
  stored.load();
  await stored.flush();
  assert.match(text(stored.tree), /Needs approval/);
  assert.equal(
    stored.nodes(node => node.type === "SaveStatus").length,
    1, // of the Catalogue tab
    "stored rules without an approval are not shown as saved",
  );
  assert.equal(stored.button("Save").props.disabled, false);
  await stored.unmount();
  const capture = createOrganizationHarness({
    capture: true,
    operation: args => ({
      settings: args.settings,
      strategy_hash: "b".repeat(64),
      plan_digest: "c".repeat(64),
      total: 1,
      summary: { blocked: 1 },
      operations: [
        {
          file_id: "1",
          status: "blocked",
          source_path: "/private/source",
          destination_path: "/private/dest",
          actions: [],
          warnings: ["Private warning"],
          blocked_scenes: [{ id: "7", title: "Private name" }],
        },
      ],
    }),
  });
  capture.load();
  await capture.flush();
  await capture.click("Run…");
  await capture.click("Show files");
  assert.ok(text(capture.tree).includes("Path hidden"));
  assert.ok(text(capture.tree).includes("Details hidden for documentation"));
  assert.equal(text(capture.tree).includes("Private"), false);
  assert.equal(text(capture.tree).includes("/private"), false);
  await capture.unmount();
  assert.equal(capture.dirty.at(-1), false);
  const blocked = createOrganizationHarness({
    operation: args => ({
      settings: args.settings,
      strategy_hash: "b",
      plan_digest: "c",
      total: 1,
      summary: { blocked: 1 },
      operations: [
        {
          file_id: "1",
          status: "blocked",
          source_path: "/a.mp4",
          destination_path: "/b.mp4",
          actions: [],
          warnings: ["Collision"],
          blocked_scenes: [{ id: "7", title: "First" }, { id: "8" }],
          blocked_scenes_total: 42,
        },
      ],
    }),
  });
  blocked.load();
  await blocked.flush();
  await blocked.click("Run…");
  await blocked.click("Show files");
  assert.match(text(blocked.tree), /CollisionBlocked scenes: First, Scene 8 and 40 more/);
  assert.deepEqual(
    blocked.nodes(node => node.type === "a").map(node => node.props.href),
    ["/scenes/7", "/scenes/8"],
  );
  const tags = createOrganizationHarness({
    settings: { moveEnabled: false, approvedStrategyHash: "a".repeat(64) },
    sources: async () => ({
      configuration: { general: { stashBoxes: [{ name: "stashdb", endpoint: "https://stashdb.org/graphql" }] } },
    }),
  });
  tags.load();
  await tags.flush();
  assert.equal(tags.sourceRequests.length, 1);
  await tags.toggle("Update scene tags", true);
  assert.match(text(tags.tree), /stash-box: stashdb/);
  await tags.tick();
  assert.equal(tags.writes.length, 0, "enabling tags requires a source");
  const saveStatus = () => tags.nodes(node => node.type === "SaveStatus").at(-1).props.message;
  assert.equal(saveStatus(), "Choose a source to save changes");
  assert.equal(tags.button("Refresh tags now").props.title, "Choose a source");
  assert.equal(tags.button("Save tags"), undefined);
  const select = label => tags.nodes(node => node.type === "select" && node.props["aria-label"] === label)[0];
  select("Update scene tags source").props.onChange({ target: { value: "https://stashdb.org/graphql" } });
  select("Update scene tags existing values").props.onChange({ target: { value: "replace" } });
  await tags.flush();
  assert.match(
    tags.nodes(node => node.type === "Field" && node.props.id === "dirty-tasks-organization-updateTags-mode")[0].props
      .help,
    /Removes tags the source does not have/,
  );
  await tags.toggle("Update performer details", true);
  await tags.tick();
  assert.equal(tags.writes.length, 1, "an incomplete performer action does not block saving scene settings");
  assert.equal(tags.writes[0].performerUpdateEnabled, false);
  assert.equal(tags.button("Refresh tags now").props.disabled, false);
  assert.equal(tags.button("Refresh performers now").props.disabled, true);
  select("Update performer details source").props.onChange({ target: { value: "https://stashdb.org/graphql" } });
  await tags.flush();
  assert.match(text(tags.tree), /stash-box: stashdb · merge/);
  await tags.tick();
  assert.equal(tags.writes[0].tagUpdateEnabled, true);
  assert.equal(tags.writes[0].taggerEndpoint, "https://stashdb.org/graphql");
  assert.equal(tags.writes[0].tagUpdateMode, "replace");
  assert.equal(tags.writes[1].performerUpdateEnabled, true);
  assert.equal(tags.writes[1].performerEndpoint, "https://stashdb.org/graphql");
  assert.equal(tags.writes[1].performerUpdateMode, "merge");
  assert.equal(tags.sourceRequests.length, 1, "both actions share one source list");
  assert.equal(
    tags.writes[0].automationMode,
    "manual",
    "manual tag refresh remains available under the shared Manual setting",
  );
  assert.equal(tags.writes[0].approvedStrategyHash, "a".repeat(64));
  assert.equal(tags.dirty.at(-1), false);
  await tags.click("Refresh tags now");
  assert.equal(tags.requests[0].variables.args.mode, "updateTags");
  assert.equal(tags.requests[0].variables.args.force, true);
  assert.match(tags.notifications.at(-1), /refresh queued/);
  await tags.click("Refresh performers now");
  assert.equal(tags.requests[1].variables.args.mode, "updatePerformers");
  assert.equal(tags.requests[1].variables.args.force, true);
  assert.match(tags.requests[1].variables.description, /performer details/);
  const detail = label => tags.nodes(node => node.type === "label" && text(node) === label)[0].props.children[0];
  detail("URLs").props.onChange({ target: { checked: false } });
  await tags.flush();
  detail("Career").props.onChange({ target: { checked: false } });
  await tags.flush();
  assert.match(text(tags.tree), /merge · 13 of 15 details/);
  assert.equal(tags.button("Refresh performers now").props.disabled, true, "a refresh waits for the choice to save");
  assert.equal(tags.button("Refresh performers now").props.title, "Waiting for these settings to save");
  await tags.tick();
  assert.equal(tags.button("Refresh performers now").props.title, undefined);
  assert.deepEqual([...tags.writes.at(-1).performerSkippedFields], ["career", "urls"]);
  assert.equal(tags.writes.at(-1).approvedStrategyHash, "a".repeat(64), "the file strategy stays approved");
  await tags.click("Select all");
  await tags.click("Clear all");
  assert.match(text(tags.tree), /Choose at least one detail\./);
  assert.equal(saveStatus(), "Choose at least one detail to save changes");
  assert.equal(tags.button("Refresh performers now").props.title, "Choose at least one detail");
  const writes = tags.writes.length;
  await tags.tick();
  assert.equal(tags.writes.length, writes, "an update without details is not saved");
  await tags.click("Select all");
  await tags.tick();
  assert.equal(detail("URLs").props.checked, true);
  await tags.toggle("Update scene tags", false);
  assert.equal(tags.button("Refresh tags now").props.disabled, true);
  await tags.button("Refresh tags now").props.onClick();
  await tags.flush();
  assert.equal(tags.requests.length, 2, "disabled or unsaved settings cannot queue a refresh");
  let release;
  const pendingWrite = new Promise(resolve => {
    release = resolve;
  });
  let saves = 0;
  const serial = createOrganizationHarness({
    settings: { taggerEndpoint: "local", approvedStrategyHash: "a".repeat(64) },
    save: async () => {
      if (++saves === 1) await pendingWrite;
      else if (saves === 2) throw Error("offline");
    },
  });
  serial.load();
  await serial.flush();
  await serial.toggle("Update scene tags", true);
  await serial.tick();
  await serial.toggle("Update scene tags", false);
  await serial.tick();
  assert.equal(serial.writes.length, 1);
  assert.equal(serial.dirty.at(-1), true, "undo while saving still protects navigation");
  release();
  await serial.tick();
  await serial.tick();
  assert.equal(serial.writes.length, 2, "failed writes wait for retry");
  assert.equal(serial.writes[1].tagUpdateEnabled, false);
  await serial.click("Retry save");
  assert.equal(serial.writes[2].approvedStrategyHash, "a".repeat(64));
  assert.equal(serial.dirty.at(-1), false);
  await serial.unmount();
  let sourceAttempts = 0;
  const unavailable = createOrganizationHarness({
    sources: async () => {
      if (++sourceAttempts === 1) throw Error("Offline");
      return { configuration: { general: { stashBoxes: [] } } };
    },
  });
  unavailable.load();
  await unavailable.flush();
  await unavailable.toggle("Update scene tags", true);
  assert.equal(
    unavailable.nodes(node => node.type === "Field" && node.props.label === "Source")[0].props.error,
    "Could not load stash-box sources. Open the list to reload them.",
  );
  const list = () => unavailable.nodes(node => node.type === "select" && /source$/.test(node.props["aria-label"]))[0];
  const reload = unavailable.nodes(node => node.type === "option" && text(node) === "Reload sources")[0];
  list().props.onChange({ target: { value: reload.props.value } });
  await unavailable.flush();
  assert.equal(sourceAttempts, 2);
  assert.equal(list().props.value, "", "reloading chooses no source");
  assert.match(text(unavailable.tree), /Add a stash-box source/);
  await unavailable.tick();
  assert.equal(unavailable.writes.length, 0);
  console.log("DirtyTasks compiled TSX controls, confirmation, dirty reporting, masks, links and cleanup passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
