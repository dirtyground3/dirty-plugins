"use strict";
const { compileSource } = require("./plugin_paths");

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { events } = require("./ui_harness");
const window = events(),
  document = events({ hidden: false }),
  requests = [];
let response = { ok: true, json: async () => ({ data: { ok: true } }) };
const moduleExports = { exports: {} };
const context = vm.createContext({
  window,
  document,
  module: moduleExports,
  exports: moduleExports.exports,
  CustomEvent: class {
    constructor(type, options) {
      this.type = type;
      this.detail = options?.detail;
    }
  },
  fetch: async (url, options) => {
    requests.push({ url, ...options });
    if (options.signal)
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () =>
          reject(Object.assign(new Error("Cancelled"), { name: "AbortError" })),
        );
      });
    return response;
  },
});
vm.runInContext(compileSource("DirtyPlugins", "src/transport.ts"), context);
const transport = moduleExports.exports;
const settingsExports = { exports: {} };
vm.runInContext(
  compileSource("DirtyPlugins", "src/settings.ts"),
  vm.createContext({ ...context, module: settingsExports, exports: settingsExports.exports }),
);

(async () => {
  const controller = new AbortController();
  const aborted = transport.graphql("query { ok }", {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" }, "the shared transport forwards cancellation");
  assert.equal((await transport.graphql("query { ok }", { title: "é" })).ok, true);
  const request = requests.at(-1);
  assert.equal(request.url, "/graphql");
  assert.equal(request.credentials, "same-origin");
  assert.deepEqual(JSON.parse(request.body).variables, { title: "é" });
  response = { ok: false, status: 503 };
  await assert.rejects(transport.graphql("query { ok }"), /HTTP 503/);
  response = { ok: true, json: async () => ({ errors: [{ message: "first" }, { message: "second" }] }) };
  await assert.rejects(transport.graphql("query { ok }"), /first; second/);
  response = { ok: true, json: async () => ({}) };
  await assert.rejects(transport.graphql("query { ok }"), /did not include data/);

  const backend = result => ({
    ok: true,
    json: async () => ({ data: { runPluginOperation: JSON.stringify(result) } }),
  });
  const stored = (settings, pluginRevisions) => backend({ settings, pluginRevisions });
  const args = request => JSON.parse(request.body).variables?.args || {};
  const reads = () => requests.filter(request => args(request).mode === "getAllSettings").length;
  transport.watchSettingsChanges();
  response = stored({ example: { enabled: true, nested: { level: 1 } } }, { example: 3 });
  const [example, other] = await Promise.all([
    transport.getPluginSettings("example"),
    transport.getPluginSettings("other"),
  ]);
  assert.equal(reads(), 1, "simultaneous reads share one backend call");
  assert.equal(args(requests.at(-1)).definitions, false, "plugins never load the package definitions");
  assert.equal(example.enabled, true);
  assert.equal(JSON.stringify(other), "{}", "a plugin without saved settings reads none");
  example.nested.level = 2;
  assert.equal((await transport.getPluginSettings("example")).nested.level, 1, "each caller gets its own copy");
  assert.equal(reads(), 1, "later reads use the copy");
  response = backend({ revision: 4, settings: { enabled: false } });
  await transport.configurePlugin("example", { enabled: false });
  assert.equal(
    JSON.parse(requests.at(-1).body).variables.args.expectedRevision,
    3,
    "saving uses the revision read from storage",
  );
  await transport.configurePlugin("example", { enabled: true }, 2);
  assert.equal(
    JSON.parse(requests.at(-1).body).variables.args.expectedRevision,
    2,
    "an explicitly merged revision wins over the cache",
  );
  await transport.configurePlugin("example", { enabled: true });
  assert.equal(
    JSON.parse(requests.at(-1).body).variables.args.expectedRevision,
    4,
    "successful writes advance the cache",
  );
  await transport.configurePlugin("other", { enabled: true });
  assert.equal(args(requests.at(-1)).expectedRevision, 0, "a plugin's first save is guarded too");

  response = stored({ example: { enabled: true } }, { example: 4 });
  await transport.getPluginSettings("example");
  assert.equal(reads(), 2, "a save makes the next read load again");
  window.emit("dirty-plugins:configuration-changed", { detail: { pluginId: "example" } });
  await transport.getPluginSettings("example");
  assert.equal(reads(), 3, "a plugin's own save announcement makes the next read load again");
  document.hidden = true;
  document.emit("visibilitychange");
  await transport.getPluginSettings("example");
  assert.equal(reads(), 4, "a hidden tab may miss another tab's save");
  response = { ok: true, json: async () => ({ errors: [{ message: "changed in another session" }] }) };
  await assert.rejects(transport.configurePlugin("example", { enabled: false }), /another session/);
  response = stored({ example: { enabled: false } }, { example: 5 });
  assert.equal((await transport.getPluginSettings("example")).enabled, false, "a retry after a conflict reads anew");
  assert.equal(reads(), 5);
  let finish;
  response = new Promise(resolve => {
    finish = resolve;
  });
  window.emit("dirty-plugins:configuration-changed", { detail: { pluginId: "example" } });
  const early = transport.getPluginSettings("example");
  window.emit("dirty-plugins:configuration-changed", { detail: { pluginId: "example" } });
  finish(stored({ example: { enabled: true } }, { example: 5 }));
  assert.equal((await early).enabled, true, "a read keeps the answer to its own request");
  response = stored({ example: { enabled: false } }, { example: 6 });
  assert.equal((await transport.getPluginSettings("example")).enabled, false, "a load begun before a save is not kept");
  assert.equal(reads(), 7);

  let configuration;
  window.addEventListener("dirty-plugins:configuration-changed", event => {
    configuration = event.detail;
  });
  settingsExports.exports.notifyConfigurationChanged("example", { preserveSettingsPage: true });
  assert.equal(configuration.pluginId, "example");
  assert.equal(configuration.preserveSettingsPage, true);
  console.log("GraphQL cancellation, response errors, settings revisions and events passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
