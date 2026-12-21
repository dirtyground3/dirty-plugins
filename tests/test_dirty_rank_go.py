"""Compare the staged Python and native DirtyRank commands on disposable databases.

Set DIRTY_GO_HUB to the production command built for this platform.
"""
from contextlib import closing
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from plugin_paths import runtime_path


class RankBackend:
    def __init__(self, base, native=None):
        self.home = base / "plugins ü"
        rank = self.home / "dirtyRank"
        rank.mkdir(parents=True)
        hub = self.home / "dirtyPlugins"
        hub.mkdir()
        self.rank = rank
        self.database = hub / "dirty_plugins.sqlite3"
        if native:
            binary = hub / ("hub.exe" if os.name == "nt" else "bin/hub")
            binary.parent.mkdir(exist_ok=True)
            shutil.copy2(native, binary)
            self.command = [str(binary)]
        else:
            for name, folder in (("DirtyPlugins", hub), ("DirtyRank", rank)):
                for file in runtime_path(name).glob("*.py"):
                    shutil.copy2(file, folder)
            self.command = [sys.executable, "-B", str(rank / "dirty_rank.py")]

    def run(self, **args):
        env = os.environ.copy()
        env["DIRTY_PLUGINS_DATABASE_PATH"] = str(self.database)
        process = subprocess.run(self.command, cwd=self.home, env=env, capture_output=True, timeout=30,
                                 input=json.dumps({"args": args, "server_connection": {"PluginDir": str(self.rank)}}).encode())
        answer = json.loads(process.stdout)
        if "output" in answer and process.returncode == 0:
            return json.loads(answer["output"])
        if "error" in answer and process.returncode == 1:
            return answer
        raise AssertionError((process.returncode, process.stdout, process.stderr))

    def copy_to(self, other):
        with closing(sqlite3.connect(self.database)) as source, closing(sqlite3.connect(other.database)) as target:
            source.backup(target)


