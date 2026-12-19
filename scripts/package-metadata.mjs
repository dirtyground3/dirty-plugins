import path from "node:path";
import lib from "./build-lib.cjs";

// `--native` includes the Go hub module, for packages that ship it.
const args = process.argv.slice(2);
const id = args.find(arg => !arg.startsWith("--"));
const plugin = lib.registry.find(value => value.id === id);
if (!plugin) throw new Error("Unknown package ID: " + id);
const metadata = lib.sourceMetadata(plugin, { native: args.includes("--native") });
console.log(metadata.identity);
console.log(metadata.date);
console.log(lib.readManifest(plugin, path.join(lib.pluginsRoot, plugin.directory)).description);
