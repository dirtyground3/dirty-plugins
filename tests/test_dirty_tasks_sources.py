"""DirtyTasks tag and performer updates from a stash-box source, in the Python backend and the Go hub.

One fake HTTP server is both Stash and the stash-box. Each backend runs the same scenario on its own
database; results, Stash writes and saved checks must match. With DIRTY_GO_HUB set, the Go hub also
reuses checks the Python backend saved, so the identities hash the same way.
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
import dirty_plugins_storage as storage


class FakeStash:
    """Stash at /graphql and a stash-box at /box, answering only what DirtyTasks asks."""

    def __init__(self):
        self.scenes, self.tags, self.performers = {}, {}, {}
        self.remote_scenes, self.remote_prints, self.remote_performers = {}, {}, {}
        self.failing = set()
        self.patterns = []
        self.careers = True
        self.writes, self.unknown, self.box_requests = [], [], 0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                answer = (fake.box if self.path == "/box" else fake.graphql)(body["query"], body.get("variables") or {})
                encoded = json.dumps(answer).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.port = self.server.server_address[1]
        self.endpoint = f"http://127.0.0.1:{self.port}/box"

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    @staticmethod
    def page(rows, variables):
        page = variables["filter"]["page"]
        size = variables["filter"]["per_page"]
        ordered = sorted(rows, key=lambda row: int(row["id"]))
        return ordered[(page - 1) * size:page * size]

    def graphql(self, query, variables):
        if "configuration" in query:
            return {"data": {"configuration": {
                "general": {"stashBoxes": [{"endpoint": self.endpoint, "api_key": "secret", "max_requests_per_minute": 6000}]},
                "scraping": {"excludeTagPatterns": self.patterns}}}}
        if "findScenes(" in query:
            rows = list(self.scenes.values())
            if "ids" in variables:
                rows = [row for row in rows if row["id"] in variables["ids"]]
            return {"data": {"findScenes": {"count": len(rows), "scenes": copy.deepcopy(self.page(rows, variables))}}}
        if "findTags(" in query:
            rows = list(self.tags.values())
            return {"data": {"findTags": {"count": len(rows), "tags": copy.deepcopy(self.page(rows, variables))}}}
        if "tagCreate" in query:
            tag_id = str(100 + len(self.tags))
            self.tags[tag_id] = {"id": tag_id, "aliases": [], **variables["input"]}
            self.writes.append(("tagCreate", variables["input"]))
            return {"data": {"tagCreate": {"id": tag_id}}}
        if "bulkSceneUpdate" in query:
            change = variables["input"]["tag_ids"]
            self.writes.append(("bulkSceneUpdate", variables["input"]))
            for scene_id in variables["input"]["ids"]:
                current = [tag["id"] for tag in self.scenes[scene_id]["tags"]]
                ids = change["ids"] if change["mode"] == "SET" else current + [i for i in change["ids"] if i not in current]
                self.scenes[scene_id]["tags"] = [{"id": i} for i in ids]
            return {"data": {"bulkSceneUpdate": [{"id": i} for i in variables["input"]["ids"]]}}
        if "__type" in query:
            names = ["id", "name", "gender"] + (["career_start", "career_end"] if self.careers else ["career_length"])
            return {"data": {"__type": {"fields": [{"name": name} for name in names]}}}
        if "findPerformers(" in query:
            rows = list(self.performers.values())
            return {"data": {"findPerformers": {"count": len(rows), "performers": copy.deepcopy(self.page(rows, variables))}}}
        if "performerUpdate" in query:
            update = variables["input"]
            self.writes.append(("performerUpdate", update))
            self.performers[update["id"]].update({k: v for k, v in update.items() if k != "id"})
            return {"data": {"performerUpdate": {"id": update["id"]}}}
        if "jobQueue" in query:
            return {"data": {"jobQueue": []}}
        self.unknown.append(query)
        return {"data": {}}

    def box(self, query, variables):
        self.box_requests += 1
        if "findScenesBySceneFingerprints" in query:
            return {"data": {"matches": [copy.deepcopy(next((self.remote_prints[value["hash"]] for value in values
                                                              if value["hash"] in self.remote_prints), []))
                                         for values in variables["fingerprints"]]}}
        remote, prefix = (self.remote_performers, "p") if "findPerformer(" in query else (self.remote_scenes, "scene")
        data, errors = {}, []
        for name, remote_id in variables.items():
            alias = prefix + name[2:]
            data[alias] = copy.deepcopy(remote.get(remote_id))
            if remote_id in self.failing:
                errors.append({"path": [alias], "message": "source failure"})
        return {"data": data, "errors": errors}


class Backend:
    """One backend in its own plugins folder with its own database."""

    def __init__(self, base, stash, native=None):
        self.native = native
        plugins = base / "plugins"
        if native:
            hub = plugins / "dirtyPlugins"
            binary = hub / ("hub.exe" if os.name == "nt" else "bin/hub")
            binary.parent.mkdir(parents=True)
            shutil.copy(native, binary)
            self.folder = plugins / "dirtyTasks"
            self.folder.mkdir(parents=True)
            self.command = [str(binary)]
        else:
            for directory in ("DirtyPlugins", "DirtyTasks"):
                shutil.copytree(runtime_path(directory), plugins / directory,
                                ignore=shutil.ignore_patterns("__pycache__", "*.sqlite3*"))
            self.folder = plugins / "DirtyTasks"
            self.command = [sys.executable, "-B", str(self.folder / "dirty_tasks.py")]
        self.database = base / "shared.sqlite3"
        self.stash = stash

    def settings(self, **organization):
        execution = {"move": "manual", "rename": "manual", "tags": "manual", "performers": "manual", "backup": "manual",
                     "encoding": {}, "schedules": {}}
        storage.set_plugin_settings("dirtyTasks", {"organization": organization, "execution": execution}, self.database)
        storage.set_metadata("dirtyTasks.settings", "actionTriggers", "1", self.database)

    def run(self, mode, **args):
        payload = {"server_connection": {"Scheme": "http", "Host": "127.0.0.1", "Port": self.stash.port,
                                         "PluginDir": str(self.folder)},
                   "args": {"task": "organization", "mode": mode, **args}}
        result = subprocess.run(self.command, input=json.dumps(payload).encode(), capture_output=True, timeout=60,
                                env={**os.environ, "DIRTY_PLUGINS_DATABASE_PATH": str(self.database)})
        envelope = json.loads(result.stdout)
        self.code = result.returncode
        if "error" in envelope:
            raise AssertionError(envelope["error"] + "\n" + result.stderr.decode(errors="replace"))
        output = envelope["output"]
        return (json.loads(output) if isinstance(output, str) else output), result.stderr.decode(errors="replace")

    def checks(self, table):
        with closing(sqlite3.connect(self.database)) as connection:
            return sorted(connection.execute(f"SELECT endpoint, scene_id, identity FROM {table}").fetchall())


def tag_library(stash):
    stash.tags = {
        "1": {"id": "1", "name": "Existing", "aliases": [], "stash_ids": []},
        "2": {"id": "2", "name": "Second", "aliases": ["Alias Name"], "stash_ids": []},
        "9": {"id": "9", "name": "Local only", "aliases": [], "stash_ids": []},
    }

    def scene(scene_id, link=None, tags=(), prints=()):
        return {"id": scene_id, "tags": [{"id": t} for t in tags],
                "stash_ids": [{"endpoint": stash.endpoint, "stash_id": link}] if link else [],
                "files": [{"fingerprints": [{"type": kind, "value": value} for kind, value in prints]}]}

    stash.scenes = {
        "1": scene("1", "r1", ["1", "9"]),
        "2": scene("2", prints=[("oshash", "abc"), ("md5", "ffff"), ("duration", "12")]),
        "3": scene("3", "r3"),
        "4": scene("4", "r4"),
        "5": scene("5", "r5", ["1"]),
        "6": scene("6"),
        "7": scene("7", prints=[("phash", "many")]),
    }
    stash.remote_scenes = {
        "r1": {"id": "r1", "tags": [{"id": "rt-new", "name": " New tag "}, {"id": "rt-1", "name": "existing"}]},
        "r3": None,
        "r4": {"id": "r4", "tags": []},
        "r5": {"id": "r5", "tags": [{"id": "rt-x", "name": "Excluded thing"}]},
    }
    stash.remote_prints = {
        "abc": [{"id": "r2", "tags": [{"id": "rt-2", "name": "alias name"}]}],
        "many": [{"id": "a", "tags": []}, {"id": "b", "tags": []}],
    }
    stash.failing = {"r4"}
    stash.patterns = ["^excluded", "(unclosed"]


def performer_library(stash):
    def performer(performer_id, links, **values):
        return {"id": performer_id, "name": values.pop("name", "Performer " + performer_id),
                "stash_ids": [{"endpoint": stash.endpoint, "stash_id": link} for link in links],
                "gender": None, "alias_list": [], "urls": [], "height_cm": None, "career_start": None, **values}

    stash.performers = {
        "1": performer("1", ["rp1"], name="Ann", alias_list=["A"], country="DE"),
        "2": performer("2", ["rp2", "rp2b"]),
        "3": performer("3", ["rp3"]),
        "4": performer("4", ["rp4"]),
        "5": performer("5", ["rp5"], gender="MALE"),
    }
    stash.remote_performers = {
        "rp1": {"id": "rp1", "name": "Ann", "gender": "FEMALE", "aliases": ["a", "B", "ann"],
                "urls": [{"url": "https://example.test/ann"}, {"url": ""}], "height": 170, "band_size": 34,
                "cup_size": "C", "waist_size": 24, "hip_size": 34, "ethnicity": "CAUCASIAN", "eye_color": "BLUE_GREEN",
                "country": "FR", "career_start_year": 2010, "career_end_year": None,
                "tattoos": [{"location": "arm", "description": "rose"}, {"location": "back"}], "piercings": [],
                "breast_type": "NATURAL", "deleted": False, "merged_into_id": None},
        "rp3": {"id": "rp3", "deleted": True},
        "rp4": None,
        "rp5": {"id": "rp5", "gender": "MALE", "aliases": [], "urls": []},
    }


def portable(stash, writes):
    """Writes with each fake's own port replaced, so backends compare."""
    return json.loads(json.dumps(writes).replace(stash.endpoint, "BOX"))