@unittest.skipUnless(os.environ.get("DIRTY_GO_HUB"), "build the native hub and set DIRTY_GO_HUB")
class DirtyRankGoTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.python = RankBackend(self.root / "python")
        self.go = RankBackend(self.root / "go", Path(os.environ["DIRTY_GO_HUB"]).resolve())

    def assert_parity(self, expected, actual):
        if isinstance(expected, dict):
            self.assertEqual(expected.keys(), actual.keys())
            for key, value in expected.items():
                with self.subTest(key=key):
                    if key == "lastRatedAt" and value is not None:
                        self.assertRegex(actual[key], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{6})?Z$")
                    elif key == "categories":
                        self.assertEqual(json.loads(value), json.loads(actual[key]))
                    else:
                        self.assert_parity(value, actual[key])
        elif isinstance(expected, list):
            self.assertEqual(len(expected), len(actual))
            for left, right in zip(expected, actual):
                self.assert_parity(left, right)
        elif isinstance(expected, float):
            self.assertTrue(math.isclose(expected, actual, rel_tol=0, abs_tol=1e-8), (expected, actual))
        else:
            self.assertEqual(expected, actual)

    def paired(self, mode, **args):
        expected = self.python.run(mode=mode, **args)
        actual = self.go.run(mode=mode, **args)
        self.assert_parity(expected, actual)
        return actual

    def test_verdicts_settings_and_category_renames(self):
        pool = dict(categoryId="first", cohort="BOX-TEST")
        categories = [{"id": "first", "name": "E\u0301lan ⓐ"}, {"id": "other", "name": "Other"}]
        settings = {"genderBoxes": '[{"id":"BOX-TEST","enabled":true}]',
                    "categories": json.dumps({"BOX-TEST": categories}), "initialDeviation": "320"}
        self.assertEqual(self.paired("getSettings"), {"revision": 0, "settings": {}})
        self.paired("saveSettings", settings=settings, expectedRevision=0)
        base = dict(pool, leftId="2", rightId="10")
        first = self.paired("record", **base, score=2, leftLevel=4, rightLevel=2, verdictId="first")
        self.assertEqual(first["verdict"], ["10", "2", -2, 0])
        confirmed = self.paired("record", **base, score=2, verdictId="confirm")
        self.assertEqual(confirmed["left"]["state"]["revision"], first["left"]["state"]["revision"])
        self.assertEqual(confirmed["changed"], [])
        self.assertTrue(self.paired("record", **base, score=-1, verdictId="first")["duplicate"])
        self.paired("record", **dict(base, rightId="30"), score=-3, rightLevel=5, verdictId="third")
        self.paired("record", **dict(base, leftId="10", rightId="30"), score=0, verdictId="draw")
        self.paired("record", **dict(base, categoryId="other"), score=1, verdictId="other-pool")
        self.assertIn("whole number", self.paired("record", **base, score=4, verdictId="invalid")["error"])
        for score in (True, 1.5, "2"):
            invalid = dict(base, score=score, verdictId="invalid")
            self.assertIn("whole number", self.python.run(mode="record", **invalid)["error"])
            self.assertIn("score has the wrong type", self.go.run(mode="record", **invalid)["error"])
        self.assertIn("later verdict", self.paired("undo", **base, verdictId="first")["error"])
        self.paired("loadVerdicts", **pool)
        categories[0]["name"], categories[1]["name"] = categories[1]["name"], categories[0]["name"]
        settings["categories"] = json.dumps({"BOX-TEST": categories})
        settings["evidenceWeight"] = 2.75
        self.paired("saveSettings", settings=settings, expectedRevision=1)
        self.assertIn("changed in another session", self.paired("saveSettings", settings=settings, expectedRevision=1)["error"])
        self.paired("loadAll")
        self.paired("undo", **base, verdictId="confirm")
        self.paired("undo", **base, verdictId="first")
        self.assertEqual(self.paired("resetPool", **pool, confirm="RESET"), {"reset": 3})
        self.assertEqual(self.paired("loadVerdicts", **pool)["placed"], [])
        self.paired("loadAll")

    def test_an_older_database_schema_is_refused_unchanged(self):
        self.go.run(mode="loadAll")
        with closing(sqlite3.connect(self.go.database)) as db, db:
            db.execute("UPDATE dirty_schema_versions SET version=3 WHERE plugin_id='dirtyRank'")
            before = list(db.iterdump())
        self.assertIn("schema 3", self.go.run(mode="loadAll")["error"])
        with closing(sqlite3.connect(self.go.database)) as db:
            self.assertEqual(list(db.iterdump()), before)

    def test_large_pool_fits_the_same_and_refit_resumes_after_partial_failure(self):
        self.python.run(mode="getSettings")
        # A chain connects 1,200 performers. The smaller second pool is an
        # independent transaction so a fault there leaves the first fit committed.
        date = "2026-01-01T00:00:00.000000Z"
        rows = [("appearance", "FEMALE", f"{i:04d}", f"{i+1:04d}", i % 7 - 3, 0, date, date)
                for i in range(1200)]
        rows.append(("performance", "FEMALE", "0000", "0001", 2, 0, date, date))
        with closing(sqlite3.connect(self.python.database)) as db, db:
            db.executemany("INSERT INTO dirty_rank_verdicts VALUES (?,?,?,?,?,?,?,?)", rows)
        self.python.copy_to(self.go)
        args = dict(mode="saveSettings", settings={"initialRating": 1150, "evidenceWeight": 2}, expectedRevision=0)
        self.python.run(**args)
        with closing(sqlite3.connect(self.go.database)) as db, db:
            db.execute("""
                CREATE TRIGGER interrupt_second_pool BEFORE INSERT ON dirty_rank_pools
                WHEN NEW.category_id='performance'
                BEGIN SELECT RAISE(ABORT, 'fixture interrupted refit'); END
            """)
        self.assertEqual(self.go.run(**args), {"pluginId": "dirtyRank", "revision": 1, "settings": args["settings"]})
        self.assertEqual(self.paired("getSettings")["revision"], 1)
        self.assertIn("fixture interrupted refit", self.go.run(mode="loadAll")["error"])
        with closing(sqlite3.connect(self.go.database)) as db, db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM dirty_rank_pools").fetchone()[0], 1201)
            self.assertEqual(db.execute("SELECT value FROM dirty_metadata WHERE namespace='dirtyRank' AND key='revision'").fetchone()[0], "1")
            db.execute("DROP TRIGGER interrupt_second_pool")
        loaded = self.go.run(mode="loadAll")
        self.assertEqual(len(loaded["states"]), 1201)
        self.assertEqual(loaded["revision"], 2)
        self.assert_parity(self.python.run(mode="loadAll"), loaded)

    def test_reset_can_recover_a_pool_that_keeps_failing_to_refit(self):
        pair = dict(cohort="FEMALE", leftId="1", rightId="2", score=0)
        for category in ("appearance", "performance"):
            self.go.run(mode="record", **pair, categoryId=category, verdictId=category)
        with closing(sqlite3.connect(self.go.database)) as db, db:
            db.execute("""
                CREATE TRIGGER reject_appearance_refits BEFORE INSERT ON dirty_rank_pools
                WHEN NEW.category_id='appearance'
                BEGIN SELECT RAISE(ABORT, 'fixture persistent refit failure'); END
            """)
        for revision, start in enumerate((1200, 1300)):
            settings = {"initialRating": start}
            result = self.go.run(mode="saveSettings", settings=settings, expectedRevision=revision)
            self.assertEqual(result["revision"], revision + 1)
            self.assertEqual(self.go.run(mode="getSettings"), {"revision": revision + 1, "settings": settings})
        self.assertIn("fixture persistent refit failure", self.go.run(mode="loadAll")["error"])
        self.assertEqual(self.go.run(mode="resetPool", categoryId="appearance", cohort="FEMALE", confirm="RESET"),
                         {"reset": 2})
        pools = self.go.run(mode="loadAll")["states"]["1"]["pools"]
        self.assertEqual(set(pools), {"performance|FEMALE"})
        self.assertAlmostEqual(pools["performance|FEMALE"]["rating"], 1300)
