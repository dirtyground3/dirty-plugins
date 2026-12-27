"""DirtyMultiscreen's saved grids: its own table in a temporary shared database, and the raw JSON protocol."""
import json
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
from contextlib import closing

from test_dirty_plugins_contract import Backend

MAX_GRIDS = MAX_LAYOUTS = 200
MAX_DATA_BYTES, MAX_LAYOUT_BYTES, MAX_ADDRESS_LENGTH = 4 << 20, 64 << 10, 2048


class GridError(Exception):
    pass


DATA = json.dumps({"settings": {"rows": 2, "columns": 3}, "session": {"seed": 4294967295, "now": 1794350017141}})


class SavedGridTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.backend = Backend(Path(folder.name))
        self.database = self.backend.database = Path(folder.name) / "shared.sqlite3"

    def request(self, args):
        return self.backend.request(args)

    def run_mode(self, **args):
        result = self.request(dict(args, backendVersion=2))
        envelope = json.loads(result.stdout)
        if result.returncode:
            raise GridError(envelope["error"])
        return json.loads(envelope["output"])

    def grids(self):
        return self.run_mode(mode="gridList")["grids"]

    def layouts(self):
        return self.run_mode(mode="layoutList")["layouts"]

    def grid(self, grid_id):
        return self.run_mode(mode="gridGet", id=grid_id)

    def test_save_list_get_replace_rename_and_delete(self):
        self.assertEqual(self.run_mode(mode="gridList"), {"grids": []})
        first = self.run_mode(mode="gridSave", name="  Evening   mix ", rows=2, columns=3, data=DATA)
        self.assertEqual(first, {"id": first["id"], "name": "Evening mix", "rows": 2, "columns": 3,
                                 "updatedAt": first["updatedAt"], "recent": False})
        second = self.run_mode(mode="gridSave", name="afternoon", rows=1, columns=1, data=DATA)
        # Names sort without regard to case, and the list carries no session.
        self.assertEqual([grid["name"] for grid in self.run_mode(mode="gridList")["grids"]],
                         ["afternoon", "Evening mix"])
        self.assertNotIn("data", self.run_mode(mode="gridList")["grids"][0])
        # The session comes back as the exact text that was stored.
        self.assertEqual(self.run_mode(mode="gridGet", id=first["id"])["data"], DATA)
        replaced = self.run_mode(mode="gridSave", id=first["id"], name="Evening mix", rows=1, columns=2,
                                 data='{"session": {}}')
        self.assertEqual((replaced["id"], replaced["rows"], replaced["columns"]), (first["id"], 1, 2))
        self.assertEqual(self.grid(first["id"])["data"], '{"session": {}}')
        self.assertEqual(len(self.grids()), 2)
        renamed = self.run_mode(mode="gridRename", id=second["id"], name="Late")
        self.assertEqual((renamed["name"], renamed["updatedAt"]), ("Late", second["updatedAt"]), "a rename is not a new save")
        self.assertEqual(self.run_mode(mode="gridDelete", id=second["id"]), {"deleted": True})
        self.assertEqual(self.run_mode(mode="gridDelete", id=second["id"]), {"deleted": False})
        self.assertEqual([grid["name"] for grid in self.grids()], ["Evening mix"])

    def test_rejected_requests_change_nothing(self):
        saved = self.run_mode(mode="gridSave", name="Kept", rows=2, columns=2, data=DATA)
        for change, message in [
            ({"name": "  "}, "Enter a name"),
            ({"name": 7}, "name has the wrong type"),
            ({"name": "n" * 81}, "at most 80 characters"),
            ({"rows": 0}, "rows must be between 1 and 6"),
            ({"columns": 7}, "columns must be between 1 and 6"),
            ({"rows": 1.5}, "rows has the wrong type"),
            ({"rows": True}, "rows has the wrong type"),
            ({"data": {"session": {}}}, "data has the wrong type"),
            ({"data": "{"}, "not valid JSON"),
            ({"data": "[]"}, "must be a JSON object"),
            ({"data": '{"x": NaN}'}, "not valid JSON"),
            ({"data": '{"x": -Infinity}'}, "not valid JSON"),
            ({"data": '{"pad": "' + "x" * MAX_DATA_BYTES + '"}'}, "too large"),
            ({"id": 999}, "no longer exists"),
            ({"id": "1"}, "id has the wrong type"),
        ]:
            with self.subTest(change=str(change)[:40]):
                request = {"mode": "gridSave", "name": "Other", "rows": 2, "columns": 2, "data": DATA, **change}
                with self.assertRaisesRegex(GridError, message):
                    self.run_mode(**request)
        with self.assertRaisesRegex(GridError, "no longer exists"):
            self.run_mode(mode="gridGet", id=999)
        with self.assertRaisesRegex(GridError, "Enter a name"):
            self.run_mode(mode="gridRename", id=saved["id"], name="")
        # The name is checked before the grid is looked up.
        with self.assertRaisesRegex(GridError, "Enter a name"):
            self.run_mode(mode="gridRename", id=999, name="")
        with self.assertRaisesRegex(GridError, "Unsupported DirtyPlugins operation mode"):
            self.run_mode(mode="other")
        self.assertEqual(self.grids(), [saved])

    def fill(self, table, rows):
        """Fill a table up to its real limit, so the hub enforces its own."""
        columns = {"dirty_multiscreen_grids": "name,grid_rows,grid_columns,data,updated_at,recent",
                   "dirty_multiscreen_layouts": "name,screens,data,updated_at"}[table]
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.executemany(f"INSERT INTO {table} ({columns}) VALUES ({','.join('?' * len(rows[0]))})", rows)

    def save(self, name, grid_id=None):
        return self.run_mode(mode="gridSave", id=grid_id, name=name, rows=1, columns=1, data=DATA)

    def test_grid_limit(self):
        self.save("One")
        self.fill("dirty_multiscreen_grids", [(f"Filler {n}", 1, 1, DATA, 1, 0) for n in range(MAX_GRIDS - 2)])
        kept = self.save("Two")
        with self.assertRaisesRegex(GridError, f"At most {MAX_GRIDS} grids"):
            self.save("Three")
        # Replacing a saved grid is always allowed.
        self.assertEqual(self.save("Two", kept["id"])["id"], kept["id"])

    def test_recent_grids_update_trim_and_keep(self):
        named = self.run_mode(mode="gridSave", name="Evening", rows=1, columns=1, data=DATA)

        def recent(name, grid_id=None, keep=2):
            return self.run_mode(mode="gridRecent", name=name, rows=2, columns=2, data=DATA, keep=keep,
                                 id=grid_id)["grid"]

        first = recent("First")
        self.assertTrue(first["recent"])
        # The same ID updates that recent grid instead of adding one.
        self.assertEqual(recent("First again", first["id"])["id"], first["id"])
        recent("Second")
        # A third recent grid pushes out the oldest; named grids never count.
        recent("Third")
        listed = self.run_mode(mode="gridList")["grids"]
        self.assertEqual([(grid["name"], grid["recent"]) for grid in listed],
                         [("Third", True), ("Second", True), ("Evening", False)],
                         "recent grids come first, newest first")
        # A recent grid that is gone, or a named grid's ID, starts a new recent grid.
        self.assertNotEqual(recent("Again", first["id"])["id"], first["id"])
        self.assertNotEqual(recent("Not named", named["id"])["id"], named["id"])
        self.assertEqual(self.grid(named["id"])["name"], "Evening")

        # Keeping a recent grid names it. A saved grid of that name goes only when the browser confirmed
        # that one: another tab may have saved it after this list was read.
        latest = [grid for grid in self.grids() if grid["recent"]][0]
        with self.assertRaisesRegex(GridError, 'Another saved grid is named "evening"'):
            self.run_mode(mode="gridKeep", id=latest["id"], name="  evening ")
        with self.assertRaisesRegex(GridError, "replaceId has the wrong type"):
            self.run_mode(mode="gridKeep", id=latest["id"], name="evening", replaceId="1")
        self.assertEqual(self.grid(named["id"])["name"], "Evening")
        kept = self.run_mode(mode="gridKeep", id=latest["id"], name="  evening ", replaceId=named["id"])
        self.assertEqual((kept["id"], kept["name"], kept["recent"]), (latest["id"], "evening", False))
        self.assertEqual([grid["name"] for grid in self.grids() if not grid["recent"]], ["evening"])
        self.assertNotEqual(recent("Later", kept["id"])["id"], kept["id"])
        with self.assertRaisesRegex(GridError, "already saved"):
            self.run_mode(mode="gridKeep", id=kept["id"], name="Twice")

        # Listing with a smaller number trims; 0 saves nothing and drops every recent grid.
        self.assertEqual(len([grid for grid in self.run_mode(mode="gridList", keepRecent=1)["grids"]
                              if grid["recent"]]), 1)
        self.assertIsNone(recent("Off", keep=0))
        self.assertEqual([grid["name"] for grid in self.grids()], ["evening"])
        for keep in (-1, 11, 1.5, True, "2"):
            with self.subTest(keep=keep), self.assertRaisesRegex(GridError, "between 0 and 10|keep has the wrong type"):
                recent("Bad", keep=keep)

    def test_new_autosaves_stay_newest_after_the_clock_goes_back(self):
        self.save("Named")
        self.fill("dirty_multiscreen_grids", [("Ahead", 1, 1, DATA, time.time() + 3600, 1)])
        for name in ("First", "Second"):
            self.run_mode(mode="gridRecent", name=name, rows=1, columns=1, data=DATA, keep=2)
        self.assertEqual([(grid["name"], grid["recent"]) for grid in self.run_mode(mode="gridList")["grids"]],
                         [("Second", True), ("First", True), ("Named", False)])

    def test_keeping_replaces_only_the_confirmed_grid(self):
        other = self.save("Other")
        first = self.save("Twin")
        second = self.run_mode(mode="gridRename", id=self.save("Spare")["id"], name="twin")
        recent = self.run_mode(mode="gridRecent", name="Recent", rows=1, columns=1, data=DATA, keep=3)["grid"]
        # A replacement renamed in another tab is left alone; the kept name is then free.
        self.run_mode(mode="gridKeep", id=recent["id"], name="Fresh", replaceId=other["id"])
        self.assertEqual(self.grid(other["id"])["name"], "Other")
        # Of two grids with one name, only the confirmed one goes.
        recent = self.run_mode(mode="gridRecent", name="Recent", rows=1, columns=1, data=DATA, keep=3)["grid"]
        self.run_mode(mode="gridKeep", id=recent["id"], name="TWIN", replaceId=first["id"])
        self.assertEqual(sorted(grid["id"] for grid in self.grids() if grid["name"].lower() == "twin"),
                         sorted([second["id"], recent["id"]]))

    def test_names_collapse_the_servers_whitespace(self):
        self.assertEqual(self.save("Evening\u0085\u00a0mix")["name"], "Evening mix")
        self.assertEqual(self.save("Group\u001cSeparator")["name"], "Group\u001cSeparator")

    def test_recent_grids_leave_room_for_named(self):
        one = self.save("One")
        self.fill("dirty_multiscreen_grids", [(f"Filler {n}", 1, 1, DATA, 1, 0) for n in range(MAX_GRIDS - 1)])
        # Recent grids never count toward the limit.
        recent = self.run_mode(mode="gridRecent", name="Recent", rows=1, columns=1, data=DATA, keep=3)["grid"]
        with self.assertRaisesRegex(GridError, f"At most {MAX_GRIDS} grids"):
            self.run_mode(mode="gridKeep", id=recent["id"], name="Two")
        with self.assertRaisesRegex(GridError, f"At most {MAX_GRIDS} grids"):
            self.save("Two", recent["id"])
        # Replacing a named grid by name is still allowed.
        self.assertEqual(self.run_mode(mode="gridKeep", id=recent["id"], name="one", replaceId=one["id"])["name"], "one")

    def test_layouts_save_list_replace_rename_and_delete(self):
        layout = json.dumps({"layout": {"size": 1, "axis": "row", "children": [{"size": 1, "pane": 0}]}})
        self.assertEqual(self.run_mode(mode="layoutList"), {"layouts": []})
        first = self.run_mode(mode="layoutSave", name="  Big   left ", screens=5, data=layout)
        self.assertEqual(first, {"id": first["id"], "name": "Big left", "screens": 5,
                                 "updatedAt": first["updatedAt"], "data": layout})
        second = self.run_mode(mode="layoutSave", name="across", screens=2, data=layout)
        # Layouts sort by name without regard to case, each with its data, and apart from the grids.
        listed = self.run_mode(mode="layoutList")["layouts"]
        self.assertEqual([entry["name"] for entry in listed], ["across", "Big left"])
        self.assertEqual(listed[0]["data"], layout)
        self.assertEqual(self.grids(), [])
        replaced = self.run_mode(mode="layoutSave", id=first["id"], name="Big left", screens=3, data="{}")
        self.assertEqual((replaced["id"], replaced["screens"], replaced["data"]), (first["id"], 3, "{}"))
        renamed = self.run_mode(mode="layoutRename", id=second["id"], name="Wide")
        self.assertEqual((renamed["name"], renamed["updatedAt"]), ("Wide", second["updatedAt"]), "a rename is not a new save")
        self.assertEqual(self.run_mode(mode="layoutDelete", id=second["id"]), {"deleted": True})
        self.assertEqual(self.run_mode(mode="layoutDelete", id=second["id"]), {"deleted": False})
        self.assertEqual([entry["name"] for entry in self.layouts()], ["Big left"])

    def test_rejected_layouts_change_nothing(self):
        kept = self.run_mode(mode="layoutSave", name="Kept", screens=4, data="{}")
        for change, message in [
            ({"name": " "}, "Enter a name for the layout"),
            ({"name": "n" * 81}, "A layout name has at most 80 characters"),
            ({"screens": 0}, "between 1 and 36 screens"),
            ({"screens": 37}, "between 1 and 36 screens"),
            ({"screens": True}, "screens has the wrong type"),
            ({"data": "[]"}, "Layout data must be a JSON object"),
            ({"data": '{"pad": "' + "x" * MAX_LAYOUT_BYTES + '"}'}, "This layout is too large"),
            ({"id": 999}, "This saved layout no longer exists"),
            ({"id": "1"}, "id has the wrong type"),
        ]:
            with self.subTest(change=str(change)[:40]):
                request = {"mode": "layoutSave", "name": "Other", "screens": 2, "data": "{}", **change}
                with self.assertRaisesRegex(GridError, message):
                    self.run_mode(**request)
        with self.assertRaisesRegex(GridError, "Enter a name for the layout"):
            self.run_mode(mode="layoutRename", id=kept["id"], name="")
        with self.assertRaisesRegex(GridError, "Enter a name for the layout"):
            self.run_mode(mode="layoutRename", id=999, name="")
        self.assertEqual(self.layouts(), [kept])
        self.fill("dirty_multiscreen_layouts", [(f"Filler {n}", 2, "{}", 1) for n in range(MAX_LAYOUTS - 1)])
        with self.assertRaisesRegex(GridError, f"At most {MAX_LAYOUTS} layouts"):
            self.run_mode(mode="layoutSave", name="Two", screens=2, data="{}")
        # Replacing a saved layout is always allowed.
        self.assertEqual(self.run_mode(mode="layoutSave", id=kept["id"], name="Kept", screens=2, data="{}")["screens"], 2)

    def test_each_address_keeps_its_grid_size(self):
        proxy, local = "https://stash.example.test", "http://localhost:9999"
        self.assertEqual(self.run_mode(mode="gridSizeGet", address=proxy), {"grid": None})
        self.run_mode(mode="gridSizeSave", address=proxy, rows=1, columns=3)
        self.assertEqual(self.run_mode(mode="gridSizeSave", address=local, rows=4, columns=4),
                         {"grid": {"rows": 4, "columns": 4}})
        self.assertEqual(self.run_mode(mode="gridSizeGet", address=proxy), {"grid": {"rows": 1, "columns": 3}})
        self.assertEqual(self.run_mode(mode="gridSizeGet", address=local), {"grid": {"rows": 4, "columns": 4}})
        for args in ({"address": "", "rows": 2, "columns": 2}, {"address": None, "rows": 2, "columns": 2},
                     {"address": proxy, "rows": 7, "columns": 2}, {"address": proxy, "rows": 2, "columns": 1.5}):
            with self.subTest(args=args), self.assertRaises(GridError):
                self.run_mode(mode="gridSizeSave", **args)
        self.assertEqual(self.run_mode(mode="gridSizeGet", address=proxy), {"grid": {"rows": 1, "columns": 3}},
                         "a refused save changes nothing")
        self.run_mode(mode="gridSizeSave", address=f" {proxy} ", rows=2, columns=2)
        self.assertEqual(self.run_mode(mode="gridSizeGet", address=proxy), {"grid": {"rows": 2, "columns": 2}},
                         "a new choice replaces the address's grid")
        for address in ("", "   ", None, "a" * (MAX_ADDRESS_LENGTH + 1)):
            with self.subTest(address=str(address)[:10]), self.assertRaises(GridError):
                self.run_mode(mode="gridSizeGet", address=address)

    def test_protocol_and_public_errors(self):
        result = self.request({"mode": "gridSave", "name": "Protocol", "rows": 1, "columns": 2, "data": DATA})
        code, envelope = result.returncode, json.loads(result.stdout)
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(envelope["output"])["name"], "Protocol")
        self.assertIn(b"\x01d\x02dirtyPlugins backend finished: mode=gridSave", result.stderr)
        # The player repeats its autosave while it plays, so Stash's log hears of it only when it fails.
        result = self.request({"mode": "gridRecent", "name": "Autosave", "rows": 1, "columns": 2, "data": DATA, "keep": 5})
        code, envelope = result.returncode, json.loads(result.stdout)
        self.assertEqual((code, result.stderr), (0, b""))
        self.assertTrue(json.loads(envelope["output"])["grid"]["recent"])
        # A validation message reaches the browser as written.
        result = self.request({"mode": "gridSave", "name": "", "rows": 1, "columns": 2, "data": DATA})
        self.assertEqual((result.returncode, json.loads(result.stdout)), (1, {"error": "Enter a name for the grid"}))
        # Any other failure could name a private path, so the browser gets a fixed message.
        self.backend.database = self.database.with_name("invalid.sqlite3")
        self.backend.database.write_text("invalid SQLite file", encoding="utf-8")
        result = self.request({"mode": "gridList"})
        self.assertEqual(json.loads(result.stdout), {"error": "DirtyMultiscreen could not use its saved grids"})
        # Stash's log keeps the cause.
        self.assertIn(b"not a database", result.stderr)


if __name__ == "__main__":
    unittest.main()
