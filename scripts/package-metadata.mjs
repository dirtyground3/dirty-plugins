// One package's index values, a line each: identity, date, description; a program package adds its name.
import path from "node:path";
import lib from "./build-lib.cjs";

const id = process.argv[2];
const plugin = lib.registry.find(value => value.id === id);
const program = lib.PROGRAM_PACKAGES.find(value => value.id === id);
if (id === "--programs") {
  console.log(lib.PROGRAM_PACKAGES.map(value => value.id).join("\n"));
} else if (program) {
  const metadata = lib.programMetadata();
  console.log([metadata.identity, metadata.date, program.description, program.name].join("\n"));
} else {
  if (!plugin) throw new Error("Unknown package ID: " + id);
  const metadata = lib.sourceMetadata(plugin);
  console.log(metadata.identity);
  console.log(metadata.date);
  console.log(lib.readManifest(plugin, path.join(lib.pluginsRoot, plugin.directory)).description);
}
