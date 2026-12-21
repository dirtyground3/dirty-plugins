"""Exercise the staged Python entry point and optionally a native hub on isolated databases."""
from contextlib import closing, ExitStack
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest

from plugin_paths import runtime_path


DEFINITION = {"pluginId": "dirtyRank", "sections": [], "label": "Écran 🎬"}
SETTINGS = {"名前": "private-setting 🎬", "nested": [None, True, False, [], {}, 0.125, 2**64 + 1]}
READ = {"mode": "getSettings", "pluginId": "dirtyRank"}
WRITE = {"mode": "setSettings", "pluginId": "dirtyRank", "settings": SETTINGS}
BACKUP = {"mode": "backupDatabase"}


def canonical(value):
    # Python equality alone considers True, 1 and 1.0 equal.
    return json.dumps(value, sort_keys=True, allow_nan=False)


def snapshot(path):
    if not path.exists():
        return None
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        state = {"journal": db.execute("PRAGMA journal_mode").fetchone()[0]}
        for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
            table = '"' + name.replace('"', '""') + '"'
            columns = list(db.execute("PRAGMA table_info(" + table + ")"))
            rows = []
            for row in db.execute("SELECT * FROM " + table):
                values = dict(zip([column[1] for column in columns], row))
                if name in ("dirty_schema_versions", "dirty_plugin_settings"):
                    key = "applied_at" if name == "dirty_schema_versions" else "updated_at"
                    datetime.fromisoformat(values.pop(key).replace("Z", "+00:00"))
                if name == "dirty_plugin_settings":
                    values["value_json"] = json.loads(values["value_json"])
                rows.append(values)
            state[name] = (columns, sorted(rows, key=canonical))
        return state


class Backend:
    def __init__(self, base, native=None):
        self.base = base
        self.native = bool(native)
        self.hub = base / "plug ins ü" / "dirtyPlugins"
        self.hub.mkdir(parents=True)
        self.database = self.hub / "dirty_plugins.sqlite3"
        if native:
            binary = self.hub / ("hub.exe" if os.name == "nt" else "bin/hub")
            binary.parent.mkdir(exist_ok=True)
            shutil.copy(native, binary)
            self.command = [str(binary)]
        else:
            for file in runtime_path("DirtyPlugins").glob("*.py"):
                shutil.copy(file, self.hub)
            self.command = [sys.executable, "-B", str(self.hub / "dirty_plugins.py")]
        package = self.hub.parent / "nested" / "rank"
        package.mkdir(parents=True)
        (package / "dirtyRank.yml").touch()
        (package / "settings-definition.json").write_text(json.dumps(DEFINITION), encoding="utf-8")

    def request(self, args, connection=None):
        if isinstance(args, bytes):
            return self.invoke(args)
        payload = {} if args is ... else {"args": args}
        if connection or self.native:
            # Only native dispatch requires the caller folder. An otherwise empty
            # Python connection would contact the user's default Stash port.
            payload["server_connection"] = dict(connection or {}, PluginDir=str(self.hub))
        return self.invoke(json.dumps(payload, ensure_ascii=False).encode())

    def invoke(self, raw):
        env = os.environ.copy()
        env.pop("DIRTY_PLUGINS_DATABASE_PATH", None)
        if self.database.parent != self.hub:
            env["DIRTY_PLUGINS_DATABASE_PATH"] = str(self.database)
        return subprocess.run(self.command, cwd=self.base, env=env, input=raw,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)


