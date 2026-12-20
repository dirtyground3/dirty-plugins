"""DirtyTasks file organization in the Python backend and the Go hub, on real files.

A fake Stash serves a small library whose files exist on disk and moves them for moveFiles.
Each backend works on its own copy; previews, executions, rule summaries, settings and recovery
must match once each copy's folder is replaced by <BASE>. Source fingerprints and preview
digests identify files per runtime and are left out.
"""
from plugin_paths import runtime_path
import copy
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(runtime_path("DirtyPlugins")))
sys.path.insert(0, str(runtime_path("DirtyTasks")))
import dirty_plugins_storage as storage
import dirty_tasks_organization
from test_dirty_tasks_sources import Backend as SourceBackend


class FakeStash:
    def __init__(self, base):
        self.base = base
        self.roots = [str(base / "library" / "a"), str(base / "library" / "b")]
        self.scenes, self.jobs, self.moves, self.queued = {}, [], [], []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                encoded = json.dumps(fake.graphql(body["query"], body.get("variables") or {})).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.port = self.server.server_address[1]

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def add(self, scene_id, title, files, **values):
        scene = {"id": scene_id, "title": title, "date": "2021-05-01", "organized": False,
                 "studio": {"name": "Studio", "parent_studio": None}, "performers": [], "tags": [], "groups": [],
                 "stash_ids": [], "rating100": None, "files": [], **values}
        for file_id, relative, content in files:
            path = Path(self.base, *relative.split("/"))
            if content is not None:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)
            scene["files"].append({"id": file_id, "path": str(path), "basename": path.name, "duration": 1500, "height": 1080,
                                   "video_codec": "h264"})
        self.scenes[scene_id] = scene

    def matches(self, scene, condition):
        title = (condition.get("title") or {}).get("value")
        return (title is None or title.lower() in (scene["title"] or "").lower()) and \
            ("organized" not in condition or scene["organized"] == condition["organized"])

    def graphql(self, query, variables):
        data = {}
        if "configuration" in query:
            data["configuration"] = {"general": {"stashes": [{"path": root, "excludeVideo": False} for root in self.roots]
                                                 + [{"path": str(self.base / "images"), "excludeVideo": True}]}}
        if "findScenes(" in query:
            rows = sorted(self.scenes.values(), key=lambda scene: int(scene["id"]))
            if variables.get("ids") is not None:
                rows = [row for row in rows if row["id"] in variables["ids"]]
            if variables.get("scene"):
                rows = [row for row in rows if self.matches(row, variables["scene"])]
            page, size = variables["filter"]["page"], variables["filter"]["per_page"]
            data["findScenes"] = {"count": len(rows), "scenes": copy.deepcopy(rows[(page - 1) * size:page * size])}
        if "findFiles(" in query:
            files = [file for scene in self.scenes.values() for file in scene["files"] if file["id"] in variables["ids"]]
            data["findFiles"] = {"files": [{"id": file["id"], "path": file["path"]} for file in files]}
        if "moveFiles" in query:
            change = variables["input"]
            file = next(file for scene in self.scenes.values() for file in scene["files"] if file["id"] == change["ids"][0])
            target = Path(change["destination_folder"], change.get("destination_basename") or file["basename"])
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(file["path"], target)
            file.update(path=str(target), basename=target.name)
            self.moves.append(change)
            data["moveFiles"] = True
        if "jobQueue" in query:
            data["jobQueue"] = self.jobs
        if "runPluginTask" in query:
            self.queued.append(variables)
            data["runPluginTask"] = str(len(self.queued))
        return {"data": data}


def library(stash):
    a = "library/a"
    Path(stash.roots[1]).mkdir(parents=True)
    stash.add("1", "Morning", [("11", a + "/in/first.mp4", b"1"), ("12", a + "/in/second.mkv", b"22")])
    stash.add("2", "Gone", [("21", a + "/in/gone.mp4", None)])
    stash.add("3", "Outside", [("31", "elsewhere/outside.mp4", b"3")])
    stash.add("4", "Twin", [("41", a + "/x/twin.mp4", b"4")])
    stash.add("5", "Twin", [("51", a + "/y/twin.mp4", b"5")])
    stash.add("6", "Placed", [("61", a + "/Studio/2021/2021-05-01 - Placed.mp4", b"6")])
    stash.add("7", "Taken", [("71", a + "/in/taken.mp4", b"7")])
    Path(stash.base, "library/a/Studio/2021/2021-05-01 - Taken.mp4").write_bytes(b"other")
    stash.add("8", "CON", [("81", a + "/in/con.mp4", b"8")], date=None)
    stash.add("9", "Travel far", [("91", a + "/in/travel.mp4", b"9")], studio=None, organized=True)


