"""An isolated Stash with staged plugins and synthetic media, shared by the opt-in integration suites.

It listens on a random local port and never contacts the live library on port 9999.
"""
import argparse
import base64
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request

from plugin_paths import ROOT, program_package, program_path, runtime_path

REGISTRY = json.loads((ROOT / "scripts" / "plugin-registry.json").read_text(encoding="utf-8"))


def wait_for(function, timeout=90):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        try:
            result = function()
            if result:
                return result
        except Exception as error:
            last = error
        time.sleep(.25)
    raise RuntimeError("Timed out: " + str(last))


def stage_plugin(root, directory, plugin_id):
    """Install one staged plugin into the fixture, as its package would."""
    shutil.copytree(runtime_path(directory), root / "plugins" / plugin_id)
    package = program_package()
    if directory == "DirtyPlugins" and package:
        shutil.copytree(program_path(package), root / "plugins" / package)


class Fixture:
    def __init__(self, binary, prefix="dirty-tasks-stash-", prepare=None):
        self.prefix = prefix
        self.directory = tempfile.TemporaryDirectory(prefix=prefix, ignore_cleanup_errors=True)
        self.root = Path(self.directory.name)
        self.process = None
        self.log = None
        try:
            self._start(binary, prepare)
        except BaseException:
            self.close()
            raise

    def _start(self, binary, prepare):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            self.port = listener.getsockname()[1]
        self.url = "http://127.0.0.1:" + str(self.port)
        assert self.port != 9999
        for name in ("media", "generated", "metadata", "cache", "blobs", "plugins", "scrapers"):
            (self.root / name).mkdir()
        for name, installed in (("DirtyPlugins", "dirtyPlugins"), ("DirtyTasks", "dirtyTasks")):
            stage_plugin(self.root, name, installed)
        config = {"database": str(self.root / "stash.sqlite"), "generated": str(self.root / "generated"),
                  "metadata": str(self.root / "metadata"), "cache": str(self.root / "cache"),
                  "blobs_path": str(self.root / "blobs"), "plugins_path": str(self.root / "plugins"),
                  "scrapers_path": str(self.root / "scrapers"), "ffmpeg_path": shutil.which("ffmpeg"),
                  "ffprobe_path": shutil.which("ffprobe")}
        lines = [key + ": " + json.dumps(value) for key, value in config.items()]
        lines += ["stash:", "  - path: " + json.dumps(str(self.root / "media")), "    excludeimage: false", "    excludevideo: false"]
        (self.root / "config.yml").write_text("\n".join(lines), encoding="utf-8")
        if prepare:
            prepare(self.root)
        self.log = (self.root / "stash.log").open("wb")
        environment = os.environ.copy()
        environment.pop("DIRTY_PLUGINS_DATABASE_PATH", None)
        self.process = subprocess.Popen([str(Path(binary).resolve()), "--config", str(self.root / "config.yml"), "--host", "127.0.0.1", "--port", str(self.port), "--nobrowser"],
                                        cwd=self.root, env=environment, stdout=self.log, stderr=self.log,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        wait_for(lambda: self.gql("{version{version}}"))

    def gql(self, query, variables=None):
        request = urllib.request.Request(self.url + "/graphql", json.dumps({"query": query, "variables": variables or {}}).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=120) as response:
            result = json.load(response)
        if result.get("errors"):
            raise RuntimeError(str(result["errors"]))
        return result["data"]

    def operation(self, plugin, mode, **args):
        """A plugin operation's own answer, without Stash's and the hub's envelopes."""
        value = self.gql("mutation($plugin:ID!,$args:Map!){runPluginOperation(plugin_id:$plugin,args:$args)}",
                         {"plugin": plugin, "args": {"mode": mode, **args}})["runPluginOperation"]
        for _ in range(5):
            if isinstance(value, str):
                value = json.loads(value)
            elif isinstance(value, dict) and value.get("error"):
                raise RuntimeError(value["error"])
            elif isinstance(value, dict) and "output" in value:
                value = value["output"]
            else:
                return value
        raise AssertionError(value)

    def op(self, mode, **args):
        return self.operation("dirtyTasks", mode, **{"task": "encoding", **args})

    def settings(self, rules, paused=True, performance=None):
        execution = self.op("getTaskSettings", section="execution")
        self.op("saveTaskSettings", section="execution", expectedRevision=execution["revision"],
                settings={**execution["settings"], "encoding": {str(r["id"]): "manual" if paused else "scan" for r in rules}})
        revision = self.op("getTaskSettings", section="encoding")["revision"]
        return self.op("saveTaskSettings", section="encoding", expectedRevision=revision,
                       settings={"rules": rules, "automationPaused": paused, "performance": performance or {}})

    def scan(self):
        self.gql("mutation($input:ScanMetadataInput!){metadataScan(input:$input)}", {"input": {"paths": [str(self.root / "media")], "scanGenerateCovers": False}})
        wait_for(lambda: not self.gql("{jobQueue{id}}") ["jobQueue"])

    def wait_record(self, mode, record_id, statuses):
        def poll():
            value = self.op(mode, id=record_id)
            if value["status"] in ("failed", "recovery"):
                raise AssertionError(json.dumps(value))
            return value if value["status"] in statuses else None
        return wait_for(poll)

    def close(self):
        if self.process:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        if self.log:
            self.log.close()
        # Only this freshly-created, named fixture tree is ever cleaned up.
        assert self.root.name.startswith(self.prefix)
        self.directory.cleanup()


@contextmanager
def open_fixture(args, *directories, prefix="dirty-tasks-stash-", prepare=None):
    """A running fixture with the hub and these plugins enabled; a failure prints the end of Stash's log."""
    enabled = {plugin["id"]: plugin["directory"] in ("DirtyPlugins", *directories) for plugin in REGISTRY
               if plugin["directory"] in ("DirtyPlugins", "DirtyTasks", *directories)}

    def install(root):
        for plugin in REGISTRY:
            if plugin["id"] in enabled and not (root / "plugins" / plugin["id"]).exists():
                stage_plugin(root, plugin["directory"], plugin["id"])
        if prepare:
            prepare(root)

    fixture = Fixture(args.binary, prefix=prefix, prepare=install)
    try:
        fixture.gql("mutation{reloadPlugins}")
        fixture.gql("mutation($enabled:BoolMap!){setPluginsEnabled(enabledMap:$enabled)}", {"enabled": enabled})
        print("FIXTURE " + fixture.url + " " + str(fixture.root), flush=True)
        yield fixture
    except Exception:
        fixture.log.flush()
        print((fixture.root / "stash.log").read_text(encoding="utf-8", errors="replace")[-3500:], flush=True)
        raise
    finally:
        fixture.close()


def parse_arguments(doc, configure=None):
    parser = argparse.ArgumentParser(description=doc)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--serve", action="store_true", help="Keep the fixture open for browser review")
    parser.add_argument("--stop-file", type=Path, help="End --serve and clean up when this file exists")
    add_build_mode_argument(parser)
    if configure:
        configure(parser)
    args = parser.parse_args()
    select_build_mode(args)
    return args


def serve(args, fixture, path):
    """With --serve, keep the fixture open at this page until the stop file appears."""
    if not args.serve:
        return
    print("UI " + fixture.url + path, flush=True)
    while not args.stop_file or not args.stop_file.exists():
        time.sleep(1)


def add_build_mode_argument(parser):
    parser.add_argument("--development", action="store_true",
                        help="Check a development build (npm run build:dev) and decode its inline TSX maps")


# The staged build the checks expect; the served bundle shows which one Stash loaded.
EXPECTED_MODE = {"value": "release"}


def select_build_mode(args):
    EXPECTED_MODE["value"] = "development" if args.development else "release"


def verify_served_bundle(fixture, directory, plugin_id, entry, components, required=()):
    """Check Stash's real aggregated endpoint, not individual assets.

    Release staging must be served byte-for-byte without a map (the build's
    boundary plugin already admits only the plugin's own inputs). A development
    build also decodes the inline map at the named components' compiled entry
    lines back to their embedded TSX.
    """
    staged = runtime_path(directory, entry).read_bytes()
    with urllib.request.urlopen(fixture.url + "/plugin/" + plugin_id + "/javascript") as response:
        served = response.read()
    assert served == staged + b"\n", "Stash must serve the exact sole compiled bundle plus its final newline"
    owner = "plugins/" + directory + "/"
    # Declared, pinned npm packages (Stats' modular ECharts) are the only other allowed inputs.
    packages = ["node_modules/" + name + "/" for item in REGISTRY if item["directory"] == directory
                for name in item.get("bundledPackages", [])]
    # Generated settings metadata the plugin declares is data, not another plugin's implementation.
    generated = [".build/generated/" + name + ".settings.ts" for item in REGISTRY if item["directory"] == directory
                 for name in item.get("generatedImports", [])]
    mode = "development" if b"sourceMappingURL=data:" in served else "release"
    assert mode == EXPECTED_MODE["value"], "Stash serves a " + mode + " build; run the matching npm run build command"
    if mode == "release":
        return "exact sole served release bundle without a map"
    assert served.count(b"sourceMappingURL=data:") == 1, "one bundle, one inline development map"
    encoded = re.search(rb"sourceMappingURL=data:application/json;base64,([^\s]+)", served).group(1)
    source_map = json.loads(base64.b64decode(encoded))
    assert source_map["version"] == 3 and source_map["mappings"]
    assert len(source_map["sources"]) == len(source_map["sourcesContent"])
    # Map sources are relative to the staged output (for example ../../../generated/<id>.settings.ts).
    # Every bundle also compiles the hub's shared host binding and value helpers.
    shared = "plugins/DirtyPlugins/src/shared/"
    assert all(owner in name or shared in name or any(name.endswith(path[len(".build"):]) for path in generated)
               or any(package in name for package in packages)
               for name in source_map["sources"]), "only plugin-owned and shared sources; no React or hub copies"
    assert all(isinstance(text, str) and text for text in source_map["sourcesContent"])
    assert all(any(name.endswith(suffix) for name in source_map["sources"]) for suffix in required)
    verify_component_mappings(served, source_map, components)
    return ("exact sole served development bundle, one inline map, " + directory + " and shared sources, decoded "
            + "/".join(sorted(components)) + " TSX")


def verify_component_mappings(served, source_map, components):

    # Decode standard base64 VLQ mappings at two compiled component entry lines.
    # This checks the real served offsets and embedded TSX, without fetching
    # authored source URLs (Stash intentionally serves only aggregated assets).
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    def vlq(segment):
        values, value, shift = [], 0, 0
        for char in segment:
            digit = alphabet.index(char)
            value |= (digit & 31) << shift
            if digit & 32:
                shift += 5
            else:
                values.append(-(value >> 1) if value & 1 else value >> 1)
                value, shift = 0, 0
        assert shift == 0
        return values

    lines = served.decode().splitlines()
    wanted = {next(i for i, line in enumerate(lines) if "function " + name + "(" in line): name
                for name in components}
    source, original_line, original_column = 0, 0, 0
    mapped = set()
    for line_number, line in enumerate(source_map["mappings"].split(";")):
        for segment in filter(None, line.split(",")):
            fields = vlq(segment)
            if len(fields) < 4:
                continue
            source += fields[1]
            original_line += fields[2]
            original_column += fields[3]
            if line_number in wanted:
                name = wanted[line_number]
                target = components[name]
                suffix = "/" + target + ".tsx" if "/" in target else "/components/" + target + ".tsx"
                assert source_map["sources"][source].endswith(suffix)
                authored = source_map["sourcesContent"][source].splitlines()[original_line]
                assert "function " + name + "(" in authored
                mapped.add(name)
                # Later tokens on this generated line may map to the body.
                del wanted[line_number]
    assert mapped == set(components)
