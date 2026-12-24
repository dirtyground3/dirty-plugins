"use strict";
// The hub's page on Linux and macOS: it has Stash install the program its launcher asks for.
const assert = require("node:assert/strict");
const test = require("node:test");
const { runSource } = require("./plugin_paths");
const { events } = require("./ui_harness");

const ID = "program-dirtyPlugins-linux-arm64";
const SOURCE = "https://example.test/index.yml";
const MISSING = `DirtyPlugins still needs its program for this computer (${ID}). Open or refresh a Stash page to install it.`;

/** A Stash whose launcher lacks its program until an install job for it finishes. */
function createStash({ jobs = [], installs = true, installed = true, onFinish } = {}) {
  const stash = { needed: true, jobs: [...jobs], installs: [], operations: [], notices: [], toasts: new Set() };
  const answer = data => ({ ok: true, json: async () => ({ data }) });
  const finish = job => {
    stash.jobs.splice(stash.jobs.indexOf(job), 1);
    if (job.id === "9" && installs) stash.needed = false;
    onFinish?.(stash, job);
  };
  const fetch = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    if (query.includes("runPluginOperation")) {
      stash.operations.push(variables.args.mode);
      const result = stash.needed ? { error: MISSING } : { output: JSON.stringify({ mode: variables.args.mode }) };
      return answer({ runPluginOperation: JSON.stringify(result) });
    }
    if (query.includes("jobQueue")) return answer({ jobQueue: stash.jobs.length ? [...stash.jobs] : null });
    if (query.includes("installedPackages")) {
      const packages = [{ package_id: "dirtyRank", sourceURL: "https://other.test/index.yml" }];
      if (installed) packages.push({ package_id: "dirtyPlugins", sourceURL: SOURCE });
      return answer({ installedPackages: packages });
    }
    assert.match(query, /installPackages\(type:Plugin/);
    stash.installs.push(variables.packages);
    stash.jobs.push({ id: "9", description: "Installing packages..." });
    return answer({ installPackages: "9" });
  };
  const element = () => ({
    setAttribute() {},
    appendChild(child) {
      stash.toasts.add(child);
      stash.notices.push(child.textContent);
    },
    remove() {
      stash.toasts.delete(this);
    },
  });
  const document = events({ hidden: false, createElement: element, body: { appendChild() {} } });
  const window = events({
    location: { pathname: "/scenes" },
    // Each check of the queue finds its first job finished; a notice's own timer never fires here.
    setTimeout: (callback, delay) => {
      if (delay > 1000) return;
      if (stash.jobs.length) finish(stash.jobs[0]);
      setImmediate(callback);
    },
  });
  const transport = runSource("DirtyPlugins", "src/transport.ts", { window, document, fetch, setImmediate });
  return Object.assign(stash, { run: mode => transport.runPluginOperation("dirtyRank", { mode }) });
}

test("the page installs a missing program once and repeats every waiting call", async () => {
  const stash = createStash();
  const answers = await Promise.all([stash.run("record"), stash.run("undo")]);
  assert.deepEqual(
    answers.map(value => value.mode),
    ["record", "undo"],
  );
  assert.deepEqual(stash.installs, [[{ id: ID, sourceURL: SOURCE }]], "from the source the hub came from");
  assert.equal(stash.notices.length, 2);
  assert.match(stash.notices[0], /installing its program/);
  assert.match(stash.notices[1], /ready/);
  assert.equal(stash.toasts.size, 1, "the progress notice ends with the install");
});

test("a running package job, such as an update or another tab's install, is awaited first", async () => {
  const update = { id: "3", description: "Updating packages..." };
  const scan = { id: "4", description: "Scanning..." };
  const brought = createStash({ jobs: [update], onFinish: stash => (stash.needed = false) });
  assert.equal((await brought.run("record")).mode, "record");
  assert.deepEqual(brought.installs, [], "the job brought the program");
  const other = createStash({ jobs: [update, scan] });
  assert.equal((await other.run("record")).mode, "record");
  assert.equal(other.installs.length, 1, "the update was for something else");
});

test("a failed install is reported once and never retried until the page is loaded again", async () => {
  const stash = createStash({ installs: false });
  await assert.rejects(stash.run("record"), /could not install program-dirtyPlugins-linux-arm64.*Refresh this page/);
  await assert.rejects(stash.run("undo"), /could not install/);
  assert.equal(stash.installs.length, 1);
  assert.equal(stash.notices.filter(text => /could not install/.test(text)).length, 1);
  assert.deepEqual(
    stash.operations.filter(mode => mode !== "getSettings"),
    ["record", "undo"],
    "a call that cannot run is not repeated",
  );
});

test("a program that goes missing after an install asks for a refresh", async () => {
  const stash = createStash();
  await stash.run("record");
  stash.needed = true;
  await assert.rejects(stash.run("undo"), /Open or refresh a Stash page/);
  assert.equal(stash.installs.length, 1);
});

test("a hub installed by hand names the package to add", async () => {
  const stash = createStash({ installed: false });
  await assert.rejects(
    stash.run("record"),
    /installed by hand.*program-dirtyPlugins-linux-arm64 beside the dirtyPlugins folder/,
  );
  assert.deepEqual(stash.installs, []);
});
