"""Opt-in integration against an isolated Stash; never contacts port 9999.

python -B tests/test_dirty_compactor_stash_integration.py --binary /path/to/stash
Add --serve to leave the synthetic fixture open for browser review until Ctrl+C.
Add --development after `npm run build:dev` to decode the served inline TSX maps.
"""
from plugin_paths import runtime_path
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request

REPO = Path(__file__).resolve().parents[1]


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


class Fixture:
    def __init__(self, binary, prefix="dirty-compactor-stash-", prepare=None):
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
            shutil.copytree(runtime_path(name), self.root / "plugins" / installed,
                            ignore=shutil.ignore_patterns("runtime", "__pycache__", "*.sqlite*", "*.pyc"))
        config = {"database": str(self.root / "stash.sqlite"), "generated": str(self.root / "generated"),
                  "metadata": str(self.root / "metadata"), "cache": str(self.root / "cache"),
                  "blobs_path": str(self.root / "blobs"), "plugins_path": str(self.root / "plugins"),
                  "scrapers_path": str(self.root / "scrapers"), "ffmpeg_path": shutil.which("ffmpeg"),
                  "ffprobe_path": shutil.which("ffprobe"), "python_path": sys.executable}
        lines = [key + ": " + json.dumps(value) for key, value in config.items()]
        lines += ["stash:", "  - path: " + json.dumps(str(self.root / "media")), "    excludeimage: false", "    excludevideo: false"]
        (self.root / "config.yml").write_text("\n".join(lines), encoding="utf-8")
        if prepare:
            prepare(self.root)
        self.log = (self.root / "stash.log").open("wb")
        self.process = subprocess.Popen([str(binary), "--config", str(self.root / "config.yml"), "--host", "127.0.0.1", "--port", str(self.port), "--nobrowser"],
                                        cwd=self.root, stdout=self.log, stderr=self.log,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        wait_for(lambda: self.gql("{version{version}}"))

    def gql(self, query, variables=None):
        request = urllib.request.Request(self.url + "/graphql", json.dumps({"query": query, "variables": variables or {}}).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=120) as response:
            result = json.load(response)
        if result.get("errors"):
            raise RuntimeError(str(result["errors"]))
        return result["data"]

    def op(self, mode, **args):
        args["mode"] = mode
        args.setdefault("task", "encoding")
        value = self.gql("mutation($args:Map!){runPluginOperation(plugin_id:\"dirtyTasks\",args:$args)}", {"args": args})["runPluginOperation"]
        for _ in range(4):
            if isinstance(value, str):
                value = json.loads(value)
            elif isinstance(value, dict) and "error" in value:
                raise RuntimeError(value["error"])
            elif isinstance(value, dict) and "output" in value:
                value = value["output"]
            else:
                break
        return value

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
    registry = json.loads((REPO / "scripts" / "plugin-registry.json").read_text(encoding="utf-8"))
    # Declared, pinned npm packages (Stats' modular ECharts) are the only other allowed inputs.
    packages = ["node_modules/" + name + "/" for item in registry if item["directory"] == directory
                for name in item.get("bundledPackages", [])]
    # Generated settings metadata the plugin declares is data, not another plugin's implementation.
    generated = [".build/generated/" + name + ".settings.ts" for item in registry if item["directory"] == directory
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


def verify_frontend(fixture):
    detail = verify_served_bundle(fixture, "DirtyTasks", "dirtyTasks", "dirtyTasks.js",
                                  {"Settings": "Settings", "OutputReview": "OutputReview"})
    print("PASS: " + detail, flush=True)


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


def exercise(fixture):
    fixture.gql("mutation{reloadPlugins}")
    fixture.gql("mutation{setPluginsEnabled(enabledMap:{dirtyPlugins:true,dirtyTasks:true})}")
    verify_frontend(fixture)
    source = fixture.root / "media" / "synthetic.mp4"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-t", "3", "-c:v", "libx264", "-crf", "5", str(source)], check=True)
    original = source.read_bytes()
    fixture.scan()
    scene = fixture.gql("{findScenes{scenes{id files{id}}}}") ["findScenes"]["scenes"][0]
    fixture.gql("mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}", {"input": {"id": scene["id"], "title": "Synthetic encoding fixture", "rating100": 80, "details": "Preserve this metadata"}})
    rule = {"id": "reduce", "name": "Synthetic resize", "enabled": True, "mode": "manual", "condition": {"all": True, "scene": {}, "find": {}, "query": ""},
            "action": "resize", "width": 320, "height": 180, "mbps": .2, "codec": "h264", "encoder": "cpu", "format": "keep"}
    fixture.settings([rule])
    preview = fixture.op("preview")
    preview = fixture.wait_record("getPreview", preview["id"], {"ready"})
    assert preview["counts"].get("ready") == 1, preview
    run = fixture.op("startRun", id=preview["id"])
    run = fixture.wait_record("getRun", run["id"], {"completed"})
    assert run["counts"].get("completed") == 1, run
    current = fixture.gql("query($id:ID!){findScene(id:$id){id title details rating100 files{id path width height}}}", {"id": scene["id"]})["findScene"]
    assert current["id"] == scene["id"] and current["title"] == "Synthetic encoding fixture"
    assert current["details"] == "Preserve this metadata" and current["rating100"] == 80
    assert len(current["files"]) == 2, current
    assert current["files"][0]["id"] == scene["files"][0]["id"], "Original stays primary"
    assert source.read_bytes() == original
    output = next(f for f in current["files"] if f["id"] != scene["files"][0]["id"])
    assert (output["width"], output["height"]) == (320, 180)
    assert Path(output["path"]).exists() and run["addedBytes"] > 0 and run["actualSavings"] == 0
    assert fixture.gql("{findScenes{count}}") ["findScenes"]["count"] == 1, "No duplicate scene remains"
    preview = fixture.op("preview")
    preview = fixture.wait_record("getPreview", preview["id"], {"ready"})
    assert not preview["counts"].get("ready"), preview
    assert preview["counts"].get("unchanged") == 2
    print("PASS: same scene, two files, original bytes/primary/metadata preserved, output attached, repeat runs skipped", flush=True)
    rule.update(width=160, height=90)
    fixture.settings([rule])
    execution = fixture.op("getTaskSettings", section="execution")
    fixture.op("saveTaskSettings", section="execution", settings={**execution["settings"], "encoding": {rule["id"]: "generate"}}, expectedRevision=execution["revision"])
    trigger = {"automationTrigger": "generate", "jobId": "synthetic-generate", "startTime": datetime.now(timezone.utc).isoformat()}
    fixture.op("startAutomaticRun", **trigger)
    automatic = wait_for(lambda: next((r for r in fixture.op("listRuns") if r["automatic"]), None))
    automatic = fixture.wait_record("getRun", automatic["id"], {"completed"})
    assert automatic["counts"].get("completed") == 1, automatic
    assert fixture.op("startAutomaticRun", **trigger)["duplicate"]
    assert len(fixture.gql("query($id:ID!){findScene(id:$id){files{id}}}", {"id": scene["id"]})["findScene"]["files"]) == 3
    execution = fixture.op("getTaskSettings", section="execution")
    fixture.op("saveTaskSettings", section="execution", settings={**execution["settings"], "encoding": {rule["id"]: "manual"}}, expectedRevision=execution["revision"])
    assert fixture.op("startAutomaticRun", **dict(trigger, jobId="manual-skip"))["paused"]
    assert source.read_bytes() == original
    print("PASS: per-rule Generate trigger runs encoding, deduplicates events and Manual blocks automation", flush=True)

    def manage(mode, run_id):
        queued = fixture.op(mode, id=run_id, **({"confirmed": True} if mode == "deleteOriginals" else {}))
        action_id = queued["fileAction"]["id"]
        def finished():
            action = fixture.op("getRun", id=run_id).get("fileAction") or {}
            return action if action.get("id") == action_id and action.get("status") == "completed" else None
        return wait_for(finished)

    assert manage("makePrimary", run["id"])["changed"] == 1
    assert not fixture.op("getRun", id=run["id"])["fileActions"]["makePrimary"], "Already primary: action is unavailable"
    try:
        fixture.op("makePrimary", id=run["id"])
        raise AssertionError("A stale click must not queue an action with no eligible files")
    except RuntimeError as error:
        assert "No eligible files" in str(error)
    # Retain an original whose bytes changed after encoding, even at the same size.
    source.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    assert manage("deleteOriginals", run["id"])["changed"] == 0
    assert source.exists()
    source.write_bytes(original)
    assert manage("makePrimary", automatic["id"])["changed"] == 1
    assert manage("deleteOriginals", run["id"])["changed"] == 1
    assert not source.exists(), "Only the original is deleted from disk"
    current = fixture.gql("query($id:ID!){findScene(id:$id){title details rating100 files{id path}}}", {"id": scene["id"]})["findScene"]
    assert len(current["files"]) == 2 and all(Path(file["path"]).is_file() for file in current["files"])
    assert current["files"][0]["id"] != output["id"], "An unrelated current primary is preserved"
    assert current["title"] == "Synthetic encoding fixture" and current["details"] == "Preserve this metadata" and current["rating100"] == 80
    assert not fixture.op("getRun", id=run["id"])["fileActions"]["deleteOriginals"], "Deleted originals: action is unavailable"
    try:
        fixture.op("deleteOriginals", id=run["id"], confirmed=True)
        raise AssertionError("A stale deletion click must not queue an empty action")
    except RuntimeError as error:
        assert "No eligible files" in str(error)
    print("PASS: job-scoped primary changes, already-primary skip, changed-original retention and native old-file deletion", flush=True)
    exercise_parallel(fixture, dict(rule, width=320, height=180))


def exercise_parallel(fixture, rule):
    # Two distinct videos avoid Stash's duplicate detection. The earlier scene
    # has only generated files and must not participate in this batch.
    originals = {}
    for angle in (90, 180):
        source = fixture.root / "media" / ("parallel-%d.mp4" % angle)
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25",
                        "-vf", "hue=h=%d" % angle, "-t", "4", "-c:v", "libx264", "-crf", "5", str(source)], check=True)
        originals[str(source)] = source.read_bytes()
    fixture.scan()
    fixture.settings([rule], performance={"profile": "custom", "files": 2, "perDrive": 2, "ffmpeg": 2,
                                          "software": 2, "cpu": 4, "threads": 1})
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"].get("ready") == 2, preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    assert run["counts"].get("completed") == 2, run
    scenes = fixture.gql("{findScenes{scenes{id files{id path width height}}}}")["findScenes"]["scenes"]
    assert len(scenes) == 3, scenes
    for path, contents in originals.items():
        scene, = [s for s in scenes if s["files"][0]["path"] == path]
        original, output = scene["files"]
        assert Path(original["path"]).read_bytes() == contents
        assert (output["width"], output["height"]) == (320, 180) and Path(output["path"]).exists()
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"].get("unchanged") == 6, preview
    print("PASS: two-file batch attached both outputs, preserved primary originals and skipped repeat work", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--serve", action="store_true")
    add_build_mode_argument(parser)
    args = parser.parse_args()
    select_build_mode(args)
    fixture = Fixture(args.binary)
    try:
        print("FIXTURE " + fixture.url + " " + str(fixture.root), flush=True)
        exercise(fixture)
        if args.serve:
            print("UI " + fixture.url + "/plugins/dirty-plugins?plugin=dirtyTasks", flush=True)
            while True:
                time.sleep(1)
    except Exception as error:
        fixture.log.flush()
        print((fixture.root / "stash.log").read_text(errors="replace")[-2500:], flush=True)
        print("INTEGRATION FAILURE: " + repr(error), flush=True)
        raise
    finally:
        fixture.close()


if __name__ == "__main__":
    main()