class SourceUpdates(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)

    def backends(self, label=""):
        kinds = [("python", None)] + ([("go", os.environ["DIRTY_GO_HUB"])] if os.environ.get("DIRTY_GO_HUB") else [])
        for name, native in kinds:
            stash = FakeStash()
            self.addCleanup(stash.close)
            yield name, Backend(self.base / (label + name), stash, native), stash

    def same(self, outcomes):
        first = outcomes[0]
        for other in outcomes[1:]:
            self.assertEqual(other, first)

    def test_scene_tags_merge_and_cached_checks(self):
        outcomes = []
        for name, backend, stash in self.backends():
            tag_library(stash)
            backend.settings(tagUpdateEnabled=True, taggerEndpoint=" " + stash.endpoint + " ", tagUpdateMode="merge")
            result, log = backend.run("updateTags")
            self.assertEqual(backend.code, 0, "some scenes were updated")
            self.assertEqual(result, {"completed": 2, "failed": 1, "skipped": 3, "unchanged": 1, "cached": 0,
                                      "tags_added": 2, "tags_removed": 0, "requests": 2}, name)
            self.assertIn("could not update tags for scene 4", log)
            self.assertIn("ignored an invalid tag-exclusion pattern", log)
            self.assertNotIn("secret", log)
            again, _ = backend.run("updateTags")
            # Failed scenes are not cached, so scene 4 asks again.
            self.assertEqual((again["cached"], again["failed"], again["requests"]), (6, 1, 1), name)
            forced, _ = backend.run("updateTags", force=True)
            self.assertEqual(forced["cached"], 0)
            outcomes.append((portable(stash, stash.writes), {key: value["tags"] for key, value in stash.scenes.items()},
                             backend.checks("dirty_tidy_tag_checks"), stash.unknown))
        self.same([(writes, scenes, [row[1:] for row in checks]) for writes, scenes, checks, _ in outcomes])
        writes, scenes, checks, unknown = outcomes[0]
        self.assertEqual(scenes["1"], [{"id": "1"}, {"id": "9"}, {"id": "103"}])
        self.assertEqual(scenes["2"], [{"id": "2"}])
        self.assertEqual(writes[0], ["tagCreate", {"name": "New tag", "stash_ids": [{"endpoint": "BOX", "stash_id": "rt-new"}]}])
        self.assertEqual(unknown, [], "only the queries the fake answers")

    def test_scene_tags_replace_keeps_scenes_without_source_tags(self):
        outcomes = []
        for name, backend, stash in self.backends():
            tag_library(stash)
            backend.settings(tagUpdateEnabled=True, taggerEndpoint=stash.endpoint, tagUpdateMode="replace")
            result, _ = backend.run("updateTags")
            self.assertEqual((result["completed"], result["tags_removed"]), (2, 1), name)
            outcomes.append((portable(stash, stash.writes), {key: value["tags"] for key, value in stash.scenes.items()}))
        self.same(outcomes)
        self.assertEqual(outcomes[0][1]["1"], [{"id": "1"}, {"id": "103"}], "SET drops the tag the source lacks")
        self.assertEqual(outcomes[0][1]["5"], [{"id": "1"}], "a source with no tags left clears nothing")

    def test_disabled_and_changed_strategy_skip(self):
        for name, backend, stash in self.backends():
            backend.settings(tagUpdateEnabled=False, taggerEndpoint=stash.endpoint)
            self.assertEqual(backend.run("updateTags")[0],
                             {"skipped": True, "reason": "Tag updates are disabled or no source is selected."}, name)
            self.assertEqual(backend.run("updatePerformers", automationTrigger="scan")[0],
                             {"skipped": True, "reason": "Running strategy changed before the task started."}, name)
            self.assertEqual(stash.box_requests, 0)

    def test_performer_details(self):
        outcomes = []
        for careers in (True, False):
            for name, backend, stash in self.backends(str(careers)):
                stash.careers = careers
                performer_library(stash)
                backend.settings(performerUpdateEnabled="yes", performerEndpoint=stash.endpoint, performerUpdateMode="merge")
                result, _ = backend.run("updatePerformers")
                self.assertEqual({key: result[key] for key in ("completed", "skipped", "unchanged", "failed")},
                                 {"completed": 1, "skipped": 3, "unchanged": 1, "failed": 0}, name)
                again, _ = backend.run("updatePerformers")
                self.assertEqual(again["cached"], 4, "a performer with two links stays unchecked")
                outcomes.append((careers, portable(stash, stash.writes), backend.checks("dirty_tidy_performer_checks")))
        by_careers = {}
        for careers, writes, checks in outcomes:
            by_careers.setdefault(careers, []).append((writes, [row[1:] for row in checks]))
        for value in by_careers.values():
            self.same(value)
        update = by_careers[True][0][0][0][1]
        self.assertEqual(update, {
            "id": "1", "gender": "FEMALE", "ethnicity": "Caucasian", "eye_color": "Blue Green", "height_cm": 170,
            "measurements": "34C-24-34", "fake_tits": "Natural", "tattoos": "arm, rose; back",
            "alias_list": ["A", "B"], "urls": ["https://example.test/ann"], "career_start": "2010"})
        self.assertEqual(by_careers[False][0][0][0][1]["career_length"], "2010 -")

    def test_names_match_with_full_case_folding(self):
        outcomes = []
        for name, backend, stash in self.backends():
            stash.tags = {"10": {"id": "10", "name": "Straße", "aliases": [], "stash_ids": []}}
            stash.scenes = {"8": {"id": "8", "tags": [], "files": [],
                                  "stash_ids": [{"endpoint": stash.endpoint, "stash_id": "r8"}]}}
            stash.remote_scenes = {"r8": {"id": "r8", "tags": [{"id": "rt-s", "name": "STRASSE"}]}}
            backend.settings(tagUpdateEnabled=True, taggerEndpoint=stash.endpoint, tagUpdateMode="replace")
            backend.run("updateTags")
            outcomes.append(portable(stash, stash.writes))
        self.same(outcomes)
        self.assertEqual(outcomes[0], [["bulkSceneUpdate", {"ids": ["8"], "tag_ids": {"ids": ["10"], "mode": "ADD"}}]])

    def test_a_run_where_everything_fails_fails_the_job(self):
        outcomes = []
        for name, backend, stash in self.backends():
            performer_library(stash)
            stash.performers = {"6": stash.performers["1"] | {"id": "6", "stash_ids": [{"endpoint": stash.endpoint, "stash_id": "rp6"}]}}
            stash.remote_performers = {"rp6": {"id": "rp6", "aliases": [None, "Fine"]}}
            backend.settings(performerUpdateEnabled=True, performerEndpoint=stash.endpoint)
            result, log = backend.run("updatePerformers")
            outcomes.append((backend.code, result["failed"], result["completed"], stash.writes))
            self.assertIn("could not update performer 6", log)
        self.same(outcomes)
        self.assertEqual(outcomes[0], (1, 1, 0, []))

    @unittest.skipUnless(os.environ.get("DIRTY_GO_HUB"), "requires a built Go executable")
    def test_go_reuses_checks_python_saved(self):
        stash = FakeStash()
        self.addCleanup(stash.close)
        tag_library(stash)
        python = Backend(self.base / "python", stash)
        native = Backend(self.base / "go", stash, os.environ["DIRTY_GO_HUB"])
        native.database = python.database
        python.settings(tagUpdateEnabled=True, taggerEndpoint=stash.endpoint, tagUpdateMode="merge")
        python.run("updateTags")
        result, _ = native.run("updateTags")
        self.assertEqual(result["cached"], 6, "every check Python saved is fresh for Go")


if __name__ == "__main__":
    unittest.main()
