"""DirtyTasks migration, section isolation, and additive encoding behavior."""
from contextlib import closing
import copy
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor

from plugin_paths import runtime_path
import sys
sys.path.insert(0, str(runtime_path("DirtyTasks")))
import dirty_tasks as tasks
import dirty_tasks_backup
import dirty_tasks_organization
import dirty_tasks_encoding as encoding
import test_dirty_tasks_encoding as encoding_tests

storage = tasks.settings.storage


def triggers(mode="manual", rule_ids=("rule-1",), backup="manual", schedules=None):
    # Performer details arrived after these triggers were migrated, so they start Manual.
    return {"move": mode, "rename": mode, "tags": mode, "performers": "manual", "backup": backup,
            "encoding": {key: mode for key in rule_ids},
            "schedules": schedules or {}}



class TaskSettingsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        environment = patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": str(self.folder / "shared.sqlite3")})
        environment.start()
        self.addCleanup(environment.stop)

    def test_fresh_folder_and_filename_rules_start_with_all_three_filters(self):
        tasks.settings.migrate()
        settings = tasks.settings.get_section("organization")
        for key in ("moveRules", "renameRules"):
            rule = settings[key][0]
            self.assertTrue(rule["requireVariables"])
            self.assertEqual(rule["condition"]["scene"], {"organized": True, "stash_id_endpoint": {"modifier": "NOT_NULL"}})
        self.assertNotIn("moveRules", tasks.settings.project("organization", {"organization": {"hierarchyLevels": []}}))

    def test_migration_preserves_settings_retires_delete_and_is_idempotent(self):
        organization = dirty_tasks_organization.normalize_settings({"renameEnabled": True})
        organization["approvedStrategyHash"] = dirty_tasks_organization.strategy_hash(organization)
        organization["approvedPlanDigest"] = "old-preview"
        storage.set_plugin_settings("dirtyTidy", organization)
        storage.set_plugin_settings("dirtyCompactor", {"rules": [encoding_tests.rule(), encoding_tests.rule(id="delete", action="delete")], "automationPaused": False})
        tasks.settings.migrate()
        saved = storage.get_plugin_settings("dirtyTasks")
        self.assertEqual(saved["organization"]["approvedStrategyHash"], "", "multi-file naming changes require a new approval")
        self.assertEqual(saved["organization"]["approvedPlanDigest"], "")
        self.assertEqual(len(saved["encoding"]["rules"]), 1)
        self.assertNotIn("automationPaused", saved["encoding"])
        self.assertEqual(saved["execution"], triggers())
        summary = json.loads(storage.get_metadata(tasks.settings.NAMESPACE, "migrated"))
        self.assertEqual(summary["removedDeleteRules"], 1)
        execution = tasks.settings.snapshot("execution")
        tasks.settings.save_section("execution", triggers("identify"), execution["revision"])
        tasks.settings.migrate()
        self.assertFalse(tasks.settings.get_section("encoding")["automationPaused"])
        self.assertEqual(storage.get_plugin_settings("dirtyTidy"), organization, "old data remains available for recovery")

    def test_dismissed_import_summary_stays_hidden(self):
        storage.set_plugin_settings("dirtyCompactor", {"rules": [encoding_tests.rule(id="delete", action="delete")]})
        tasks.settings.migrate()
        dismissed = tasks.settings.dismiss_migration_notice()
        tasks.settings.migrate()
        summary = json.loads(storage.get_metadata(tasks.settings.NAMESPACE, "migrated"))
        self.assertEqual(summary, dismissed)
        self.assertTrue(summary["dismissed"])
        self.assertEqual(summary["removedDeleteRules"], 1, "dismissal keeps the import summary")

    def test_shared_choice_migration_preserves_current_scan_approval_and_disabled_rules(self):
        organization = dirty_tasks_organization.normalize_settings({"automationMode": "scan", "tagUpdateEnabled": True})
        organization["approvedStrategyHash"] = dirty_tasks_organization.strategy_hash(organization)
        values = {"organization": organization, "encoding": {"rules": [encoding_tests.rule(enabled=False)], "automationPaused": True}, "execution": {"automationMode": "scan"}}
        storage.set_plugin_settings("dirtyTasks", values)
        storage.set_metadata(tasks.settings.NAMESPACE, "migrated", "{}")
        tasks.settings.migrate()
        current = storage.get_plugin_settings("dirtyTasks")
        self.assertEqual(current["execution"], triggers("scan"))
        self.assertEqual(current["organization"]["approvedStrategyHash"], organization["approvedStrategyHash"])
        self.assertNotIn("automationMode", current["organization"])
        self.assertNotIn("automationPaused", current["encoding"])
        self.assertNotIn("mode", current["encoding"]["rules"][0])
        self.assertFalse(current["encoding"]["rules"][0]["enabled"])
        self.assertTrue(tasks.settings.get_section("encoding")["automationPaused"])

    def test_retired_generate_trigger_and_listener_choice_read_as_manual(self):
        tasks.settings.migrate()
        saved = storage.get_plugin_settings("dirtyTasks")
        saved["execution"] = {**triggers("scan"), "rename": "generate", "listener": "python",
                              "encoding": {"rule-1": "generate"}}
        storage.set_plugin_settings("dirtyTasks", saved)
        execution = tasks.settings.get_section("execution")
        self.assertEqual((execution["move"], execution["rename"]), ("scan", "manual"))
        self.assertEqual(execution["encoding"], {"rule-1": "manual"})
        self.assertNotIn("listener", execution)
        with self.assertRaisesRegex(ValueError, "Choose Manual, Scan, Identify"):
            tasks.settings.save_section("execution", {**triggers(), "rename": "generate"},
                                        tasks.settings.snapshot("execution")["revision"])

    def test_triggers_are_the_only_persisted_schedule_and_stale_section_flags_cannot_change_it(self):
        tasks.settings.migrate()
        organization = tasks.settings.snapshot("organization")
        tasks.settings.save_section("organization", {"automationMode": "identify"}, organization["revision"])
        encoding_snapshot = tasks.settings.snapshot("encoding")
        tasks.settings.save_section("encoding", {"rules": [encoding_tests.rule()], "automationPaused": False}, encoding_snapshot["revision"])
        self.assertEqual(tasks.settings.get_section("organization")["automationMode"], "manual")
        self.assertTrue(tasks.settings.get_section("encoding")["automationPaused"])
        execution = tasks.settings.snapshot("execution")
        tasks.settings.save_section("execution", triggers("identify"), execution["revision"])
        self.assertEqual(tasks.settings.get_section("organization")["automationMode"], "identify")
        self.assertFalse(tasks.settings.get_section("encoding")["automationPaused"])
        with self.assertRaisesRegex(RuntimeError, "another session"):
            tasks.settings.save_section("execution", triggers("scan"), execution["revision"])
        with self.assertRaisesRegex(ValueError, "Choose"):
            tasks.settings.save_section("execution", triggers("invalid"), execution["revision"] + 1)

    def test_legacy_independent_triggers_are_imported_independently(self):
        storage.set_plugin_settings("dirtyTasks", {
            "organization": {"automationMode": "manual", "tagUpdateEnabled": True, "taggerEndpoint": "https://example.test/graphql"},
            "encoding": {"automationPaused": False, "rules": [encoding_tests.rule(mode="automatic")]},
        })
        tasks.settings.migrate_triggers()
        self.assertEqual(tasks.settings.get_section("execution"), {"move": "manual", "rename": "manual", "tags": "scan", "performers": "manual", "backup": "manual",
                                                                   "encoding": {"rule-1": "scan"}, "schedules": {}})

    def test_simultaneous_first_requests_all_observe_the_migrated_action_triggers(self):
        storage.set_plugin_settings("dirtyTidy", {"automationMode": "scan"})
        def load(_):
            tasks.settings.migrate()
            return tasks.settings.get_section("execution")["move"]
        with ThreadPoolExecutor(max_workers=8) as workers:
            self.assertEqual(list(workers.map(load, range(16))), ["scan"] * 16)

    def test_tags_and_organization_follow_identify_and_recheck_manual_before_queued_work(self):
        tasks.settings.migrate()
        organization = dirty_tasks_organization.normalize_settings({"tagUpdateEnabled": True, "taggerEndpoint": "https://example.test/graphql"})
        organization["approvedStrategyHash"] = dirty_tasks_organization.strategy_hash(organization)
        tasks.settings.save_section("organization", organization, tasks.settings.snapshot("organization")["revision"])
        tasks.settings.save_section("execution", triggers("identify"), tasks.settings.snapshot("execution")["revision"])
        client = unittest.mock.Mock()
        client.call.side_effect = [{"runPluginTask": "100"}, {"runPluginTask": "101"}]
        args = {"mode": "queueAutomation", "automationTrigger": "identify", "sourceJobId": "5", "sourceStartTime": "start"}
        with patch.object(dirty_tasks_organization, "StashClient", return_value=client):
            result = dirty_tasks_organization.run({"args": args})
        self.assertEqual(result["queuedJobIds"], ["100", "101"])
        self.assertEqual([call.args[1]["args"]["automationTrigger"] for call in client.call.call_args_list], ["identify", "identify"])
        tasks.settings.save_section("execution", triggers(), tasks.settings.snapshot("execution")["revision"])
        with patch.object(dirty_tasks_organization, "StashClient", return_value=client), patch.object(dirty_tasks_organization, "update_scene_tags") as update:
            skipped = dirty_tasks_organization.run({"args": {"mode": "updateTags", "automationTrigger": "identify"}})
            self.assertTrue(skipped["skipped"])
            update.assert_not_called()

    def test_scan_moves_and_identify_renames_using_the_same_approved_strategy(self):
        tasks.settings.migrate()
        source = self.folder / "original.mp4"
        source.write_bytes(b"preserve original")
        scene = {"id": "1", "title": "Renamed", "files": [{"id": "7", "path": str(source), "basename": source.name}]}
        class MovingClient:
            def library_snapshot(client, settings):
                return [str(self.folder)], [scene]
            def file_path(client, file_id):
                return scene["files"][0]["path"]
            def move_file(client, operation):
                target = Path(operation["destination_path"])
                target.parent.mkdir(parents=True, exist_ok=True)
                Path(operation["source_path"]).rename(target)
                scene["files"][0].update(path=str(target), basename=target.name)
                return True
        organization = dirty_tasks_organization.normalize_settings({"moveEnabled": True, "renameEnabled": True,
            "hierarchyLevels": ["Organized"], "renamePattern": "{title}"})
        organization["approvedStrategyHash"] = dirty_tasks_organization.strategy_hash(organization)
        tasks.settings.save_section("organization", organization, tasks.settings.snapshot("organization")["revision"])
        schedule = {**triggers(rule_ids=()), "move": "scan", "rename": "identify"}
        tasks.settings.save_section("execution", schedule, tasks.settings.snapshot("execution")["revision"])
        with patch.object(dirty_tasks_organization, "StashClient", return_value=MovingClient()):
            moved = dirty_tasks_organization.run({"args": {"mode": "automation", "automationTrigger": "scan"}})
            self.assertEqual(moved["completed"], 1)
            self.assertTrue((self.folder / "Organized" / "original.mp4").is_file())
            self.assertFalse((self.folder / "Organized" / "Renamed.mp4").exists())
            renamed = dirty_tasks_organization.run({"args": {"mode": "automation", "automationTrigger": "identify"}})
            self.assertEqual(renamed["completed"], 1)
            self.assertEqual((self.folder / "Organized" / "Renamed.mp4").read_bytes(), b"preserve original")
            self.assertEqual(moved["strategy_hash"], renamed["strategy_hash"])
            self.assertEqual(renamed["strategy_hash"], organization["approvedStrategyHash"])
        self.assertEqual(tasks.settings.get_section("execution"), schedule)

    def test_tags_can_run_after_identify_while_file_actions_are_manual(self):
        tasks.settings.migrate()
        tasks.settings.save_section("organization", {"tagUpdateEnabled": True, "taggerEndpoint": "https://example.test/graphql"}, tasks.settings.snapshot("organization")["revision"])
        tasks.settings.save_section("execution", {**triggers(rule_ids=()), "tags": "identify"}, tasks.settings.snapshot("execution")["revision"])
        client = unittest.mock.Mock()
        client.call.return_value = {"runPluginTask": "100"}
        args = {"mode": "queueAutomation", "sourceJobId": "7", "sourceStartTime": "start"}
        with patch.object(dirty_tasks_organization, "StashClient", return_value=client):
            self.assertNotIn("queuedJobId", dirty_tasks_organization.run({"args": {**args, "automationTrigger": "scan"}}))
            result = dirty_tasks_organization.run({"args": {**args, "automationTrigger": "identify"}})
        self.assertEqual(result["queuedJobIds"], ["100"])
        self.assertEqual(client.call.call_args.args[1]["args"]["mode"], "updateTags")

    def test_deferred_organization_preserves_both_job_kinds(self):
        client = unittest.mock.Mock()
        for kind in ("scan", "identify"):
            tasks.reservation.defer_organization({"task": "organization", "mode": "automation", "automationTrigger": kind})
        tasks.reservation.queue_pending(client)
        self.assertEqual([call.args[1]["automationTrigger"] for call in client.queue.call_args_list], ["scan", "identify"])
        tasks.reservation.queue_pending(client)
        self.assertEqual(client.queue.call_count, 2)

    def test_section_saves_do_not_overwrite_other_sections_and_reject_stale_writers(self):
        tasks.settings.migrate()
        organization = tasks.settings.snapshot("organization")
        encoding_snapshot = tasks.settings.snapshot("encoding")
        tasks.settings.save_section("encoding", {"rules": [encoding_tests.rule()], "automationPaused": True}, encoding_snapshot["revision"])
        draft = dirty_tasks_organization.normalize_settings({"renamePattern": "{title}"})
        tasks.settings.save_section("organization", draft, organization["revision"])
        self.assertEqual(len(tasks.settings.get_section("encoding")["rules"]), 1)
        stale = [dict(draft["renameRules"][0], pattern="stale")]
        with self.assertRaisesRegex(RuntimeError, "another session"):
            tasks.settings.save_section("organization", {**draft, "renameRules": stale}, organization["revision"])
        self.assertEqual(tasks.settings.get_section("organization")["renameRules"][0]["pattern"], "{title}")
        self.assertNotIn("renamePattern", tasks.settings.get_section("organization"), "saving stores the filename rules")

    def test_delete_actions_are_rejected_even_when_disabled(self):
        with self.assertRaisesRegex(encoding.PluginError, "action"):
            tasks.settings.save_section("encoding", {"rules": [encoding_tests.rule(action="delete", enabled=False)]}, 0)

    def test_active_old_plugins_and_interrupted_replacement_block_migration(self):
        client = unittest.mock.Mock()
        client.call.return_value = {"plugins": [{"id": "dirtyCompactor", "enabled": True}]}
        with self.assertRaisesRegex(RuntimeError, "Disable"):
            tasks.settings.migrate(client)
        with storage.transaction() as connection:
            connection.execute("CREATE TABLE dirty_compactor_records(kind TEXT,id TEXT,value_json TEXT,revision INTEGER)")
            connection.execute("INSERT INTO dirty_compactor_records VALUES('run','old',?,0)", (json.dumps({"status": "recovery"}),))
        with self.assertRaisesRegex(RuntimeError, "interrupted replacement"):
            tasks.settings.migrate()
        self.assertIsNone(storage.get_metadata(tasks.settings.NAMESPACE, "migrated"))

    def test_pending_review_cannot_delete_an_unrecognized_file(self):
        original = self.folder / "original.mp4"
        original.write_bytes(b"keep")
        with storage.transaction() as connection:
            connection.execute("CREATE TABLE dirty_compactor_records(kind TEXT,id TEXT,value_json TEXT,revision INTEGER)")
            connection.execute("INSERT INTO dirty_compactor_records VALUES('run','old',?,0)",
                               (json.dumps({"status": "awaitingReview", "operations": [{"id": "original", "output": str(original)}]}),))
        with self.assertRaisesRegex(RuntimeError, "Discard"):
            tasks.settings.migrate()
        self.assertEqual(original.read_bytes(), b"keep")

    def test_reservation_survives_workers_and_blocks_organization_until_released(self):
        tasks.reservation.acquire("encoding", "run")
        tasks.reservation.acquire("encoding", "run")
        with self.assertRaisesRegex(RuntimeError, "active"):
            tasks.reservation.acquire("organization", "move")
        tasks.reservation.release("encoding", "another-run")
        with self.assertRaises(RuntimeError):
            tasks.reservation.acquire("organization", "move")
        tasks.reservation.release("encoding", "run")
        tasks.reservation.acquire("organization", "move")
        tasks.reservation.release("organization", "move")
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))

    def test_recovery_is_hidden_without_an_organization_reservation(self):
        client = unittest.mock.Mock()
        self.assertEqual(tasks.reservation.organization_recovery_status(client), {"required": False})
        tasks.reservation.acquire("encoding", "encoding-run")
        self.assertEqual(tasks.reservation.organization_recovery_status(client), {"required": False})
        self.assertFalse(tasks.reservation.recover_organization(client))
        self.assertEqual(json.loads(storage.get_metadata(tasks.reservation.NAMESPACE, "active")), {"kind": "encoding", "owner": "encoding-run"})
        client.call.assert_not_called()

    def test_running_queued_and_stopping_organization_jobs_never_offer_recovery(self):
        tasks.reservation.acquire("organization", "moving")
        saved = storage.get_metadata(tasks.reservation.NAMESPACE, "active")
        client = unittest.mock.Mock()
        for status in ("READY", "RUNNING", "STOPPING"):
            with self.subTest(status=status):
                client.call.return_value = {"jobQueue": [{"id": "7", "status": status, "description": "Running plugin task: DirtyTasks: organization: apply confirmed file organization plan"}]}
                self.assertFalse(tasks.reservation.organization_recovery_status(client)["required"])
                self.assertFalse(tasks.reservation.recover_organization(client))
                self.assertEqual(storage.get_metadata(tasks.reservation.NAMESPACE, "active"), saved)

    def test_abandoned_organization_warns_without_writing_and_recovery_resumes_waiting_work_once(self):
        tasks.settings.migrate()
        tasks.reservation.acquire("organization", "interrupted")
        saved = storage.get_metadata(tasks.reservation.NAMESPACE, "active")
        client = unittest.mock.Mock()
        client.call.return_value = {"jobQueue": []}
        with patch.object(tasks, "StashClient", return_value=client), \
                patch.object(tasks.reservation, "queue_pending") as organization_pending, \
                patch.object(encoding, "queue_pending") as encoding_pending:
            self.assertEqual(tasks.run({"args": {"mode": "organizationRecoveryStatus"}}), {"required": True})
            self.assertEqual(storage.get_metadata(tasks.reservation.NAMESPACE, "active"), saved)
            organization_pending.assert_not_called()
            encoding_pending.assert_not_called()
            self.assertEqual(tasks.run({"args": {"mode": "recoverOrganization"}}), {"recovered": True})
            self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))
            self.assertEqual(tasks.run({"args": {"mode": "organizationRecoveryStatus"}}), {"required": False})
            self.assertEqual(tasks.run({"args": {"mode": "recoverOrganization"}}), {"recovered": False})
            organization_pending.assert_called_once_with(client)
            encoding_pending.assert_called_once_with(client)

    def test_unavailable_queue_cannot_authorize_recovery(self):
        tasks.reservation.acquire("organization", "moving")
        saved = storage.get_metadata(tasks.reservation.NAMESPACE, "active")
        client = unittest.mock.Mock()
        for response in ({}, {"jobQueue": {}}):
            client.call.return_value = response
            with self.assertRaisesRegex(RuntimeError, "Could not check"):
                tasks.reservation.organization_recovery_status(client)
            with self.assertRaisesRegex(RuntimeError, "Could not check"):
                tasks.reservation.recover_organization(client)
        client.call.side_effect = RuntimeError("Stash is unavailable")
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            tasks.reservation.organization_recovery_status(client)
        self.assertEqual(storage.get_metadata(tasks.reservation.NAMESPACE, "active"), saved)

    def test_stash_null_queue_means_no_active_jobs(self):
        tasks.reservation.acquire("organization", "interrupted")
        client = unittest.mock.Mock()
        client.call.return_value = {"jobQueue": None}
        self.assertEqual(tasks.reservation.organization_recovery_status(client), {"required": True})
        self.assertTrue(tasks.reservation.recover_organization(client))

    def test_recovery_cannot_clear_a_reservation_that_changed_during_the_check(self):
        tasks.reservation.acquire("organization", "interrupted")
        client = unittest.mock.Mock()
        def changed_queue(*args):
            tasks.reservation.release("organization", "interrupted")
            tasks.reservation.acquire("encoding", "new-run")
            return {"jobQueue": []}
        client.call.side_effect = changed_queue
        self.assertFalse(tasks.reservation.organization_recovery_status(client)["required"])
        self.assertEqual(json.loads(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))["owner"], "new-run")
        tasks.reservation.release("encoding", "new-run")
        tasks.reservation.acquire("organization", "old")
        expected = storage.get_metadata(tasks.reservation.NAMESPACE, "active")
        def changed_reservation(*args):
            tasks.reservation.release("organization", "old")
            tasks.reservation.acquire("organization", "new")
            return expected
        with patch.object(tasks.reservation, "interrupted_organization", side_effect=changed_reservation):
            self.assertFalse(tasks.reservation.recover_organization(client))
        self.assertEqual(json.loads(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))["owner"], "new")

    def test_organization_queue_failure_does_not_prevent_encoding_automation(self):
        tasks.settings.migrate()
        with patch.object(dirty_tasks_organization, "run", side_effect=RuntimeError("Organization queue failed")), \
                patch.object(encoding, "dispatch", return_value={"queued": True}) as dispatch:
            with self.assertRaisesRegex(RuntimeError, "Organization queue failed"):
                tasks.run({"args": {"mode": "queueAutomation", "automationTrigger": "scan", "sourceJobId": "7", "sourceStartTime": "start"}})
        self.assertEqual(dispatch.call_args.args[1]["jobId"], "7")

    def stranded_run(self, run_id="stranded", status="queued", operations=("completed", "ready")):
        run = {"id": run_id, "status": status, "created": 1793565577.0, "automatic": False,
               "operations": [{"id": f"{run_id}-{index}", "status": value, "sceneId": str(index)}
                              for index, value in enumerate(operations)]}
        encoding.save("run", run)
        tasks.reservation.acquire("encoding", run_id)
        return run

    def organize(self, client):
        messages = []
        reporter = unittest.mock.Mock()
        reporter.info.side_effect = messages.append
        with patch.object(tasks, "StashClient", return_value=client), \
                patch.object(dirty_tasks_organization, "run", return_value={"completed": 0}) as organize, \
                patch.object(tasks.reservation, "queue_pending"), patch.object(encoding, "queue_pending"):
            result = tasks.run({"args": {"task": "organization", "mode": "automation", "automationTrigger": "scan",
                                         "sourceJobId": "20", "sourceStartTime": "start"}}, reporter)
        return result, organize, messages

    def test_an_encoding_run_without_a_stash_task_is_paused_instead_of_blocking_organization(self):
        tasks.settings.migrate()
        run = self.stranded_run(status="running", operations=("completed", "encoding", "ready"))
        partial = self.folder / ".dirty-tasks-stranded-1.tmp"
        partial.write_bytes(b"partial encode")
        run["operations"][1]["output"] = str(partial)
        encoding.save("run", run)
        client = unittest.mock.Mock()
        client.call.return_value = {"jobQueue": None}
        result, organize, messages = self.organize(client)
        self.assertEqual(result, {"completed": 0})
        organize.assert_called_once()
        stored = encoding.get("run", "stranded")
        self.assertEqual([stored["status"]] + [op["status"] for op in stored["operations"]],
                         ["paused", "completed", "ready", "ready"], "finished files stay; the rest can resume")
        self.assertFalse(partial.exists())
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))
        self.assertRegex(messages[0], r"paused the encoding run started \d{4}-\d\d-\d\d \d\d:\d\d")

    def test_live_or_unattached_encoding_work_keeps_the_files_and_organization_says_it_waits(self):
        tasks.settings.migrate()
        busy = {"jobQueue": [{"id": "9", "status": "RUNNING", "description": "Running plugin task: DirtyTasks: encoding: apply rules"}]}
        cases = (("a task is encoding", "busy", "running", ("encoding",), busy),
                 ("a file is being published", "publishing", "running", ("publishing",), {"jobQueue": None}),
                 ("a file waits to be attached", "attaching", "reconciling", ("reconciling",), {"jobQueue": None}),
                 ("Stash cannot be asked", "unknown", "queued", ("ready",), {}))
        for name, run_id, status, operations, queue in cases:
            with self.subTest(name):
                self.stranded_run(run_id, status, operations)
                client = unittest.mock.Mock()
                client.call.return_value = queue
                result, organize, messages = self.organize(client)
                self.assertEqual(result, {"coalesced": True})
                organize.assert_not_called()
                self.assertEqual(encoding.get("run", run_id)["status"], status)
                self.assertEqual(json.loads(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))["owner"], run_id)
                self.assertIn("organization is waiting", messages[-1])
                self.assertTrue(storage.get_metadata(tasks.reservation.NAMESPACE, "pendingOrganization:scan"))
                tasks.reservation.release("encoding", run_id)
        # A file action ("run:action") keeps its own explicit recovery.
        tasks.reservation.acquire("encoding", "done:action")
        client = unittest.mock.Mock()
        client.call.return_value = {"jobQueue": None}
        self.assertEqual(self.organize(client)[0], {"coalesced": True})

    def test_cancel_and_pause_act_at_once_on_a_run_without_a_stash_task(self):
        tasks.settings.migrate()
        client = unittest.mock.Mock()
        client.call.return_value = {"jobQueue": None}
        self.stranded_run("pause-me")
        waiting = {"task": "organization", "mode": "automation", "automationTrigger": "scan"}
        tasks.reservation.defer_organization(waiting)
        self.assertEqual(encoding.pause_run(client, {"id": "pause-me"}), {"requested": True})
        self.assertEqual(encoding.get("run", "pause-me")["status"], "paused")
        self.assertFalse(encoding.records.get("pause", "pause-me")["requested"])
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))
        self.assertEqual(client.queue.call_args.args[1], waiting, "organization that waited starts now")
        self.stranded_run("cancel-me")
        encoding.cancel_run(client, {"id": "cancel-me"})
        stored = encoding.get("run", "cancel-me")
        self.assertEqual([stored["status"]] + [op["status"] for op in stored["operations"]], ["cancelled", "completed", "cancelled"])
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))
        # With its Stash task still queued, a request is left for the worker as before.
        self.stranded_run("queued-task")
        client.call.return_value = {"jobQueue": [{"id": "3", "status": "READY", "description": "DirtyTasks: encoding: apply rules"}]}
        encoding.pause_run(client, {"id": "queued-task"})
        self.assertEqual(encoding.get("run", "queued-task")["status"], "queued")
        self.assertTrue(encoding.records.get("pause", "queued-task")["requested"])


class EncodingFileActionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        environment = patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": str(self.folder / "shared.sqlite3")})
        environment.start()
        self.addCleanup(environment.stop)
        self.client = encoding_tests.FakeClient(self.folder / "original-1.mp4")
        self.client.data = []
        self.record = {"id": "file-actions", "status": "completed", "created": 1, "automatic": False,
                    "rulesDigest": "fixture", "operations": []}
        self.add_scene("1")
        self.persist()

    def add_scene(self, scene_id):
        source, output = (self.folder / (prefix + scene_id + ".mp4") for prefix in ("original-", "encoded-"))
        source.write_bytes(b"original bytes " + scene_id.encode())
        output.write_bytes(b"new " + scene_id.encode())
        op = {"id": scene_id, "sceneId": scene_id, "fileId": "old-" + scene_id, "outputFileId": "new-" + scene_id,
              "status": "completed", "source": str(source), "destination": str(output),
              "identity": encoding.identity(source), "sourceHash": encoding.file_hash(source),
              "outputSize": output.stat().st_size, "outputHash": encoding.file_hash(output), "rule": encoding_tests.rule()}
        self.record["operations"].append(op)
        self.client.data.append({"id": scene_id, "files": [{"id": op["fileId"], "path": str(source)},
                                                          {"id": op["outputFileId"], "path": str(output)}]})
        return op

    def persist(self):
        encoding.save("run", self.record)

    def queue(self, mode="makePrimary", **args):
        return encoding.dispatch(self.client, {"mode": mode, "id": self.record["id"], **args})

    def finish(self, mode="makePrimary", **args):
        self.queue(mode, **args)
        with patch.object(encoding, "queue_pending"), patch.object(encoding.reservation, "queue_pending"):
            return encoding.dispatch(self.client, self.client.jobs[-1])

    def test_primary_checks_live_state_and_processes_every_page(self):
        for number in range(2, 29):
            self.add_scene(str(number))
        self.persist()
        self.client.set_primary("2", "new-2")
        with patch.object(self.client, "set_primary", wraps=self.client.set_primary) as change:
            result = self.finish(page=2)
        self.assertEqual(result["fileAction"]["changed"], 27)
        self.assertEqual(result["fileAction"]["skipped"], 1)
        self.assertEqual(change.call_count, 27)
        self.assertTrue(all(scene["files"][0]["id"].startswith("new-") for scene in self.client.data))
        self.assertTrue(Path(self.record["operations"][0]["source"]).exists())
        self.assertFalse(encoding.get_run(self.client, {"id": self.record["id"], "page": 2})["fileActions"]["makePrimary"])
        with self.assertRaisesRegex(encoding.PluginError, "No eligible files"):
            self.queue()

    def test_multiple_outputs_prefer_current_primarys_replacement(self):
        second = self.add_scene("2")
        second["sceneId"] = "1"
        self.client.data[0]["files"].extend(self.client.data.pop()["files"])
        self.client.set_primary("1", "old-2")
        self.persist()
        self.finish()
        self.assertEqual(self.client.scene("1")["files"][0]["id"], "new-2")
        with self.assertRaisesRegex(encoding.PluginError, "No eligible files"):
            self.queue()

    def test_delete_promotes_originals_primary_and_is_idempotent(self):
        result = self.finish("deleteOriginals", confirmed=True)
        self.assertEqual(result["fileAction"]["changed"], 1)
        self.assertEqual(self.client.scene("1")["files"][0]["id"], "new-1")
        self.assertFalse(Path(self.record["operations"][0]["source"]).exists())
        self.assertTrue(Path(self.record["operations"][0]["destination"]).exists())
        self.assertEqual(encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"],
                         {"makePrimary": False, "deleteOriginals": False})
        with self.assertRaisesRegex(encoding.PluginError, "No eligible files"):
            self.queue("deleteOriginals", confirmed=True)
        self.assertEqual(self.client.deleted, ["old-1"])

    def test_delete_uses_file_ids_after_organization_renames(self):
        for file in self.client.data[0]["files"]:
            destination = self.folder / (file["id"] + "-renamed.mp4")
            Path(file["path"]).rename(destination)
            file["path"] = str(destination)
        self.assertEqual(self.finish("deleteOriginals", confirmed=True)["fileAction"]["changed"], 1)

    def test_delete_retains_changed_shared_or_missing_replacements_and_continues(self):
        for number in range(2, 7):
            self.add_scene(str(number))
        self.persist()
        Path(self.record["operations"][0]["destination"]).write_bytes(b"bad 1")  # same length; hash must catch this
        Path(self.record["operations"][1]["source"]).write_bytes(b"changed")
        self.client.data[2]["files"].pop()
        self.client.data.append({"id": "shared", "files": [self.client.data[3]["files"][0].copy()]})
        Path(self.record["operations"][4]["destination"]).unlink()
        result = self.finish("deleteOriginals", confirmed=True)
        self.assertEqual(result["fileAction"]["changed"], 1)
        self.assertEqual(self.client.deleted, ["old-6"])
        self.assertTrue(all(Path(op["source"]).exists() for op in self.record["operations"][:5]))
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))

    def test_delete_only_completed_originals_preserves_other_files_and_metadata(self):
        failed = self.add_scene("2")
        failed["status"] = "failed"
        self.client.data[0]["title"] = "Keep title"
        unrelated = self.folder / "unrelated.mp4"
        unrelated.write_bytes(b"unrelated")
        self.client.data[0]["files"].append({"id": "unrelated", "path": str(unrelated)})
        self.persist()
        self.finish("deleteOriginals", confirmed=True)
        self.assertEqual(self.client.deleted, ["old-1"])
        self.assertEqual(self.client.scene("1")["title"], "Keep title")
        self.assertTrue(unrelated.exists())
        self.assertTrue(Path(failed["source"]).exists())

    def test_delete_keeps_unrelated_primary_and_deletes_multiple_originals(self):
        second = self.add_scene("2")
        second["sceneId"] = "1"
        self.client.data[0]["files"].extend(self.client.data.pop()["files"])
        self.client.set_primary("1", "new-2")
        self.persist()
        self.assertEqual(self.finish("deleteOriginals", confirmed=True)["fileAction"]["changed"], 2)
        self.assertEqual(self.client.scene("1")["files"][0]["id"], "new-2")
        self.assertEqual(len(self.client.scene("1")["files"]), 2)

    def test_confirmation_finished_run_and_shared_reservation_are_required(self):
        with self.assertRaisesRegex(encoding.PluginError, "Confirm"):
            self.queue("deleteOriginals")
        self.record["status"] = "paused"
        self.persist()
        with self.assertRaisesRegex(encoding.PluginError, "Finish or cancel"):
            self.queue()
        self.record["status"] = "cancelled"
        self.persist()
        tasks.reservation.acquire("organization", "other-task")
        with self.assertRaisesRegex(RuntimeError, "Another file task"):
            self.queue()

    def test_recovery_checks_queue_and_stale_workers_cannot_replay(self):
        self.queue()
        old = self.client.jobs[-1]
        with self.assertRaisesRegex(encoding.PluginError, "still active"):
            self.queue()
        with patch.object(encoding, "tasks_active", return_value=True):
            with self.assertRaisesRegex(encoding.PluginError, "still active"):
                self.queue(retry=True)
        self.queue(retry=True)
        latest = self.client.jobs[-1]
        self.assertNotEqual(latest["actionId"], old["actionId"])
        encoding.dispatch(self.client, old)
        self.assertEqual(self.client.scene("1")["files"][0]["id"], "old-1")
        with patch.object(encoding, "queue_pending"), patch.object(encoding.reservation, "queue_pending"):
            result = encoding.dispatch(self.client, latest)
        self.assertEqual(result["fileAction"]["changed"], 1)

    def test_queue_failure_releases_only_its_own_reservation(self):
        with patch.object(self.client, "queue", side_effect=RuntimeError("offline")):
            with self.assertRaisesRegex(RuntimeError, "offline"):
                self.queue()
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))
        self.assertEqual(encoding.get("run", self.record["id"])["fileAction"]["status"], "failed")

    def test_recovery_needs_a_valid_queue_answer_and_clears_completed_reservations(self):
        self.queue()
        with patch.object(self.client, "call", return_value={}):
            with self.assertRaisesRegex(encoding.PluginError, "Could not check"):
                self.queue(retry=True)
        stored = encoding.get("run", self.record["id"])
        stored["fileAction"]["status"] = "completed"
        encoding.save("run", stored)
        self.queue()
        self.assertNotEqual(self.client.jobs[-1]["actionId"], stored["fileAction"]["id"])

    def test_stash_mutations_use_only_recorded_ids_and_verify_responses(self):
        client = encoding.Client({})
        with patch.object(client, "call", return_value={"sceneUpdate": {"files": [{"id": "new-1"}]}}) as call:
            client.set_primary("1", "new-1")
            self.assertEqual(call.call_args.args[1], {"input": {"id": "1", "primary_file_id": "new-1"}})
        with patch.object(client, "call", return_value={"sceneUpdate": {"files": [{"id": "old-1"}]}}):
            with self.assertRaises(encoding.PluginError):
                client.set_primary("1", "new-1")
        with patch.object(client, "call", return_value={"deleteFiles": True}) as call:
            client.delete_file("old-1")
            self.assertEqual(call.call_args.args[1], {"ids": ["old-1"]})
        with patch.object(client, "call", return_value={"deleteFiles": False}):
            with self.assertRaises(encoding.PluginError):
                client.delete_file("old-1")

    def test_availability_uses_live_files_without_rereading_whole_media(self):
        availability = lambda: encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"]
        with patch.object(encoding, "file_hash", side_effect=AssertionError("Polling must not hash media")):
            self.assertEqual(availability(), {"makePrimary": True, "deleteOriginals": True})
            self.client.set_primary("1", "new-1")
            self.assertEqual(availability(), {"makePrimary": False, "deleteOriginals": True})
            self.client.set_primary("1", "old-1")
            Path(self.record["operations"][0]["destination"]).unlink()
            self.assertEqual(availability(), {"makePrimary": False, "deleteOriginals": False})

    def test_availability_rejects_shared_changed_and_missing_originals_and_failed_lookups(self):
        availability = lambda: encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"]
        self.client.data.append({"id": "other", "files": [self.client.data[0]["files"][0].copy()]})
        self.assertEqual(availability(), {"makePrimary": True, "deleteOriginals": False})
        self.client.data.pop()
        Path(self.record["operations"][0]["source"]).write_bytes(b"changed size")
        self.assertFalse(availability()["deleteOriginals"])
        self.client.data[0]["files"].pop(0)
        self.assertFalse(availability()["deleteOriginals"])
        with patch.object(self.client, "file_action_scenes", side_effect=RuntimeError("offline")):
            unavailable = availability()
        self.assertFalse(unavailable["makePrimary"])
        self.assertFalse(unavailable["deleteOriginals"])
        self.assertIn("Could not check", unavailable["error"])

    def test_known_invalid_contents_disable_actions_until_the_file_changes(self):
        output = Path(self.record["operations"][0]["destination"])
        output.write_bytes(b"bad 1")
        result = self.finish("deleteOriginals", confirmed=True)
        self.assertEqual(result["fileAction"]["changed"], 0)
        self.assertEqual(encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"],
                         {"makePrimary": False, "deleteOriginals": False})
        output.write_bytes(b"new 1")
        self.assertTrue(encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"]["deleteOriginals"])
        self.assertEqual(self.finish("deleteOriginals", confirmed=True)["fileAction"]["changed"], 1)

    def test_a_valid_alternate_remains_available_when_the_preferred_output_is_missing(self):
        second = self.add_scene("2")
        second["sceneId"] = "1"
        self.client.data[0]["files"].extend(self.client.data.pop()["files"])
        Path(self.record["operations"][0]["destination"]).unlink()
        self.persist()
        self.assertTrue(encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"]["makePrimary"])
        self.assertEqual(self.finish()["fileAction"]["changed"], 1)
        self.assertEqual(self.client.scene("1")["files"][0]["id"], "new-2")

    def test_invalid_original_contents_disable_deletion_without_disabling_primary(self):
        source = Path(self.record["operations"][0]["source"])
        source.write_bytes(b"changed  bytes 1")
        self.assertEqual(source.stat().st_size, self.record["operations"][0]["identity"]["size"])
        self.assertEqual(self.finish("deleteOriginals", confirmed=True)["fileAction"]["changed"], 0)
        self.assertEqual(encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"],
                         {"makePrimary": True, "deleteOriginals": False})

    def test_availability_scene_queries_are_bounded(self):
        client = encoding.Client({})
        def call(_query, variables):
            return {"findScenes": {"scenes": [{"id": scene_id, "files": []} for scene_id in variables["ids"]]}}
        with patch.object(client, "call", side_effect=call) as calls:
            scenes = list(client.file_action_scenes([str(number) for number in range(205)]))
        self.assertEqual(len(scenes), 205)
        self.assertEqual([len(call.args[1]["ids"]) for call in calls.call_args_list], [100, 100, 5])
        self.assertEqual([scene["id"] for scene in scenes], [str(number) for number in range(205)])

    def test_a_temporary_read_failure_does_not_mark_original_contents_invalid(self):
        source = Path(self.record["operations"][0]["source"])
        file_hash = encoding.file_hash
        def read(path, *args, **kwargs):
            if Path(path) == source:
                raise PermissionError("Temporary read failure")
            return file_hash(path, *args, **kwargs)
        with patch.object(encoding, "file_hash", side_effect=read):
            self.assertEqual(self.finish("deleteOriginals", confirmed=True)["fileAction"]["changed"], 0)
        self.assertTrue(encoding.get_run(self.client, {"id": self.record["id"]})["fileActions"]["deleteOriginals"])


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg tools required")
class AdditionalEncodingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        encoding_tests.EncodingPipelineTests.setUpClass()

    @classmethod
    def tearDownClass(cls):
        encoding_tests.EncodingPipelineTests.tearDownClass()

    def setUp(self):
        self.case = encoding_tests.EncodingPipelineTests()
        self.case.setUp()
        self.addCleanup(self.case.tearDown)

    def finish(self, run):
        while run["status"] not in encoding.TERMINAL:
            self.assertNotEqual(run["status"], "recovery", run)
            run = encoding.finalize(self.case.client, run["id"]) if run["status"] == "reconciling" else encoding.worker(self.case.client, run["id"])
        return run

    def test_both_files_stay_attached_and_repeated_runs_skip_original_and_generated_output(self):
        run = self.finish(self.case.start())
        self.assertEqual(run["status"], "completed")
        scene = self.case.client.scene("1")
        self.assertEqual(len(scene["files"]), 2)
        self.assertEqual(scene["files"][0]["id"], "7")
        self.assertEqual(self.case.source.read_bytes(), self.case.original)
        output = Path(run["operations"][0]["destination"])
        self.assertTrue(output.is_file())
        public = encoding.public_record(run)
        self.assertEqual(public["actualSavings"], 0)
        self.assertEqual(public["addedBytes"], output.stat().st_size)
        self.assertEqual(public["originalBytes"], len(self.case.original))
        listed = encoding.list_runs(self.case.client, {})[0]
        self.assertEqual((listed["originalBytes"], listed["counts"]), (len(self.case.original), {"completed": 1}))
        self.case.set_rules([encoding_tests.rule(id="recreated-rule", trigger="identify")])
        again = self.case.preview()
        self.assertTrue(all(op["status"] == "unchanged" for op in again["operations"]), again)
        self.assertEqual(len(list(self.case.folder.glob("*.mp4"))), 2)

    def test_attachment_retry_reuses_exact_encoded_bytes_and_is_idempotent(self):
        run = self.case.start()
        output = Path(run["operations"][0]["destination"])
        content = output.read_bytes()
        with patch.object(self.case.client, "attach", side_effect=RuntimeError("scan delayed")):
            run = encoding.finalize(self.case.client, run["id"])
        self.assertEqual(run["status"], "recovery")
        encoding.recover(self.case.client, run)
        with patch.object(encoding, "encode", side_effect=AssertionError("must not reencode")):
            run = self.finish(encoding.get("run", run["id"]))
        self.assertEqual(output.read_bytes(), content)
        self.assertEqual(len(self.case.client.scene("1")["files"]), 2)
        encoding.finalize(self.case.client, run["id"])
        self.assertEqual(len(self.case.client.scene("1")["files"]), 2)

    def test_multiple_originals_can_finish_after_new_associations_are_added(self):
        second = self.case.folder / "second.mp4"
        shutil.copyfile(self.case.source, second)
        self.case.client.data[0]["files"].append({"id": "8", "path": str(second)})
        run = self.finish(self.case.start())
        self.assertEqual(len(self.case.client.scene("1")["files"]), 4)
        self.assertEqual(second.read_bytes(), self.case.original)
        self.assertEqual([op["status"] for op in run["operations"]], ["completed", "completed"])

    def test_occupied_output_is_not_overwritten_and_cancellation_releases_the_reservation(self):
        preview = self.case.preview()
        destination = Path(preview["operations"][0]["destination"])
        destination.write_bytes(b"unrelated")
        result = encoding.start_run(self.case.client, preview, {})
        run = encoding.worker(self.case.client, result["id"])
        self.assertEqual(destination.read_bytes(), b"unrelated")
        self.assertEqual(run["status"], "recovery")
        encoding.cancel_run(self.case.client, {"id": run["id"]})
        self.assertEqual(encoding.get("run", run["id"])["status"], "cancelled")
        self.assertIsNone(storage.get_metadata(tasks.reservation.NAMESPACE, "active"))
        self.assertEqual(destination.read_bytes(), b"unrelated")

    def test_organization_renames_multiple_versions_to_distinct_names(self):
        run = self.finish(self.case.start())
        scene = self.case.client.scene("1")
        plan = dirty_tasks_organization.build_plan([str(self.case.folder)], [scene], {"moveEnabled": False, "renameEnabled": True, "renamePattern": "{title}"})
        self.assertEqual(plan["summary"]["blocked"], 0)
        self.assertEqual(len({op["destination_path"] for op in plan["operations"]}), 2)
        # A template keeping the current basename must not append the variant
        # again at every Scan. Tiny filename limits still include a stable ID.
        for file in scene["files"]:
            file["id"] = "12345678901234567890" + file["id"]
        plan = dirty_tasks_organization.build_plan([str(self.case.folder)], [scene], {"moveEnabled": False, "renameEnabled": True, "renamePattern": "{original_name}", "maxFilenameLength": 16})
        for op, file in zip(plan["operations"], scene["files"]):
            self.assertLessEqual(len(op["destination_basename"]), 16)
            Path(file["path"]).rename(op["destination_path"])
            file["path"] = op["destination_path"]
        again = dirty_tasks_organization.build_plan([str(self.case.folder)], [scene], plan["settings"])
        self.assertTrue(all(op["status"] == "unchanged" for op in again["operations"]), again)

    def test_automatic_encoding_is_deferred_while_organization_owns_file_work(self):
        self.case.set_rules([encoding_tests.rule(mode="automatic")])
        tasks.reservation.acquire("organization", "moving")
        result = encoding.handle_automatic_trigger(self.case.client, {"mode": "pendingAutomatic", "trigger": "scan"})
        self.assertTrue(result["coalesced"])
        self.assertFalse(self.case.client.jobs)
        tasks.reservation.release("organization", "moving")
        encoding.queue_pending(self.case.client)
        self.assertEqual(self.case.client.jobs[-1]["trigger"], "scan")
        self.assertIsNone(encoding.records.get("control", "pending:scan")["trigger"])

    def test_winning_rule_trigger_does_not_fall_through_to_later_rules(self):
        self.case.set_rules([encoding_tests.rule(trigger="manual"), encoding_tests.rule(id="second", trigger="scan")])
        with patch.object(encoding, "probe", side_effect=AssertionError("a manual winner must not probe automatically")):
            automatic = self.case.preview(automatic=True)
        self.assertEqual(len(automatic["operations"]), 1)
        self.assertEqual(automatic["operations"][0]["status"], "manual")
        self.assertEqual(automatic["operations"][0]["rule"]["id"], "rule-1")
        manual = self.case.preview()
        self.assertEqual(manual["operations"][0]["status"], "ready")
        self.assertEqual(manual["operations"][0]["rule"]["id"], "rule-1")

    def test_deferred_encoding_preserves_scan_and_identify_work(self):
        self.case.set_rules([encoding_tests.rule(trigger="scan"), encoding_tests.rule(id="second", trigger="identify")])
        tasks.reservation.acquire("organization", "moving")
        for kind in ("scan", "identify"):
            result = encoding.handle_automatic_trigger(self.case.client, {"mode": "pendingAutomatic", "trigger": kind, "automationTrigger": kind})
            self.assertTrue(result["coalesced"])
        tasks.reservation.release("organization", "moving")
        encoding.queue_pending(self.case.client)
        self.assertEqual([job["automationTrigger"] for job in self.case.client.jobs], ["scan", "identify"])
        encoding.queue_pending(self.case.client)
        self.assertEqual(len(self.case.client.jobs), 2)

    def test_encoding_rule_identify_trigger_and_pending_work_recheck(self):
        values = storage.get_plugin_settings("dirtyTasks")
        values["execution"] = triggers("identify")
        storage.set_plugin_settings("dirtyTasks", values)
        args = {"mode": "startAutomaticRun", "automationTrigger": "identify", "jobId": "7", "startTime": "start"}
        encoding.handle_automatic_trigger(self.case.client, args)
        self.assertEqual(self.case.client.jobs[-1]["automationTrigger"], "identify")
        self.assertTrue(encoding.handle_automatic_trigger(self.case.client, args)["duplicate"])
        values["execution"] = triggers()
        storage.set_plugin_settings("dirtyTasks", values)
        with patch.object(encoding, "build_preview", side_effect=AssertionError("must not plan")):
            self.assertTrue(encoding.handle_automatic_trigger(self.case.client, self.case.client.jobs[-1])["paused"])


class BackupTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.dirty = self.root / "plugins" / "dirtyPlugins" / "dirty_plugins.sqlite3"
        environment = patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": str(self.dirty)})
        environment.start()
        self.addCleanup(environment.stop)
        storage.set_plugin_settings("dirtyRank", {"pool": "kept"})
        self.database = self.root / "stash-go.sqlite"
        # An open writer with checkpoints off keeps the newest rows only in the WAL.
        self.writer = dirty_tasks_backup.sqlite3.connect(self.database)
        self.addCleanup(self.writer.close)
        self.writer.execute("PRAGMA journal_mode=WAL")
        self.writer.execute("PRAGMA wal_autocheckpoint=0")
        self.writer.execute("CREATE TABLE scenes(title TEXT)")
        self.writer.execute("INSERT INTO scenes VALUES ('only in the WAL')")
        self.writer.commit()
        (self.root / "blobs" / "ab" / "cd").mkdir(parents=True)
        (self.root / "blobs" / "ab" / "cd" / "abcd1234").write_bytes(b"cover")
        (self.root / "scrapers" / "custom" / "__pycache__").mkdir(parents=True)
        (self.root / "scrapers" / "custom" / "custom.yml").write_text("name: Custom", encoding="utf-8")
        (self.root / "scrapers" / "custom" / "__pycache__" / "custom.cpython-39.pyc").write_bytes(b"cache")
        (self.root / "config.yml").write_text("database: stash-go.sqlite", encoding="utf-8")
        (self.root / "custom.css").write_text("body{}", encoding="utf-8")

    def client(self, **general):
        values = {"databasePath": str(self.database), "backupDirectoryPath": "", "blobsPath": str(self.root / "blobs"),
                  "blobsStorage": "FILESYSTEM", "configFilePath": str(self.root / "config.yml"),
                  "scrapersPath": str(self.root / "scrapers"), **general}

        class Client:
            def call(self, query, variables=None):
                return {"configuration": {"general": values}, "version": {"version": "v0.32.0"}}
        return Client()

    def read(self, archive, name):
        target = self.root / "restored" / name
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(archive.read(name))
        return target

    def test_one_zip_holds_both_databases_blobs_configuration_and_scrapers(self):
        progress = []
        reporter = tasks.protocol.Reporter()
        reporter.progress = progress.append
        result = dirty_tasks_backup.run(self.client(), reporter)
        path = Path(result["path"])
        self.assertEqual(path.parent, self.root, "Stash's default backup folder is the database's folder")
        self.assertEqual([item.name for item in self.root.iterdir() if "dirty-backup" in item.name], [path.name])
        with dirty_tasks_backup.zipfile.ZipFile(path) as archive:
            self.assertEqual(sorted(archive.namelist()), [
                "backup.json", "blobs/ab/cd/abcd1234", "config.yml", "custom.css", "dirty_plugins.sqlite3",
                "scrapers/custom/custom.yml", "stash-go.sqlite"])
            self.assertEqual(archive.read("blobs/ab/cd/abcd1234"), b"cover")
            with closing(dirty_tasks_backup.sqlite3.connect(self.read(archive, "stash-go.sqlite"))) as copy:
                self.assertEqual(copy.execute("SELECT title FROM scenes").fetchall(), [("only in the WAL",)])
            restored = self.read(archive, "dirty_plugins.sqlite3")
            self.assertEqual(storage.get_plugin_settings("dirtyRank", path=restored), {"pool": "kept"})
            manifest = json.loads(archive.read("backup.json"))
        self.assertEqual(manifest["restoreTo"]["stash-go.sqlite"], str(self.database))
        self.assertEqual(manifest["restoreTo"]["dirty_plugins.sqlite3"], str(self.dirty.resolve()))
        self.assertEqual(progress[-1], 1.0)

    def test_backups_leave_out_saved_secrets(self):
        secret = "saved-key-0123456789abcdef"
        storage.set_metadata("dirtyTasks.secrets", "apiKey", secret)
        result = dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        with dirty_tasks_backup.zipfile.ZipFile(result["path"]) as archive:
            self.assertNotIn(secret.encode(), archive.read("dirty_plugins.sqlite3"))
            restored = self.read(archive, "dirty_plugins.sqlite3")
        self.assertIsNone(storage.get_metadata("dirtyTasks.secrets", "apiKey", path=restored))
        self.assertEqual(storage.get_plugin_settings("dirtyRank", path=restored), {"pool": "kept"})
        self.assertEqual(storage.get_metadata("dirtyTasks.secrets", "apiKey"), secret,
                         "the live database keeps it")

    def test_database_blob_storage_and_a_chosen_backup_folder(self):
        folder = self.root / "backups"
        result = dirty_tasks_backup.run(self.client(blobsStorage="DATABASE", backupDirectoryPath=str(folder)), tasks.protocol.Reporter())
        self.assertEqual(Path(result["path"]).parent, folder)
        with dirty_tasks_backup.zipfile.ZipFile(result["path"]) as archive:
            self.assertFalse([name for name in archive.namelist() if name.startswith("blobs/")])

    def test_a_failed_backup_leaves_no_partial_zip_or_copies(self):
        with patch.object(dirty_tasks_backup.zipfile.ZipFile, "write", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        self.assertFalse([item.name for item in self.root.iterdir() if "dirty-backup" in item.name])

    def test_the_stash_task_dispatches_to_the_backup(self):
        with patch.object(tasks, "StashClient", return_value=self.client()), \
                patch.object(tasks.settings, "migrate"):
            result = tasks.run({"args": {"task": "backup"}})
        self.assertTrue(Path(result["path"]).is_file())

    def save_backup(self, **changes):
        values = {**tasks.settings.get_section("backup"), **changes}
        tasks.settings.save_section("backup", values, tasks.settings.snapshot("backup")["revision"])

    def test_chosen_parts_folder_and_retention(self):
        folder = self.root / "kept"
        folder.mkdir()
        for stamp in ("20260101_000000", "20260102_000000", "20260103_000000"):
            (folder / ("dirty-backup-" + stamp + ".zip")).write_bytes(b"old")
        (folder / "dirty-backup-notes.zip").write_bytes(b"not a backup")
        (folder / "stash-go.sqlite.85.20260101_000000").write_bytes(b"native backup")
        self.save_backup(folder=str(folder), keep=2, blobs=False, scrapers=False, configuration=False, dirtyPlugins=False)
        result = dirty_tasks_backup.run(self.client(backupDirectoryPath=str(self.root / "ignored")), tasks.protocol.Reporter())
        self.assertEqual(Path(result["path"]).parent, folder, "the chosen folder wins over Stash's backup folder")
        with dirty_tasks_backup.zipfile.ZipFile(result["path"]) as archive:
            self.assertEqual(sorted(archive.namelist()), ["backup.json", "stash-go.sqlite"])
        self.assertEqual(result["removed"], 2)
        self.assertEqual(sorted(item.name for item in folder.iterdir()), sorted([
            Path(result["path"]).name, "dirty-backup-20260103_000000.zip", "dirty-backup-notes.zip",
            "stash-go.sqlite.85.20260101_000000"]), "only the oldest DirtyTasks backups are removed")
        self.assertEqual(dirty_tasks_backup.status()["success"]["path"], result["path"])

    def test_a_backup_folder_inside_a_backed_up_folder_leaves_out_earlier_backups(self):
        folder = self.root / "scrapers" / "backups"
        (folder / ".dirty-backup-left").mkdir(parents=True)
        (folder / ".dirty-backup-left" / "stash-go.sqlite").write_bytes(b"copy left by a crash")
        (folder / "dirty-backup-20260101_000000.zip.partial").write_bytes(b"unfinished")
        (folder / "notes.txt").write_text("kept", encoding="utf-8")
        self.save_backup(folder=str(folder), keep=5, blobs=False, configuration=False, dirtyPlugins=False)
        first = dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        later = dirty_tasks_backup.datetime(2030, 1, 1)
        with patch.object(dirty_tasks_backup, "datetime") as clock:
            clock.now.return_value = later
            second = dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        self.assertTrue(Path(first["path"]).is_file())
        with dirty_tasks_backup.zipfile.ZipFile(second["path"]) as archive:
            self.assertEqual(sorted(archive.namelist()), [
                "backup.json", "scrapers/backups/notes.txt", "scrapers/custom/custom.yml", "stash-go.sqlite"])

    def test_a_backup_folder_inside_a_backed_up_folder_leaves_out_earlier_backups(self):
        folder = self.root / "scrapers" / "backups"
        (folder / ".dirty-backup-left").mkdir(parents=True)
        (folder / ".dirty-backup-left" / "stash-go.sqlite").write_bytes(b"copy left by a crash")
        (folder / "dirty-backup-20260101_000000.zip.partial").write_bytes(b"unfinished")
        (folder / "notes.txt").write_text("kept", encoding="utf-8")
        self.save_backup(folder=str(folder), keep=5, blobs=False, configuration=False, dirtyPlugins=False)
        first = dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        later = dirty_tasks_backup.datetime(2030, 1, 1)
        with patch.object(dirty_tasks_backup, "datetime") as clock:
            clock.now.return_value = later
            second = dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        self.assertTrue(Path(first["path"]).is_file())
        with dirty_tasks_backup.zipfile.ZipFile(second["path"]) as archive:
            self.assertEqual(sorted(archive.namelist()), [
                "backup.json", "scrapers/backups/notes.txt", "scrapers/custom/custom.yml", "stash-go.sqlite"])

    def test_invalid_backup_settings_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "full backup folder"):
            self.save_backup(folder="relative/folder")
        with self.assertRaisesRegex(ValueError, "Keep between"):
            self.save_backup(keep=-1)

    def test_a_failure_is_recorded_until_the_next_success(self):
        with self.assertRaises(RuntimeError):
            dirty_tasks_backup.run(self.client(databasePath=str(self.root / "missing.sqlite")), tasks.protocol.Reporter())
        self.assertIn("database file was not found", dirty_tasks_backup.status()["failure"]["error"])
        dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter())
        self.assertNotIn("failure", dirty_tasks_backup.status())

    def test_queued_automatic_backups_recheck_their_trigger_and_scans_queue_once(self):
        execution = tasks.settings.snapshot("execution")
        tasks.settings.save_section("execution", triggers(rule_ids=(), backup="scan"), execution["revision"])
        client = unittest.mock.Mock()
        client.queue.return_value = "42"
        first = dirty_tasks_backup.queue_automation(client, tasks.protocol.Reporter(), "scan", "5", "start")
        again = dirty_tasks_backup.queue_automation(client, tasks.protocol.Reporter(), "scan", "5", "start")
        self.assertEqual((first, again["reason"]), ({"queuedJobId": "42"}, "duplicate"))
        self.assertEqual(client.queue.call_args.args[1], {"task": "backup", "automationTrigger": "scan"})
        self.assertTrue(dirty_tasks_backup.queue_automation(client, tasks.protocol.Reporter(), "identify", "6", "start")["skipped"])
        tasks.settings.save_section("execution", triggers(rule_ids=()), tasks.settings.snapshot("execution")["revision"])
        self.assertTrue(dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter(), {"automationTrigger": "scan"})["skipped"])
        self.assertTrue(Path(dirty_tasks_backup.run(self.client(), tasks.protocol.Reporter(), {})["path"]).is_file(),
                        "manual backups need no trigger")


