"""Synthetic files only. Exercise native-filter routing through the DirtyTasks planner."""
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from test_dirty_tasks_plans import organization, scene


class RoutingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        env = mock.patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": str(base / "routes.sqlite3")})
        env.start()
        self.addCleanup(env.stop)
        self.roots = [str(base / name) for name in ("source", "archive", "other")]
        for root in self.roots:
            Path(root).mkdir()
        self.scenes = []
        for number in range(1, 4):
            path = Path(self.roots[0], f"{number}.mp4")
            path.write_bytes(b"example")
            item = scene(path, id=str(number), date="2025-03-20", studio={"name": "Demo"})
            item["files"][0]["id"] = str(10 * number)
            self.scenes.append(item)
        self.rules = [
            {"name": "Rated", "condition": {"find": {"q": "A", "page": 7, "sort": "date"}, "query": "q=A",
                           "scene": {"organized": False, "rating100": {"value": 70, "modifier": "GREATER_THAN"}}},
             "destinationRoot": self.roots[1], "hierarchyLevels": ["{studio}", "{year}"]},
            {"name": "", "condition": {"find": {"q": "B"}, "query": "q=B", "scene": {}},
             "destinationRoot": self.roots[2], "hierarchyLevels": []},
        ]
        self.settings = {"moveRules": self.rules}
        self.client = organization.StashClient({"Port": 1})
        self.matches = {"A": ["1"], "B": ["1", "2"]}
        self.queries = []
        self.moves = []

        def call(query, variables=None):
            if "DirtyTasksRule" in query:
                self.queries.append(variables)
                find = variables["filter"]
                ids = self.matches[find["q"]]
                page = find["page"]
                return {"findScenes": {"count": len(ids), "scenes": [{"id": i} for i in ids[page - 1:page]]}}
            if "DirtyTasksScenes" in query:
                self.assertIn("studio { name", query)
                return {"configuration": {"general": {"stashes": [{"path": root} for root in self.roots]
                                                      + [{"path": str(base), "excludeVideo": True}]}},
                        "findScenes": {"count": len(self.scenes), "scenes": self.scenes}}
            if "DirtyTasksFile" in query:
                return {"findFiles": {"files": [file for item in self.scenes for file in item["files"]]}}
            if "DirtyTasksSources" in query:
                return {"configuration": {"general": {"stashes": [{"path": root} for root in self.roots]}}}
            if "DirtyTasksMove" in query:
                self.moves.append(variables["input"])
                return {"moveFiles": True}
            raise AssertionError(query)
        self.client.call = call

    def preview(self, **kwargs):
        return organization.preview_plan(self.client, self.settings, record_review=True, **kwargs)

    def execute(self, plan):
        return organization.execute_plan(self.client, self.settings, plan["strategy_hash"], organization.Reporter(), plan["plan_digest"])

    def test_native_filters_page_ids_use_first_match_and_leave_unmatched_scenes(self):
        plan = self.preview()
        first, second, other = plan["operations"]
        self.assertEqual(self.queries[0]["scene"], self.rules[0]["condition"]["scene"])
        self.assertEqual([q["filter"]["page"] for q in self.queries], [1, 1, 2])
        self.assertEqual(self.queries[0]["filter"]["sort"], "id")
        self.assertEqual(plan["roots"], self.roots)
        self.assertEqual(plan["summary"]["cross_source"], 2)
        self.assertEqual(first["destination_path"], str(Path(self.roots[1], "Demo", "2025", "1.mp4")))
        self.assertEqual(second["destination_folder"], self.roots[2])
        self.assertEqual((other["destination_folder"], other["status"]), (self.roots[0], "unchanged"))
        self.assertFalse(other.get("can_route"))
        self.assertEqual([op.get("destination_rule") for op in plan["operations"]], [1, 2, None])
        self.assertFalse(self.moves)
        self.rules.reverse()
        reordered = self.preview()
        self.assertNotEqual(plan["strategy_hash"], reordered["strategy_hash"])
        self.assertEqual(reordered["operations"][0]["destination_root"], self.roots[2])

    def test_variable_filter_falls_through_per_file_and_affects_approvals(self):
        second = Path(self.roots[0], "extra.mp4")
        second.write_bytes(b"second")
        self.scenes[0]["files"][0]["height"] = 720
        self.scenes[0]["files"].append({"path": str(second), "id": "11", "basename": second.name})
        first = dict(self.rules[0], hierarchyLevels=["{studio}-{resolution}"], requireVariables=True)
        rename = {"pattern": "{year} - {video_codec}", "condition": first["condition"], "requireVariables": True}
        self.settings.update(moveRules=[first, self.rules[1]], renameEnabled=True, renameRules=[
            rename, {"pattern": "fallback-{scene_id}", "condition": self.rules[1]["condition"]}])
        ops = self.preview()["operations"]
        self.assertEqual([op.get("destination_rule") for op in ops], [1, 2, 2, None])
        self.assertEqual([op.get("rename_rule") for op in ops], [1, 2, 2, None])
        self.assertTrue(ops[0]["destination_folder"].endswith("Demo-720p"))
        for key, rule in (("moveRules", first), ("renameRules", rename)):
            legacy = {key: [dict(rule, name="", condition={}, requireVariables=False)]}
            self.assertNotEqual(organization.strategy_hash(legacy), organization.strategy_hash(
                {key: [dict(legacy[key][0], requireVariables=True)]}))

    def test_rule_summary_counts_first_matches_and_unmatched_without_reviewing(self):
        self.settings.update(renameEnabled=True, renamePattern="example-{scene_id}")
        with mock.patch.object(organization, "save_reviewed_plan", side_effect=AssertionError):
            result = organization.rule_summary(self.client, self.settings, "move", 12)
        self.assertEqual((result["total"], result["unmatched"]), (3, 1))
        self.assertEqual([r["count"] for r in result["rules"]], [1, 1])
        self.assertEqual(result["rules"][1]["example"], {
            "scene_id": "2", "source_path": str(Path(self.roots[0], "2.mp4")),
            "destination_path": str(Path(self.roots[2], "example-2.mp4"))})
        self.rules.reverse()
        result = organization.rule_summary(self.client, self.settings, "move", 12)
        self.assertEqual([r["count"] for r in result["rules"]], [2, 0])
        self.assertIsNone(result["rules"][1]["example"])
        self.assertFalse(self.moves)

    def test_rule_summary_counts_each_scene_once_per_winning_rule_and_respects_required_values(self):
        self.scenes[0]["files"].append(dict(self.scenes[0]["files"][0], id="11"))
        self.scenes[0]["files"].append(dict(self.scenes[0]["files"][0], id="12", height=None))
        self.settings["renameRules"] = [
            {"pattern": "{resolution}", "condition": self.rules[0]["condition"], "requireVariables": True},
            {"pattern": "{title}", "condition": self.rules[1]["condition"], "requireVariables": True}]
        self.scenes[1]["title"] = ""
        result = organization.rule_summary(self.client, self.settings, "rename", 42)
        self.assertEqual([r["count"] for r in result["rules"]], [1, 1])
        self.assertEqual([r["example"]["scene_id"] for r in result["rules"]], ["1", "1"])
        self.assertEqual(result["unmatched"], 2)
        self.assertNotIn("renameEnabled", self.settings, "trying a disabled action must not enable it")

    def test_rule_summary_can_use_another_version_when_the_first_is_offline(self):
        files = self.scenes[0]["files"]
        files.insert(0, dict(files[0], id="99", path=str(Path(self.roots[0], "offline.mp4"))))
        result = organization.rule_summary(self.client, self.settings, "move", 12)
        self.assertEqual(result["rules"][0]["count"], 1)
        self.assertEqual(result["rules"][0]["example"]["source_path"], files[1]["path"])

    def test_counts_only_stat_example_files_and_keep_the_same_scene_during_edits(self):
        self.matches["A"] = ["1", "2", "3"]
        with mock.patch.object(organization, "source_fingerprint", wraps=organization.source_fingerprint) as fingerprint:
            result = organization.rule_summary(self.client, self.settings, "move", 12)
            self.assertEqual(fingerprint.call_count, 1)
        self.assertEqual(result["unmatched"], 0)
        self.rules[0]["hierarchyLevels"].append("Updated")
        changed = organization.rule_summary(self.client, self.settings, "move", 12)
        self.assertEqual(result["rules"][0]["example"]["scene_id"], changed["rules"][0]["example"]["scene_id"])
        self.assertIn("Updated", changed["rules"][0]["example"]["destination_path"])

    def test_single_filter_only_moves_matches_and_folder_levels_reject_invalid_characters(self):
        self.settings["moveRules"] = self.rules[:1]
        plan = self.preview()
        self.assertEqual([op["status"] for op in plan["operations"]], ["ready", "unchanged", "unchanged"])
        for invalid in ("{studio}/{year}", "a\\b", "{bad/name}", "a:b", "a?", "a\0b"):
            with self.subTest(level=invalid), self.assertRaisesRegex(ValueError, "folder name per level"):
                organization.normalize_settings({"moveRules": [dict(self.rules[0], hierarchyLevels=[invalid])]})

    def test_per_file_override_is_bound_to_manual_review_and_preserves_filter_layout(self):
        original = self.preview()
        changed = self.preview(overrides={"10": self.roots[2]})
        self.assertEqual(original["strategy_hash"], changed["strategy_hash"])
        self.assertNotEqual(original["plan_digest"], changed["plan_digest"])
        self.assertEqual(self.execute(changed)["completed"], 2)
        self.assertEqual(self.moves[0]["destination_folder"], str(Path(self.roots[2], "Demo", "2025")))
        self.moves.clear()
        self.assertEqual(self.execute(original)["completed"], 2)
        self.assertEqual(self.moves[0]["destination_folder"], str(Path(self.roots[1], "Demo", "2025")))
        self.assertNotIn("overrides", changed["settings"])
        stored = json.loads(organization.shared_storage.get_metadata(organization.REVIEW_NAMESPACE, changed["plan_digest"]))
        stored["overrides"]["10"] = self.roots[1]
        with mock.patch.object(organization.shared_storage, "get_metadata", return_value=json.dumps(stored)):
            with self.assertRaises(organization.PluginError):
                self.execute(changed)

    def test_changed_matches_and_removed_sources_never_move_to_an_unreviewed_target(self):
        plan = self.preview()
        self.matches["A"] = []
        result = self.execute(plan)
        self.assertEqual(result["completed"], 1)
        self.assertFalse(any("10" in move["ids"] for move in self.moves))
        self.matches["A"] = ["1"]
        self.roots.pop(1)
        self.assertEqual(self.preview()["operations"][0]["status"], "blocked")

    def test_scene_filter_applies_to_every_file_but_override_only_changes_one(self):
        extra = Path(self.roots[0], "extra.mp4")
        extra.write_bytes(b"second version")
        self.scenes[0]["files"].append(dict(self.scenes[0]["files"][0], id="11", path=str(extra), basename=extra.name))
        plan = self.preview(overrides={"11": self.roots[2]})
        first, second = plan["operations"][:2]
        self.assertEqual(first["destination_rule"], second["destination_rule"])
        self.assertEqual(first["destination_root"], self.roots[1])
        self.assertEqual(second["destination_root"], self.roots[2])
        self.assertEqual(self.preview()["operations"][1]["destination_root"], self.roots[1])

    def test_automation_reevaluates_native_filters_without_manual_overrides(self):
        approved = self.preview()
        self.preview(overrides={"10": self.roots[2]})
        self.settings.update(automationMode="scan", approvedStrategyHash=approved["strategy_hash"],
                             approvedPlanDigest=approved["plan_digest"])
        self.matches["A"] = ["1", "3"]
        with mock.patch.object(organization, "StashClient", return_value=self.client), \
                mock.patch.object(organization, "get_section", side_effect=lambda section:
                                  {"move": "scan", "rename": "manual"} if section == "execution" else self.settings):
            result = organization.run({"args": {"mode": "automation", "automationTrigger": "scan"}})
        self.assertEqual(result["completed"], 3)
        self.assertEqual(self.moves[0]["destination_folder"], str(Path(self.roots[1], "Demo", "2025")))
        self.assertEqual(self.moves[2]["destination_folder"], self.moves[0]["destination_folder"])

    def test_nested_or_removed_source_cannot_be_used_as_an_unselected_destination(self):
        nested = Path(self.roots[1]) / "Demo"
        nested.mkdir()
        self.roots.append(str(nested))
        first = self.preview()["operations"][0]
        self.assertEqual(first["status"], "blocked")
        self.assertIn("nested source", first["warnings"][-1])
        self.roots.pop()
        plan = self.preview()
        self.assertEqual(plan["operations"][0]["status"], "ready")
        self.roots.pop(1)
        with self.assertRaisesRegex(organization.PluginError, "sources changed"):
            self.client.move_file(plan["operations"][0])
        self.assertFalse(self.moves)

    def test_guardrails_for_flagged_scenes_conflicts_capacity_and_invalid_destinations(self):
        self.matches.update(A=[], B=[])
        guarded = self.preview(overrides={"10": self.roots[2]})
        self.assertEqual(guarded["summary"]["ready"], 0)
        self.assertFalse(guarded["operations"][0].get("can_route"))
        self.matches.update(A=["1"], B=["1", "2"])
        unavailable = str(Path(self.roots[0]).parent)
        self.assertEqual(self.preview(overrides={"10": unavailable})["operations"][0]["status"], "blocked")
        collision = Path(self.roots[2], "2.mp4")
        collision.write_bytes(b"keep")
        self.assertEqual(self.preview()["operations"][1]["status"], "blocked")
        self.assertEqual(collision.read_bytes(), b"keep")
        collision.unlink()
        plan = self.preview(overrides={"30": self.roots[1]})
        self.assertFalse(plan["operations"][2].get("can_route"))
        operations = plan["operations"][:2]
        for op in operations:
            op["source_fingerprint"][0] = -1
        with mock.patch.object(organization.routes.shutil, "disk_usage", return_value=SimpleNamespace(free=10)):
            organization.routes.check_capacity(operations)
        self.assertEqual([op["status"] for op in operations], ["blocked", "blocked"])
        for bad in ({}, {"all": True}, {"find": {"q": " "}}, {"scene": "wrong"}):
            with self.assertRaises(ValueError):
                organization.normalize_settings({"moveRules": [dict(self.rules[0], condition=bad), self.rules[1]]})
        self.assertEqual(len(organization.normalize_settings({"moveRules": [dict(self.rules[0], condition={})]})["moveRules"]), 1)

    def test_saved_single_destinations_keep_their_approval_and_rename_only_ignores_routing(self):
        def legacy_hash(move_stash_id, rename_stash_id, pattern):
            """The strategy hash before move and filename rules existed."""
            legacy = {"strategyVersion": 7, "settings": {
                "moveEnabled": True, "renameEnabled": True, "renameRequireStashId": rename_stash_id,
                "renamePattern": pattern, "maxFilenameLength": 180, "multiValueSeparator": ", ",
                "moveRequireStashId": move_stash_id, "hierarchyLevels": ["{year}"]}}
            return hashlib.sha256(json.dumps(legacy, sort_keys=True, separators=(",", ":")).encode()).hexdigest()

        for stash_id in (False, True):
            old = {"hierarchyLevels": ["{year}"], "moveRequireStashId": stash_id, "renameEnabled": True,
                   "renamePattern": "{grade}-{title}", "renameRequireStashId": not stash_id}
            settings = organization.normalize_settings(old)
            rule, rename = settings["moveRules"][0], settings["renameRules"][0]
            self.assertEqual(bool(rule["condition"]["scene"]), stash_id)
            self.assertEqual((bool(rename["condition"]["scene"]), rename["pattern"]), (not stash_id, "{grade}-{title}"))
            expected = legacy_hash(stash_id, not stash_id, "{grade}-{title}")
            self.assertEqual(organization.strategy_hash(old), expected)
            # The panel saves the converted rules; the approval made before rules stays valid until they change.
            saved = organization.normalize_settings(dict(
                settings, moveRules=[dict(rule, condition=dict(rule["condition"], find={"sort": "date"}))]))
            self.assertEqual(organization.strategy_hash(saved), expected)
            self.assertNotEqual(organization.strategy_hash(dict(saved, moveRules=[dict(rule, name="Year")])), expected)
            self.assertNotEqual(organization.strategy_hash(dict(saved, renameRules=[dict(rename, name="Mine")])), expected)
            self.assertNotEqual(organization.strategy_hash(dict(saved, renameRules=[dict(rename, condition={
                "scene": {"organized": True}})])), expected)
        self.settings.update(moveEnabled=False, renameEnabled=True, renamePattern="clip-{scene_id}-{studio}")
        plan = self.preview()
        self.assertFalse(self.queries)
        self.assertEqual(plan["summary"]["cross_source"], 0)
        self.assertTrue(all(op["destination_folder"] == self.roots[0] for op in plan["operations"]))