class HubContract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.backends = [Backend(root / "python")]
        if os.environ.get("DIRTY_GO_HUB"):
            self.backends.append(Backend(root / "go", os.environ["DIRTY_GO_HUB"]))

    def test_capacity_from_hub_without_settings_database(self):
        for backend in self.backends:
            first = str(backend.base)
            alias = str(backend.hub)
            missing = str(backend.base / "not-present")
            result = backend.request({"mode": "capacity", "paths": [first, alias, missing, first], "backendVersion": 2})
            self.assertEqual(result.returncode, 0, result.stderr)
            output = json.loads(json.loads(result.stdout)["output"])
            self.assertEqual(len(output["volumes"]), 1)
            self.assertEqual(output["volumes"][0]["sources"], [first, alias])
            self.assertEqual(output["total"], output["volumes"][0]["total"])
            self.assertGreater(output["total"], 0)
            self.assertEqual([problem["path"] for problem in output["errors"]], [missing])
            self.assertFalse(backend.database.exists())

    def call(self, args, expected=None, *, error=None, connection=None):
        states = []
        for backend in self.backends:
            before = snapshot(backend.database)
            result = backend.request(args, connection)
            log = result.stderr.decode("utf-8")
            self.assertEqual(result.returncode, int(error is not None), log)
            self.assertNotIn("private-setting", log)
            self.assertNotIn("private-api-key", log)
            self.assertNotIn("private-cookie", log)
            self.assertIn("\x01e\x02" if error else "\x01i\x02", log)
            envelope = json.loads(result.stdout.decode("ascii"))
            self.assertEqual(list(envelope), ["error" if error else "output"])
            after = snapshot(backend.database)
            if error:
                # Go names an argument of the wrong type; Python converts it or reports its value.
                if isinstance(error, tuple):
                    self.assertEqual(envelope["error"], error[backend.native])
                elif error == "Invalid plugin input:":
                    # Each language's JSON parser supplies its own syntax diagnostic.
                    self.assertTrue(envelope["error"].startswith(error), envelope)
                else:
                    self.assertEqual(envelope["error"], error)
                self.assertEqual(before, after)
            else:
                self.assertIsInstance(envelope["output"], str)
                value = json.loads(envelope["output"])
                if "pluginRevisions" in value:
                    self.assertEqual(value.pop("backendVersions")["dirtyPlugins"], 2)
                if args == BACKUP:
                    self.assertEqual(list(value), ["path"])
                    path = Path(value["path"])
                    self.assertEqual(path.parent, backend.database.parent)
                    self.assertRegex(path.name, r"^dirty_plugins-backup-\d{8}T\d{6}Z-[a-f0-9]{32}\.sqlite3$")
                    self.assertEqual(snapshot(path), before)
                    with closing(sqlite3.connect(path)) as copy:
                        self.assertEqual(copy.execute("PRAGMA integrity_check").fetchall(), [("ok",)])
                else:
                    self.assertEqual(canonical(value), canonical(expected))
                self.assertEqual(after["journal"], "wal")
                if before and (not isinstance(args, dict) or args.get("mode") != "setSettings"):
                    self.assertEqual(before, after)
            states.append(canonical(after))
        self.assertEqual(states[0], states[-1])

    @unittest.skipUnless(os.environ.get("DIRTY_GO_HUB"), "requires a built Go executable")
    def test_concurrent_native_calls(self):
        backend = self.backends[-1]

        def request(args):
            result = backend.request(args)
            envelope = json.loads(result.stdout)
            if result.returncode:
                self.assertIn("changed in another session", envelope["error"])
                return None
            return json.loads(envelope["output"])

        self.assertEqual(request(READ)["revision"], 0)
        with ThreadPoolExecutor(max_workers=5) as pool:
            for revision in range(1, 5):
                start = threading.Barrier(5, timeout=10)

                def race(args):
                    start.wait()
                    return request(args)

                writes = [dict(WRITE, expectedRevision=revision - 1, settings={"round": revision, "writer": i})
                          for i in range(2)]
                first, second, *reads = pool.map(race, [*writes, READ, READ, READ])
                self.assertNotEqual(first is None, second is None)
                self.assertEqual(request(READ), first or second)
                for snapshot in reads:
                    self.assertIn(snapshot["revision"], (revision - 1, revision))
                    self.assertEqual(snapshot["settings"].get("round", 0), snapshot["revision"])

    @unittest.skipUnless(os.environ.get("DIRTY_GO_HUB"), "requires a built Go executable")
    def test_native_rejects_bad_locations_before_opening_storage(self):
        backend = self.backends[-1]
        stray = backend.base / "private" / "dirtyPlugins"
        stray.mkdir(parents=True)
        for folder in (None, str(stray.parent), str(stray)):
            payload = {} if folder is None else {"server_connection": {"PluginDir": folder}}
            result = backend.invoke(json.dumps(payload).encode())
            self.assertEqual(result.returncode, 1)
            self.assertIn("error", json.loads(result.stdout))
            self.assertNotIn(b"private", result.stderr + result.stdout)
            self.assertFalse(backend.database.exists())
            self.assertFalse((stray / backend.database.name).exists())

    def test_validation_precedes_database_access(self):
        for args, error in [
            (b" ", "Stash did not provide plugin input"),
            (b"{", "Invalid plugin input:"),
            (b"{} {}", "Invalid plugin input:"),
            (b"[]", "Plugin input must be a JSON object"),
            (["nonempty"], "Plugin arguments must be an object"),
            ("bad", "Plugin arguments must be an object"),
            ({"mode": 7}, ("Unsupported DirtyPlugins operation mode: 7",
                           "Invalid plugin arguments: mode has the wrong type")),
            ({"mode": "unknown"}, "Unsupported DirtyPlugins operation mode: unknown"),
            ({"mode": "getSettings"}, "Unsupported Dirty plugin: "),
            (dict(WRITE, pluginId="other"), "Unsupported Dirty plugin: other"),
            (dict(WRITE, settings=None), "Settings must be an object"),
            (dict(WRITE, settings=[]), ("Settings must be an object",
                                        "Invalid plugin arguments: settings has the wrong type")),
            (dict(WRITE, expectedRevision="1.5"), ("expectedRevision must be an integer",
                                                   "Invalid plugin arguments: expectedRevision has the wrong type")),
        ]:
            with self.subTest(args=args):
                self.call(args, error=error)

    def test_defaults_and_definition_opt_out(self):
        empty = {"revision": 0, "pluginRevisions": {}, "settings": {}}
        full = dict(empty, settingsDefinitions={"dirtyRank": DEFINITION})
        for args in (..., None, {}, {"mode": None}, {"definitions": None}, {"definitions": True}):
            with self.subTest(args=args):
                self.call(args, full)
        self.call({"definitions": False}, empty)

    def test_authenticated_discovery_and_explicit_opt_out(self):
        requests = []
        with tempfile.TemporaryDirectory() as root:
            package = Path(root) / "manual" / "stats"
            package.mkdir(parents=True)
            (package / "dirtyStats.yml").touch()
            definition = {"pluginId": "dirtyStats"}
            (package / "settings-definition.json").write_text(json.dumps(definition), encoding="utf-8")

            class Stash(BaseHTTPRequestHandler):
                def do_POST(self):
                    query = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["query"]
                    requests.append((self.path, self.headers.get("ApiKey"), self.headers.get("Cookie"), query))
                    self.send_response_only(200)
                    self.end_headers()
                    data = {"configuration": {"general": {"pluginsPath": root}}}
                    self.wfile.write(json.dumps({"data": data}).encode())

            with HTTPServer(("127.0.0.1", 0), Stash) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    connection = {"Host": "0.0.0.0", "Port": server.server_port, "ApiKey": "private-api-key",
                                  "SessionCookie": {"Name": "session", "Value": "private-cookie"}}
                    empty = {"revision": 0, "pluginRevisions": {}, "settings": {}}
                    for enabled in (False, True):
                        self.call({"definitions": enabled},
                                  dict(empty, settingsDefinitions={"dirtyStats": definition}) if enabled else empty,
                                  connection=connection)
                        self.assertEqual(len(requests), len(self.backends) if enabled else 0)
                    for path, key, cookie, query in requests:
                        self.assertEqual((path, key, cookie), ("/graphql", "private-api-key", "session=private-cookie"))
                        self.assertIn("pluginsPath", query)
                finally:
                    server.shutdown()
                    thread.join()

    def test_replacement_conflicts(self):
        for backend in self.backends:
            backend.database = backend.base / "other folder" / "data #1.sqlite3"
        self.call(READ, dict(pluginId="dirtyRank", revision=0, settings={}))
        self.call(dict(WRITE, expectedRevision=0), dict(pluginId="dirtyRank", revision=1, settings=SETTINGS))
        self.call(dict(WRITE, settings={}, expectedRevision=0),
                  error="Settings for dirtyRank changed in another session (expected revision 0, found 1). Reload and retry.")
        self.call(READ, dict(pluginId="dirtyRank", revision=1, settings=SETTINGS))
        self.call(dict(WRITE, settings={"a": 1}, expectedRevision=1),
                  dict(pluginId="dirtyRank", revision=2, settings={"a": 1}))
        self.call(dict(WRITE, settings={}, expectedRevision=2), dict(pluginId="dirtyRank", revision=3, settings={}))
        self.call(dict(WRITE, pluginId="multiscreen", expectedRevision=None),
                  dict(pluginId="multiscreen", revision=1, settings=SETTINGS))
        self.call({"mode": "getAllSettings", "definitions": False},
                  {"revision": 3, "pluginRevisions": {"dirtyRank": 3, "multiscreen": 1},
                   "settings": {"multiscreen": SETTINGS}})
        for backend in self.backends:
            self.assertFalse((backend.hub / "dirty_plugins.sqlite3").exists())

    def seed(self):
        self.call(WRITE, dict(pluginId="dirtyRank", revision=1, settings=SETTINGS))
        for backend in self.backends:
            with closing(sqlite3.connect(backend.database)) as db:
                db.executescript("""
                    CREATE TABLE owned_by_another_plugin (value TEXT);
                    INSERT INTO owned_by_another_plugin VALUES ('preserve me');
                    INSERT INTO dirty_metadata VALUES ('other', 'plugin-revision:dirtyRank', '99');
                """)

    def test_live_backup_and_locked_writer(self):
        self.seed()
        with ExitStack() as stack:
            for backend in self.backends:
                db = stack.enter_context(closing(sqlite3.connect(backend.database)))
                db.execute("INSERT INTO owned_by_another_plugin VALUES ('in WAL')")
                db.commit()
                db.execute("BEGIN IMMEDIATE")
                db.execute("DELETE FROM owned_by_another_plugin")
            self.call(READ, dict(pluginId="dirtyRank", revision=1, settings=SETTINGS))
            self.call(BACKUP)
            self.call(dict(WRITE, settings={}), error="database is locked")
        self.call(BACKUP)
        for backend in self.backends:
            self.assertEqual(len(list(backend.hub.glob("dirty_plugins-backup-*.sqlite3"))), 2)

    def test_newer_schema_rejects_all_operations_without_partial_backups(self):
        self.seed()
        for backend in self.backends:
            with closing(sqlite3.connect(backend.database)) as db:
                db.execute("UPDATE dirty_schema_versions SET version=2 WHERE plugin_id='dirtyPlugins'")
                db.commit()
        for args in ({}, READ, WRITE, BACKUP):
            self.call(args, error="DirtyPlugins database schema 2 is newer than this runtime supports")
        for backend in self.backends:
            self.assertFalse(list(backend.hub.glob("dirty_plugins-backup-*")))


if __name__ == "__main__":
    unittest.main()