class ScheduleTests(unittest.TestCase):
    """Slots are computed in local time; 2026-11-09 is a Monday."""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        environment = patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": str(Path(temporary.name) / "shared.sqlite3")})
        environment.start()
        self.addCleanup(environment.stop)
        tasks.settings.migrate()
        self.queued = []

    @staticmethod
    def at(day, hour, minute=0):
        return tasks.schedule.datetime(2026, 11, day, hour, minute).timestamp()

    def save(self, **changes):
        values = {**triggers(rule_ids=()), **changes}
        tasks.settings.save_section("execution", values, tasks.settings.snapshot("execution")["revision"])

    def queue(self, client, reporter, group, keys, slot):
        self.queued.append((group, keys, slot))

    def check(self, now):
        return tasks.schedule.check(None, tasks.protocol.Reporter(), self.queue, now)

    def test_slots_follow_time_and_weekdays(self):
        weekdays = {"time": "03:30", "days": [0, 1, 2, 3, 4]}
        saturday_noon = self.at(14, 12)
        self.assertEqual(tasks.schedule.latest_slot(weekdays, saturday_noon), self.at(13, 3, 30))
        self.assertEqual(tasks.schedule.next_slot(weekdays, saturday_noon), self.at(16, 3, 30))
        self.assertEqual(tasks.schedule.latest_slot({"time": "12:00", "days": [5]}, saturday_noon), saturday_noon)

    def test_a_slot_runs_once_on_time_and_a_new_schedule_never_runs_its_past_slot(self):
        self.save(backup="schedule", schedules={"backup": {"time": "03:00", "days": list(range(7))}})
        result = self.check(self.at(10, 12))
        self.assertEqual((result["queued"], result["missed"], self.queued), ([], [], []))
        self.assertEqual(result["next"], self.at(11, 3))
        self.assertEqual(self.check(self.at(11, 3, 2))["queued"], ["backup"])
        self.assertEqual(self.check(self.at(11, 3, 3))["queued"], [], "another tab finds the slot handled")
        self.assertEqual(self.queued, [("backup", ["backup"], self.at(11, 3))])

    def test_missed_slots_wait_for_an_answer_and_only_the_latest_is_offered(self):
        self.save(move="schedule", backup="schedule", schedules={
            "backup": {"time": "03:00", "days": list(range(7))}, "move": {"time": "04:00", "days": list(range(7))}})
        self.check(self.at(10, 12))
        result = self.check(self.at(13, 9))
        self.assertEqual(self.queued, [], "slots long past do not run by themselves")
        self.assertEqual([(item["key"], item["slot"]) for item in result["missed"]],
                         [("move", self.at(13, 4)), ("backup", self.at(13, 3))])
        answer = tasks.schedule.resolve(None, tasks.protocol.Reporter(), self.queue, [
            {"key": "backup", "slot": self.at(13, 3), "run": True}, {"key": "move", "slot": self.at(13, 4), "run": False}])
        self.assertEqual((answer["queued"], answer["skipped"]), (["backup"], ["move"]))
        self.assertEqual(self.check(self.at(13, 9, 5))["missed"], [])
        tasks.schedule.resolve(None, tasks.protocol.Reporter(), self.queue, [{"key": "backup", "slot": self.at(13, 3), "run": True}])
        self.assertEqual(len(self.queued), 1, "an answer from a second tab finds the slot handled")

    def test_changing_a_schedule_starts_it_afresh_and_a_failed_queue_retries(self):
        self.save(backup="schedule", schedules={"backup": {"time": "03:00", "days": list(range(7))}})
        self.check(self.at(10, 2))
        self.save(backup="schedule", schedules={"backup": {"time": "01:00", "days": list(range(7))}})
        self.assertEqual(self.check(self.at(10, 2, 30))["missed"], [], "the changed schedule starts now")

        def failing(*_args):
            raise RuntimeError("Stash unavailable")
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            tasks.schedule.check(None, tasks.protocol.Reporter(), failing, self.at(11, 1, 1))
        self.assertEqual(self.check(self.at(11, 1, 2))["queued"], ["backup"])

    def test_disabled_actions_and_rules_are_not_scheduled_and_due_slots_group_by_task(self):
        tasks.settings.save_section("encoding", {"rules": [encoding_tests.rule(), encoding_tests.rule(id="rule-2", enabled=False)]},
                                    tasks.settings.snapshot("encoding")["revision"])
        daily = {"time": "03:00", "days": list(range(7))}
        self.save(move="schedule", rename="schedule", tags="schedule", encoding={"rule-1": "schedule", "rule-2": "schedule"},
                  schedules={"move": daily, "rename": daily, "tags": daily, "encoding:rule-1": daily, "encoding:rule-2": daily})
        self.assertEqual(sorted(tasks.schedule.scheduled()), ["encoding:rule-1", "move"],
                         "Rename and tag updates are off; rule-2 is disabled")
        self.check(self.at(10, 2))
        self.check(self.at(10, 3, 1))
        self.assertEqual(sorted(self.queued), [("encoding", ["encoding:rule-1"], self.at(10, 3)), ("organization", ["move"], self.at(10, 3))])

    def test_schedules_need_a_time_and_a_day(self):
        with self.assertRaisesRegex(ValueError, "at least one day"):
            self.save(backup="schedule")
        with self.assertRaisesRegex(ValueError, "at least one day"):
            self.save(backup="schedule", schedules={"backup": {"time": "25:00", "days": [0]}})
        with self.assertRaisesRegex(ValueError, "at least one day"):
            self.save(backup="schedule", schedules={"backup": {"time": "03:00", "days": []}})

    def test_scheduled_groups_use_the_automation_paths(self):
        daily = {"time": "03:00", "days": list(range(7))}
        organization = dirty_tasks_organization.normalize_settings({"moveEnabled": True, "renameEnabled": True})
        organization["approvedStrategyHash"] = dirty_tasks_organization.strategy_hash(organization)
        tasks.settings.save_section("organization", organization, tasks.settings.snapshot("organization")["revision"])
        self.save(move="schedule", rename="scan", schedules={"move": daily})
        client = unittest.mock.Mock()
        client.call.return_value = {"runPluginTask": "100"}
        client.queue.return_value = "101"
        tasks.queue_scheduled(client, tasks.protocol.Reporter(), "organization", ["move", "rename"], self.at(10, 3))
        queued = client.call.call_args.args[1]
        self.assertEqual(queued["args"]["actions"], ["move"], "only actions still on a schedule run")
        self.assertIn("scheduled", queued["description"])
        self.assertEqual(dirty_tasks_organization.organization_actions(organization, "schedule", ["move", "rename"]), {"move"})
        tasks.queue_scheduled(client, tasks.protocol.Reporter(), "backup", ["backup"], self.at(10, 3))
        self.assertEqual(client.queue.call_args.args[1], {"task": "backup", "automationTrigger": "schedule"})
        # Performer details follow their own trigger and need a source, like scene tags.
        self.assertTrue(tasks.queue_scheduled(client, tasks.protocol.Reporter(), "performers", ["performers"],
                                              self.at(10, 3))["skipped"])
        current = tasks.settings.snapshot("organization")
        tasks.settings.save_section("organization", {**current["settings"], "performerUpdateEnabled": True,
                                                     "performerEndpoint": "https://stashdb.org/graphql"},
                                    current["revision"])
        self.save(move="schedule", rename="scan", performers="schedule", schedules={"move": daily, "performers": daily})
        self.assertIn("performers", tasks.schedule.scheduled())
        tasks.queue_scheduled(client, tasks.protocol.Reporter(), "performers", ["performers"], self.at(10, 3))
        queued = client.call.call_args.args[1]
        self.assertEqual(queued["args"]["mode"], "updatePerformers")
        self.assertIn("performer details", queued["description"])
        tasks.reservation.defer_organization({"automationTrigger": "schedule", "actions": ["move"]})
        tasks.reservation.defer_organization({"automationTrigger": "schedule", "actions": ["rename"]})
        deferred = json.loads(storage.get_metadata(tasks.reservation.NAMESPACE, "pendingOrganization:schedule"))
        self.assertEqual(deferred["actions"], ["move", "rename"], "waiting slots add up to one run")

    def test_unknown_scheduled_tasks_cannot_queue_a_backup(self):
        client = unittest.mock.Mock()
        with self.assertRaisesRegex(ValueError, "Unknown scheduled task"):
            tasks.queue_scheduled(client, tasks.protocol.Reporter(), "removed", ["removed"], self.at(10, 3))
        client.queue.assert_not_called()

    def test_scheduled_encoding_evaluates_only_the_due_rules(self):
        tasks.settings.save_section("encoding", {"rules": [encoding_tests.rule(), encoding_tests.rule(id="rule-2")]},
                                    tasks.settings.snapshot("encoding")["revision"])
        daily = {"time": "03:00", "days": list(range(7))}
        self.save(encoding={"rule-1": "schedule", "rule-2": "schedule"},
                  schedules={"encoding:rule-1": daily, "encoding:rule-2": daily})
        self.assertEqual([rule["id"] for rule in encoding.automatic_rules("schedule", ["rule-2"])], ["rule-2"])
        self.assertEqual(encoding.automatic_rules("schedule", []), [])
        client = unittest.mock.Mock()
        result = encoding.handle_automatic_trigger(client, {"mode": "startAutomaticRun", "automationTrigger": "schedule",
                                                                  "jobId": "schedule:1", "startTime": "start", "ruleIds": ["rule-2"]})
        self.assertTrue(result["queued"])
        self.assertEqual(client.queue.call_args.args[0], "dirtyTasks")
        self.assertEqual(client.queue.call_args.args[1]["task"], "encoding")
        self.assertEqual(client.queue.call_args.args[1]["ruleIds"], ["rule-2"])



class EntryStartTests(unittest.TestCase):
    def test_schedule_checks_do_not_load_task_modules_or_the_tag_source_client(self):
        """The browser checks schedules on every page; those calls never organize files or fetch tags."""
        import subprocess

        script = (
            "import json, sys; sys.path.insert(0, sys.argv[1]); import dirty_tasks; "
            "print(json.dumps([name for name in ('dirty_tasks_organization', 'dirty_tasks_encoding', 'dirty_tasks_backup', 'urllib.request') "
            "if name in sys.modules] + [dirty_tasks.exit_code({'failed': 1})]))"
        )
        result = subprocess.run([sys.executable, "-c", script, str(runtime_path("DirtyTasks"))],
                                capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(result.stdout), [0], "without an organization run the exit code stays 0")

    def test_organization_results_keep_their_exit_code(self):
        self.assertEqual(tasks.exit_code({"completed": 0, "failed": 1}), 1)
        self.assertEqual(tasks.exit_code({"completed": 1, "failed": 1}), 0)


if __name__ == "__main__":
    unittest.main()
