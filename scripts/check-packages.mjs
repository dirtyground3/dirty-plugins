import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import YAML from "yaml";
import lib from "./build-lib.cjs";

const directory = path.resolve(lib.root, process.argv[2] || "_site/main");
lib.requireBuild();
const index = YAML.parse(fs.readFileSync(path.join(directory, "index.yml"), "utf8"));
if (!Array.isArray(index) || index.length !== lib.registry.length + lib.PROGRAM_PACKAGES.length)
  throw new Error("Package index must contain every registered plugin and system program.");
// Stash lists packages by ID, ignoring case; nobody selects the programs, so they come last.
const listed = index.map(item => item.id.toLowerCase()).sort();
if (lib.PROGRAM_PACKAGES.some(({ id }) => listed.indexOf(id.toLowerCase()) < lib.registry.length))
  throw new Error("The system programs must follow the plugins in Stash's list.");
const seen = new Set();
for (const item of index) {
  const plugin = lib.registry.find(value => value.id === item.id);
  const program = lib.PROGRAM_PACKAGES.find(value => value.id === item.id);
  if (!(plugin || program) || seen.has(item.id)) throw new Error("Unknown or duplicate package: " + item.id);
  seen.add(item.id);
  const manifest = program || lib.readManifest(plugin, path.join(lib.pluginsRoot, plugin.directory));
  const metadata = program ? lib.programMetadata() : lib.sourceMetadata(plugin);
  if (
    item.path !== item.id + ".zip" ||
    item.name !== manifest.name ||
    item.version !== (program ? "" : manifest.version + "-") + metadata.identity ||
    item.date !== metadata.date ||
    item.metadata?.description !== manifest.description
  ) {
    throw new Error("Package metadata differs from source/build inputs: " + item.id);
  }
  if (JSON.stringify(item.requires || []) !== JSON.stringify(manifest.ui?.requires || []))
    throw new Error("Wrong package dependencies: " + item.id);
  const hash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(directory, item.path)))
    .digest("hex");
  if (hash !== item.sha256) throw new Error("Wrong package checksum: " + item.id);
}
const result = spawnSync(process.env.PYTHON || "python", ["-B", "tests/check_package_contents.py", directory], {
  cwd: lib.root,
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0) throw new Error("Package content checks failed.");
console.log("All package identities, dependencies, paths, and SHA-256 checksums passed");