def settings(stash, **extra):
    return {"moveEnabled": True, "renameEnabled": True, "maxFilenameLength": 180, "multiValueSeparator": ", ",
            "moveRules": [
                {"name": "Far", "condition": {"scene": {"title": {"value": "far", "modifier": "INCLUDES"}}},
                 "destinationRoot": stash.roots[1], "hierarchyLevels": ["{studio}"]},
                {"name": "Rest", "condition": {"scene": {"organized": False}}, "hierarchyLevels": ["{studio}", "{year}"]},
            ],
            "renameRules": [{"name": "", "condition": {}, "pattern": "{date} - {title}"}], **extra}


class Backend(SourceBackend):
    def prepare(self, organization, execution=None):
        values = {"organization": organization, "execution": {"move": "manual", "rename": "manual", "tags": "manual",
                                                               "performers": "manual", "backup": "manual", "encoding": {},
                                                               "schedules": {}, **(execution or {})}}
        storage.set_plugin_settings("dirtyTasks", values, self.database)
        storage.set_metadata("dirtyTasks.settings", "actionTriggers", "1", self.database)
        storage.set_metadata("dirtyTasks.settings", "migrated", json.dumps({"dismissed": True}), self.database)

    def call(self, mode, task="organization", **args):
        payload_args = {"mode": mode, **args}
        if task:
            payload_args["task"] = task
        payload = {"server_connection": {"Scheme": "http", "Host": "127.0.0.1", "Port": self.stash.port,
                                         "PluginDir": str(self.folder)}, "args": payload_args}
        result = subprocess.run(self.command, input=json.dumps(payload).encode(), capture_output=True, timeout=60,
                                env={**os.environ, "DIRTY_PLUGINS_DATABASE_PATH": str(self.database)})
        self.code, self.log = result.returncode, result.stderr.decode(errors="replace")
        envelope = json.loads(result.stdout)
        if "error" in envelope:
            return {"error": envelope["error"]}
        output = envelope["output"]
        return json.loads(output) if isinstance(output, str) else output


def portable(stash, value):
    """Each backend's folder as <BASE>, with forward slashes, and nothing that identifies files per runtime."""
    text = json.dumps(value)
    for base in {str(stash.base), str(stash.base.resolve())}:
        text = text.replace(json.dumps(base)[1:-1], "<BASE>")
    if os.name == "nt":
        text = re.sub(r"<BASE>[^\"]*", lambda match: match.group(0).replace("\\\\", "/"), text)
    value = json.loads(text)

    def strip(item):
        if isinstance(item, dict):
            return {key: strip(entry) for key, entry in item.items()
                    if key not in ("source_fingerprint", "plan_digest", "confirmed_plan_digest", "strategy_hash")}
        if isinstance(item, list):
            return [strip(entry) for entry in item]
        return item
    return strip(value)


def layout(stash):
    root = stash.base / "library"
    return sorted(str(path.relative_to(root)).replace("\\", "/") for path in root.rglob("*") if path.is_file())


