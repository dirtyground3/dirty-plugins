// The Go programs. A change here or in the Go module offers every system's program again, so keep
// everything else about the build in build.mjs.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import lib from "./build-lib.cjs";

const { root, HUB_LICENSES, HUB_PROGRAM, NATIVE_MODULE } = lib;
const run = promisify(execFile);
const module = path.join(root, NATIVE_MODULE);

async function go(args, { os, arch } = {}) {
  const env = { ...process.env, CGO_ENABLED: "0", ...(os && { GOOS: os, GOARCH: arch }) };
  try {
    return (await run("go", args, { cwd: module, env, maxBuffer: 1 << 26 })).stdout.trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error("Building DirtyPlugins needs Go on PATH; " + NATIVE_MODULE + "/go.mod names the version.");
  }
}

/** Build each target's program at its `output` and write the licenses of what they contain into its folder. */
export async function buildPrograms(targets) {
  const modules = new Map();
  await Promise.all(
    targets.map(async target => {
      const flags = ["-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid="];
      await go(["build", ...flags, "-o", target.output, "./cmd/" + HUB_PROGRAM], target);
      fs.chmodSync(target.output, 0o755);
      const format = "{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}{{end}}";
      const listed = await go(["list", "-deps", "-f", format, "./cmd/" + HUB_PROGRAM], target);
      for (const line of listed.split(/\r?\n/).filter(Boolean)) modules.set(...line.split("\t"));
    }),
  );
  const [version, goroot] = (await go(["env", "GOVERSION", "GOROOT"])).split(/\r?\n/);
  const licenses = [["The Go standard library " + version, goroot], ...[...modules].sort()].map(([name, directory]) => {
    const files = fs.readdirSync(directory).filter(file => /^(licen[cs]e|copying|notice|patents)/i.test(file));
    if (!files.length) throw new Error("No license file in " + name);
    const texts = files.map(file => fs.readFileSync(path.join(directory, file), "utf8").replace(/\r\n/g, "\n").trim());
    return "=== " + name + " ===\n\n" + texts.join("\n\n") + "\n";
  });
  for (const target of targets)
    fs.writeFileSync(path.join(path.dirname(target.output), HUB_LICENSES), licenses.join("\n"));
}
