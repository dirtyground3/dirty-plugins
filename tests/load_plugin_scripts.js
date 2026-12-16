"use strict";

const fs = require("node:fs");
const vm = require("node:vm");
const { runtimePath } = require("./plugin_paths");
const { pluginFor, readManifest } = require("../scripts/build-lib.cjs");

function scriptPaths(pluginDirectory) {
  const directory = runtimePath(pluginDirectory);
  const manifest = readManifest(pluginFor(pluginDirectory), directory);
  if (!manifest.ui?.javascript?.length) throw new Error("Missing JavaScript list for " + pluginDirectory);
  return manifest.ui.javascript.map(name => runtimePath(pluginDirectory, name));
}

function sourceFor(pluginDirectory) {
  return scriptPaths(pluginDirectory)
    .map(filename => fs.readFileSync(filename, "utf8"))
    .join("\n");
}

/**
 * Run a plugin's staged entry in a vm context. The entry imports its on-demand chunks (ES modules)
 * by their served URL; here each import evaluates the staged chunk file in the same context instead.
 */
function runEntry(pluginDirectory, context) {
  const prefix = "/plugin/" + pluginFor(pluginDirectory).id + "/assets/";
  context.__loadChunk = file =>
    Promise.resolve().then(() => {
      const source = fs.readFileSync(runtimePath(pluginDirectory, "assets/" + file), "utf8");
      const code = require("esbuild").transformSync(source, { format: "cjs" }).code;
      const module = { exports: {} };
      vm.runInContext("(function (module, exports) {\n" + code + "\n})", context)(module, module.exports);
      return module.exports;
    });
  const source = sourceFor(pluginDirectory).replace(/import\("([^"?]+)\?v=\w+"\)/g, (call, url) => {
    if (!url.startsWith(prefix)) throw new Error("Unexpected chunk URL " + url);
    return '__loadChunk("' + url.slice(prefix.length) + '")';
  });
  vm.runInContext(source, context);
}

module.exports = { runEntry, scriptPaths, sourceFor };
