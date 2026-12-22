"""DirtyRank commands of the staged hub program on disposable databases."""
from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import unittest

from plugin_paths import hub_program


class RankBackend:
    def __init__(self, base):
        self.home = base / "plugins ü"
        rank = self.home / "dirtyRank"
        rank.mkdir(parents=True)
        hub = self.home / "dirtyPlugins"
        hub.mkdir()
        self.rank = rank
        self.database = hub / "dirty_plugins.sqlite3"
        binary = hub / ("hub.exe" if os.name == "nt" else "bin/hub")
        binary.parent.mkdir(exist_ok=True)
        shutil.copy2(hub_program(), binary)
        self.command = [str(binary)]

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

class DirtyRankTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.hub = RankBackend(Path(temp.name))

    def run_mode(self, mode, **args):
        return self.hub.run(mode=mode, **args)

    def test_verdicts_settings_and_category_renames(self):
        pool = dict(categoryId="first", cohort="BOX-TEST")
        categories = [{"id": "first", "name": "E\u0301lan ⓐ"}, {"id": "other", "name": "Other"}]
        settings = {"genderBoxes": '[{"id":"BOX-TEST","enabled":true}]',
                    "categories": json.dumps({"BOX-TEST": categories}), "initialDeviation": "320"}
        self.assertEqual(self.run_mode("getSettings"), {"revision": 0, "settings": {}})
        self.run_mode("saveSettings", settings=settings, expectedRevision=0)
        base = dict(pool, leftId="2", rightId="10")
        first = self.run_mode("record", **base, score=2, leftLevel=4, rightLevel=2, verdictId="first")
        self.assertEqual(first["verdict"], ["10", "2", -2, 0])
        confirmed = self.run_mode("record", **base, score=2, verdictId="confirm")
        self.assertEqual(confirmed["left"]["state"]["revision"], first["left"]["state"]["revision"])
        self.assertEqual(confirmed["changed"], [])
        self.assertTrue(self.run_mode("record", **base, score=-1, verdictId="first")["duplicate"])
        self.run_mode("record", **dict(base, rightId="30"), score=-3, rightLevel=5, verdictId="third")
        self.run_mode("record", **dict(base, leftId="10", rightId="30"), score=0, verdictId="draw")
        self.run_mode("record", **dict(base, categoryId="other"), score=1, verdictId="other-pool")
        self.assertIn("whole number", self.run_mode("record", **base, score=4, verdictId="invalid")["error"])
        for score in (True, 1.5, "2"):
            invalid = dict(base, score=score, verdictId="invalid")
            self.assertIn("score has the wrong type", self.hub.run(mode="record", **invalid)["error"])
        self.assertIn("later verdict", self.run_mode("undo", **base, verdictId="first")["error"])
        self.run_mode("loadVerdicts", **pool)
        categories[0]["name"], categories[1]["name"] = categories[1]["name"], categories[0]["name"]
        settings["categories"] = json.dumps({"BOX-TEST": categories})
        settings["evidenceWeight"] = 2.75
        self.run_mode("saveSettings", settings=settings, expectedRevision=1)
        self.assertIn("changed in another session", self.run_mode("saveSettings", settings=settings, expectedRevision=1)["error"])
        self.run_mode("loadAll")
        self.run_mode("undo", **base, verdictId="confirm")
        self.run_mode("undo", **base, verdictId="first")
        self.assertEqual(self.run_mode("resetPool", **pool, confirm="RESET"), {"reset": 3})
        self.assertEqual(self.run_mode("loadVerdicts", **pool)["placed"], [])
        self.run_mode("loadAll")

    def test_an_older_database_schema_is_refused_unchanged(self):
        self.hub.run(mode="loadAll")
        with closing(sqlite3.connect(self.hub.database)) as db, db:
            db.execute("UPDATE dirty_schema_versions SET version=3 WHERE plugin_id='dirtyRank'")
            before = list(db.iterdump())
        self.assertIn("schema 3", self.hub.run(mode="loadAll")["error"])
        with closing(sqlite3.connect(self.hub.database)) as db:
            self.assertEqual(list(db.iterdump()), before)

    def test_large_pool_fit_and_refit_resumes_after_partial_failure(self):
        self.hub.run(mode="loadAll")
        # A chain connects 1,200 performers. The smaller second pool is an
        # independent transaction so a fault there leaves the first fit committed.
        date = "2026-01-01T00:00:00.000000Z"
        rows = [("appearance", "FEMALE", f"{i:04d}", f"{i+1:04d}", i % 7 - 3, 0, date, date)
                for i in range(1200)]
        rows.append(("performance", "FEMALE", "0000", "0001", 2, 0, date, date))
        with closing(sqlite3.connect(self.hub.database)) as db, db:
            db.executemany("INSERT INTO dirty_rank_verdicts VALUES (?,?,?,?,?,?,?,?)", rows)
        args = dict(mode="saveSettings", settings={"initialRating": 1150, "evidenceWeight": 2}, expectedRevision=0)
        with closing(sqlite3.connect(self.hub.database)) as db, db:
            db.execute("""
                CREATE TRIGGER interrupt_second_pool BEFORE INSERT ON dirty_rank_pools
                WHEN NEW.category_id='performance'
                BEGIN SELECT RAISE(ABORT, 'fixture interrupted refit'); END
            """)
        self.assertEqual(self.hub.run(**args), {"pluginId": "dirtyRank", "revision": 1, "settings": args["settings"]})
        self.assertEqual(self.run_mode("getSettings")["revision"], 1)
        self.assertIn("fixture interrupted refit", self.hub.run(mode="loadAll")["error"])
        with closing(sqlite3.connect(self.hub.database)) as db, db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM dirty_rank_pools").fetchone()[0], 1201)
            self.assertEqual(db.execute("SELECT value FROM dirty_metadata WHERE namespace='dirtyRank' AND key='revision'").fetchone()[0], "1")
            db.execute("DROP TRIGGER interrupt_second_pool")
        loaded = self.hub.run(mode="loadAll")
        self.assertEqual(len(loaded["states"]), 1201)
        self.assertEqual(loaded["revision"], 2)
        # Reference ratings: a change here changes every stored leaderboard.
        for performer, pool, rating, deviation in (
            ("0000", "appearance|FEMALE", 165.0511711058, 229.9106342367),
            ("0600", "appearance|FEMALE", 1448.2245337560, 135.4156967813),
            ("1200", "appearance|FEMALE", 1638.2554542742, 177.4153053637),
            ("0001", "performance|FEMALE", 956.0522663534, 194.7837478559),
        ):
            state = loaded["states"][performer]["pools"][pool]
            self.assertAlmostEqual(state["rating"], rating, places=7)
            self.assertAlmostEqual(state["deviation"], deviation, places=7)

    def test_reset_can_recover_a_pool_that_keeps_failing_to_refit(self):
        pair = dict(cohort="FEMALE", leftId="1", rightId="2", score=0)
        for category in ("appearance", "performance"):
            self.hub.run(mode="record", **pair, categoryId=category, verdictId=category)
        with closing(sqlite3.connect(self.hub.database)) as db, db:
            db.execute("""
                CREATE TRIGGER reject_appearance_refits BEFORE INSERT ON dirty_rank_pools
                WHEN NEW.category_id='appearance'
                BEGIN SELECT RAISE(ABORT, 'fixture persistent refit failure'); END
            """)
        for revision, start in enumerate((1200, 1300)):
            settings = {"initialRating": start}
            result = self.hub.run(mode="saveSettings", settings=settings, expectedRevision=revision)
            self.assertEqual(result["revision"], revision + 1)
            self.assertEqual(self.hub.run(mode="getSettings"), {"revision": revision + 1, "settings": settings})
        self.assertIn("fixture persistent refit failure", self.hub.run(mode="loadAll")["error"])
        self.assertEqual(self.hub.run(mode="resetPool", categoryId="appearance", cohort="FEMALE", confirm="RESET"),
                         {"reset": 2})
        pools = self.hub.run(mode="loadAll")["states"]["1"]["pools"]
        self.assertEqual(set(pools), {"performance|FEMALE"})
        self.assertAlmostEqual(pools["performance|FEMALE"]["rating"], 1300)