@unittest.skipUnless(os.environ.get("DIRTY_GO_HUB"), "requires a built Go executable")
class Organization(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)

    def backends(self, label=""):
        for name, native in (("python", None), ("go", os.environ["DIRTY_GO_HUB"])):
            base = self.base / (label + name)
            base.mkdir()
            stash = FakeStash(base)
            self.addCleanup(stash.close)
            library(stash)
            yield name, Backend(base / "backend", stash, native), stash

    def assertSame(self, outcomes):
        names = [name for name, _ in outcomes]
        for (name, value) in outcomes[1:]:
            self.assertEqual(value, outcomes[0][1], f"{name} differs from {names[0]}")

    def native_backend(self):
        stash = FakeStash(self.base)
        self.addCleanup(stash.close)
        library(stash)
        backend = Backend(self.base / "native", stash, os.environ["DIRTY_GO_HUB"])
        backend.prepare(settings(stash))
        return backend, stash

    def test_upgrade_preserves_reviewed_destinations_and_file_identities(self):
        backend, stash = self.native_backend()
        legacy = Backend(self.base / "legacy", stash)
        legacy.prepare(settings(stash))
        preview = legacy.call("preview", overrides={"11": stash.roots[1]})
        # Upgrade a snapshot of the old database without re-previewing in Go.
        with closing(sqlite3.connect(legacy.database)) as source, closing(sqlite3.connect(backend.database)) as copy_db:
            source.backup(copy_db)
        result = backend.call("execute", expectedStrategyHash=preview["strategy_hash"], expectedPlanDigest=preview["plan_digest"])
        self.assertEqual(result["plan_digest"], preview["plan_digest"])
        self.assertEqual((result["completed"], result["failed"], result["unreviewed"]), (3, 0, 0))
        moved = next(op for op in result["operations"] if op["file_id"] == "11")
        self.assertIn(Path(stash.roots[1]), Path(moved["destination_path"]).parents)

    def test_live_automation_is_never_recoverable(self):
        backend, stash = self.native_backend()
        owner = json.dumps({"kind": "organization", "owner": "live"})
        storage.set_metadata("dirtyTasks.work", "active", owner, backend.database)
        for label in ("after Scan #12", "after Identify #13", "scheduled Move into folders (Sun 2026-12-20 03:00)"):
            with self.subTest(label=label):
                stash.jobs = [{"id": "14", "status": "RUNNING", "description": "Running plugin task: DirtyTasks: " + label}]
                self.assertEqual(backend.call("organizationRecoveryStatus", task=None), {"required": False})
                self.assertEqual(backend.call("recoverOrganization", task=None), {"recovered": False})
                self.assertEqual(storage.get_metadata("dirtyTasks.work", "active", backend.database), owner)
        stash.jobs[0]["status"] = "FAILED"
        self.assertEqual(backend.call("recoverOrganization", task=None), {"recovered": True})

    def test_deferred_empty_scene_lists_never_select_the_whole_library(self):
        backend, stash = self.native_backend()
        preview = backend.call("preview")
        backend.prepare(settings(stash, approvedStrategyHash=preview["strategy_hash"]), {"move": "scan", "rename": "scan"})
        storage.set_metadata("dirtyTasks.work", "active", json.dumps({"kind": "organization", "owner": "lost"}), backend.database)
        for _ in range(2):
            self.assertEqual(backend.call("automation", automationTrigger="scan", scenes=[]), {"coalesced": True})
        self.assertEqual(backend.call("recoverOrganization", task=None), {"recovered": True})
        pending = stash.queued[0]["args"]
        self.assertEqual(pending["scenes"], [])
        self.assertTrue(backend.call(**pending)["skipped"])
        self.assertTrue(backend.call(**dict(pending, scenes=None))["skipped"])
        self.assertFalse(stash.moves)
        self.assertEqual(backend.call(**dict(pending, scenes=[9]))["completed"], 1)
        self.assertEqual([move["ids"] for move in stash.moves], [["91"]])

    def test_same_size_changes_before_and_during_execute(self):
        backend, stash = self.native_backend()
        first, second = [Path(file["path"]) for file in stash.scenes["1"]["files"]]
        stamp = 1797600000000000000
        self.assertEqual(float(stamp), float(stamp + 100))
        for path in (first, second):
            os.utime(path, ns=(stamp, stamp))
        preview = backend.call("preview")
        first.write_bytes(b"x")
        os.utime(first, ns=(stamp, stamp + 100))
        if first.stat().st_mtime_ns == stamp:
            self.skipTest("The temporary filesystem cannot represent 100 ns changes")
        graphql = stash.graphql

        def change_before_move(query, variables):
            if "findFiles(" in query and variables.get("ids") == ["12"]:
                second.write_bytes(b"xx")
                os.utime(second, ns=(stamp, stamp + 100))
            return graphql(query, variables)

        stash.graphql = change_before_move
        result = backend.call("execute", expectedStrategyHash=preview["strategy_hash"], expectedPlanDigest=preview["plan_digest"])
        self.assertEqual((result["unreviewed"], result["failed"], result["completed"]), (1, 1, 1))
        self.assertEqual(result["failures"][0]["file_id"], "12")
        self.assertEqual([move["ids"] for move in stash.moves], [["91"]])
        self.assertEqual((first.read_bytes(), second.read_bytes()), (b"x", b"xx"))

    @unittest.skipUnless(os.name == "nt", "Windows directory attributes")
    def test_writable_destination_with_read_only_directory_attribute(self):
        import ctypes
        backend, stash = self.native_backend()
        root = Path(stash.roots[1])
        attributes = root.stat().st_file_attributes
        set_attributes = ctypes.windll.kernel32.SetFileAttributesW
        self.assertTrue(set_attributes(str(root), attributes | 1))
        self.addCleanup(set_attributes, str(root), attributes)
        preview = backend.call("preview")
        self.assertEqual(next(op["status"] for op in preview["operations"] if op["file_id"] == "91"), "ready")
        result = backend.call("execute", expectedStrategyHash=preview["strategy_hash"], expectedPlanDigest=preview["plan_digest"])
        self.assertIn("91", [op["file_id"] for op in result["operations"]])

    def test_shared_task_settings_and_encoding_triggers(self):
        outcomes = []
        for name, backend, stash in self.backends():
            backend.prepare(settings(stash), {"encoding": {"video": "scan", "audio": "identify"}})
            summary = {"imported": True, "removedDeleteRules": 1, "discardedReviews": 0}
            storage.set_metadata("dirtyTasks.settings", "migrated", json.dumps(summary), backend.database)
            self.assertEqual(backend.call("migrationStatus", task=None), summary)
            backend.call("dismissMigrationNotice", task=None)
            self.assertEqual(backend.call("migrationStatus", task=None), dict(summary, dismissed=True))

            def call(mode, **args):
                return backend.call(mode, task=None, section="encoding", **args)

            self.assertEqual(call("getTaskSettings"), {"settings": {"rules": [], "automationPaused": True}, "revision": 0})
            video = {"id": "video", "enabled": True, "name": "Small", "action": "resize", "width": 640, "height": 360,
                     "quality": "visual", "vmaf": 95, "encoder": "cpu", "codec": "h264", "format": "keep",
                     "mode": "automatic", "trigger": "manual", "condition": {"all": True, "scene": {"organized": True}}}
            audio = dict(video, id="audio", action="audio", codec="hevc", maxFiles=2)
            performance = {"profile": "custom", "files": 2, "priority": "low", "waitForSpace": False,
                           "folders": [{"path": str(self.base), "files": 1}]}
            value = {"rules": [video, audio], "performance": performance, "automationPaused": True}
            before = backend.call("getTaskSettings", task=None, section="organization")
            result = call("saveTaskSettings", settings=value, expectedRevision=0)
            self.assertEqual(result["revision"], 1, result)
            self.assertEqual([r["trigger"] for r in result["settings"]["rules"]], ["scan", "identify"])
            self.assertFalse(result["settings"]["automationPaused"])
            self.assertEqual(call("getTaskSettings"), result)
            self.assertEqual(backend.call("getTaskSettings", task=None, section="organization"), before)
            stored = storage.get_plugin_settings("dirtyTasks", backend.database)["encoding"]
            self.assertNotIn("automationPaused", stored)
            self.assertEqual(stored["rules"][1]["audio"], "only")
            for rule in stored["rules"]:
                self.assertNotIn("trigger", rule)
                self.assertNotIn("mode", rule)
                self.assertNotIn("all", rule["condition"])
            errors = [call("saveTaskSettings", settings=value, expectedRevision=0)]
            for bad in ({"rules": [video, video]}, {"rules": [dict(video, action="delete")]},
                        {"rules": [dict(video, vmaf=91)]}, {"rules": [dict(video, width=0)]},
                        {"performance": {"files": True}}, {"performance": {"folders": [{"path": "relative"}]}}):
                errors.append(call("saveTaskSettings", settings=bad, expectedRevision=1))
            self.assertTrue(all("error" in failure for failure in errors), errors)
            self.assertEqual(call("getTaskSettings"), result)
            outcomes.append((name, (result, stored, errors)))
        self.assertSame(outcomes)

    def test_preview_and_execute(self):
        outcomes = []
        for name, backend, stash in self.backends():
            backend.prepare(settings(stash))
            preview = backend.call("preview", settings=settings(stash))
            self.assertNotIn("error", preview, name)
            # Rules hold each copy's own paths, so each hash is checked against Python's for its settings.
            self.assertEqual(preview["strategy_hash"], dirty_tasks_organization.strategy_hash(settings(stash)), name)
            stale = backend.call("execute", expectedStrategyHash=preview["strategy_hash"], expectedPlanDigest="0" * 64)
            result = backend.call("execute", expectedStrategyHash=preview["strategy_hash"], expectedPlanDigest=preview["plan_digest"])
            # The panel keeps its own trigger; only Python repeated it in the normalized settings.
            preview["settings"].pop("automationMode", None)
            outcomes.append((name, (portable(stash, preview), stale, portable(stash, result), backend.code, layout(stash))))
        self.assertSame(outcomes)
        preview, stale, result, code, files = outcomes[0][1]
        statuses = {op["file_id"]: op["status"] for op in preview["operations"]}
        self.assertEqual(statuses, {"11": "ready", "12": "ready", "21": "warning", "31": "blocked", "41": "blocked",
                                    "51": "blocked", "61": "unchanged", "71": "blocked", "81": "blocked", "91": "ready"})
        self.assertEqual(stale, {"error": "The confirmed preview could not be found. Generate and confirm a new preview before running."})
        self.assertEqual((result["completed"], result["failed"], code), (3, 0, 0))
        self.assertIn("b/Unknown/2021-05-01 - Travel far.mp4", files, "the filtered rule moves to the other source")
        self.assertIn("a/Studio/2021/2021-05-01 - Morning - file-11.mp4", files, "files of one scene get variants")

    def test_rule_summary_and_settings(self):
        outcomes = []
        for name, backend, stash in self.backends():
            backend.prepare({})
            fresh = backend.call("getTaskSettings", task=None, section="organization")
            # A fresh installation starts from rules that need complete variables.
            self.assertTrue(all(rule["requireVariables"] for rule in fresh["settings"]["moveRules"]), name)
            summary = backend.call("ruleSummary", settings=settings(stash), action="move", seed=4)
            counts = {key: summary[key] for key in ("unmatched", "total")}, [rule["count"] for rule in summary["rules"]]
            saved = backend.call("saveTaskSettings", task=None, section="organization", settings=settings(stash, renameEnabled=False),
                                 expectedRevision=fresh["revision"])
            conflict = backend.call("saveTaskSettings", task=None, section="organization", settings={}, expectedRevision=0)
            invalid = backend.call("saveTaskSettings", task=None, section="organization",
                                   settings={"moveRules": [{"hierarchyLevels": []}, {"hierarchyLevels": []}]}, expectedRevision=1)
            outcomes.append((name, portable(stash, (fresh["revision"], counts, saved, conflict, invalid))))
        self.assertSame(outcomes)
        fresh, counts, saved, conflict, invalid = outcomes[0][1]
        self.assertEqual(counts, [{"unmatched": 0, "total": 9}, [1, 8]])
        self.assertEqual(saved["revision"], 1)
        self.assertFalse(saved["settings"]["renameEnabled"])
        self.assertIn("changed in another session", conflict["error"])
        self.assertEqual(invalid, {"error": "Choose a scene filter for destination rule 1."})

    def test_automation_applies_the_approved_strategy(self):
        outcomes = []
        for name, backend, stash in self.backends():
            backend.prepare(settings(stash))
            preview = backend.call("preview")
            backend.prepare(settings(stash, approvedStrategyHash=preview["strategy_hash"]), {"move": "scan", "rename": "scan"})
            result = backend.call("automation", automationTrigger="scan")
            outcomes.append((name, (portable(stash, result), layout(stash))))
        self.assertSame(outcomes)
        self.assertEqual(outcomes[0][1][0]["completed"], 3)

    def test_recovery_and_the_file_reservation(self):
        outcomes = []
        for name, backend, stash in self.backends():
            backend.prepare(settings(stash))
            storage.set_metadata("dirtyTasks.work", "active", json.dumps({"kind": "organization", "owner": "lost"}), backend.database)
            busy = backend.call("execute", expectedStrategyHash="x", expectedPlanDigest="y")
            deferred = backend.call("automation", automationTrigger="scan")
            stash.jobs = [{"id": "1", "status": "RUNNING", "description": "DirtyTasks: organization: apply"}]
            running = backend.call("organizationRecoveryStatus", task=None)
            stash.jobs = []
            required = backend.call("organizationRecoveryStatus", task=None)
            recovered = backend.call("recoverOrganization", task=None)
            again = backend.call("organizationRecoveryStatus", task=None)
            pending = storage.get_metadata("dirtyTasks.work", "pendingOrganization:scan", backend.database)
            queued = [{key: value for key, value in job.items() if key != "id"} for job in stash.queued]
            outcomes.append((name, (busy, deferred, running, required, recovered, again, pending, queued)))
        self.assertSame(outcomes)
        busy, deferred, running, required, recovered, again, pending, queued = outcomes[0][1]
        self.assertEqual(busy, {"error": "Another file task is active. Finish, cancel, or recover it before starting this task."})
        self.assertEqual(deferred, {"coalesced": True})
        self.assertEqual((running, required, recovered, again), ({"required": False}, {"required": True}, {"recovered": True},
                                                                 {"required": False}))
        self.assertIsNone(pending, "recovery queues the deferred run")
        self.assertEqual([job["args"] for job in queued], [{"mode": "automation", "automationTrigger": "scan", "task": "organization"}])


if __name__ == "__main__":
    unittest.main()
