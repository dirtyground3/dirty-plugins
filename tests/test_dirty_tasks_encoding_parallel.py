"""Bounded DirtyTasks encoding, using only synthetic media and an isolated Stash client."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import test_dirty_tasks_encoding as fixtures

encoder = fixtures.encoding
parallel = encoder.parallel


def custom(**limits):
    return {"performance": {"profile": "custom", **limits}}


class ResourceTests(unittest.TestCase):
    def test_media_tool_paths_are_reused_within_one_invocation(self):
        client = encoder.Client({})
        with patch.object(encoder, "stash_tools", return_value={"ffmpeg":"encoder", "ffprobe":"probe"}) as locate:
            self.assertEqual(client.tool("ffprobe"), "probe")
            self.assertEqual(client.tool("ffmpeg"), "encoder")
            self.assertEqual(client.tool("ffmpeg"), "encoder")
            locate.assert_called_once_with(client)

    def test_defaults_and_invalid_settings(self):
        self.assertEqual(parallel.limits_for({})["files"], 1)
        for key, bad in (("files", 0), ("ffmpeg", 33), ("cpu", False), ("hashes", 1.5),
                         ("priority", "realtime"), ("gpu", -1), ("fallback", "no"), ("waitForSpace", 1),
                         ("folders", [{"path": "../data", "files": 1}])):
            with self.subTest(key=key), self.assertRaises(encoder.PluginError):
                encoder.validate_settings(custom(**{key: bad}))
        with self.assertRaises(encoder.PluginError):
            encoder.validate_settings({"rules": [fixtures.rule(maxFiles=17)]})
        for profile in ("conservative", "balanced", "maximum", "custom"):
            with patch.object(parallel.os, "cpu_count", return_value=1):
                limits = parallel.limits_for({"performance": {"profile": profile}})
                self.assertEqual(limits["threads"], 1)
                self.assertGreater(limits["files"], 1)

    def test_cpu_shares_and_encoder_options(self):
        for processors in (1, 4, 64):
            with patch.object(parallel.os, "cpu_count", return_value=processors):
                limits = parallel.limits_for({"performance":{"profile":"balanced"}})
                self.assertEqual(limits["cpu"], max(1, processors * 3 // 4))
                self.assertEqual(limits["threads"], max(1, processors // 4))
                self.assertEqual(limits["decode"], limits["threads"])
        op = {"rule": fixtures.rule(), "source": "fixture.mp4", "muxer": "mp4", "dimensions": [320,180],
              "media":{"streams":[], "width":640, "height":360}, "mbps": 2}
        limits = parallel.limits_for(custom(files=2, ffmpeg=3, cpu=8, threads=2, gpu=1))
        with parallel.Work(parallel.Budget(limits), op).bind():
            hw = encoder.command_for("ffmpeg", op, "output", "h264_nvenc")
            sw = encoder.command_for("ffmpeg", op, "output", "libx264")
            self.assertEqual(hw[hw.index("-gpu") + 1], "1")
            self.assertEqual(hw[hw.index("-threads") + 1], "4")
            self.assertEqual(sw[sw.index("-threads:v:0") + 1], "2")
            self.assertNotIn("-gpu", sw)

    def test_detection_timeout_and_auto_fallback_policy(self):
        op = {"id":"test","fileId":"1","source":"file.mp4"}
        for policy in ("cpu", "wait", "fail"):
            work = parallel.Work(parallel.Budget(parallel.limits_for(custom(fallback=policy))), op)
            with work.bind(), patch.object(encoder, "encoder_usable", side_effect=lambda exe, codec, kind: kind == "cpu"):
                self.assertEqual(encoder.pick_encoder("ffmpeg", "h264", "auto"), "cpu")
                if policy == "cpu":
                    self.assertEqual(encoder.pick_encoder("ffmpeg", "h264", "nvenc"), "cpu")
                else:
                    with patch.object(parallel, "attempt_hardware", return_value=[0]) as retries:
                        with self.assertRaises(encoder.PluginError):
                            encoder.pick_encoder("ffmpeg", "h264", "nvenc")
                        self.assertEqual(retries.call_args.args[0], policy == "wait")
        with work.bind(), patch.object(encoder, "capture_tool", side_effect=encoder.PluginError("Media tool timed out")):
            self.assertFalse(encoder.encoder_usable("ffmpeg", "hevc", "nvenc"))
        with work.bind(), patch.object(encoder, "capture_tool", side_effect=encoder.Cancelled("stop")):
            with self.assertRaises(encoder.Cancelled):
                encoder.encoder_usable("ffmpeg", "hevc", "nvenc")

    def test_hardware_retries_are_shared_without_blocking_a_cpu_probe(self):
        budget = parallel.Budget(parallel.limits_for(custom(fallback="wait")))
        waiting, release = threading.Event(), threading.Event()
        probes = []

        def detect(ffmpeg, codec, kind):
            probes.append(kind)
            return kind == "cpu"

        def delay(seconds):
            waiting.set()
            self.assertTrue(release.wait(5))

        def select(index, kind):
            op = {"id":index, "fileId":index, "source":"synthetic.mp4"}
            with parallel.Work(budget, op).bind():
                return encoder.cached_encoder("ffmpeg", fixtures.rule(encoder=kind))

        with patch.object(encoder, "encoder_usable", side_effect=detect), \
                patch.object(parallel, "time", SimpleNamespace(sleep=delay)), ThreadPoolExecutor(max_workers=3) as pool:
            gpu = pool.submit(select, 1, "nvenc")
            try:
                self.assertTrue(waiting.wait(3))
                same_gpu = pool.submit(select, 2, "nvenc")
                self.assertEqual(pool.submit(select, 3, "cpu").result(timeout=3), "cpu")
                self.assertFalse(gpu.done())
            finally:
                release.set()
            for future in (gpu, same_gpu):
                with self.assertRaisesRegex(encoder.PluginError, "No usable encoder"):
                    future.result(timeout=3)
        self.assertEqual(probes.count("nvenc"), 13, "one initial check and one shared retry sequence")
        self.assertEqual(probes.count("cpu"), 1)

    def test_cancelling_a_probe_wakes_workers_sharing_its_result(self):
        budget = parallel.Budget(parallel.limits_for(custom(fallback="wait")))
        probing, waiting = threading.Event(), threading.Event()
        def detect(*args):
            probing.set()
            self.assertTrue(budget.stopped.wait(5))
            budget.check()
        def select(index):
            work = parallel.Work(budget, {"id":index, "fileId":index, "source":"synthetic.mp4"})
            if index == 2:
                work.report = lambda *args: waiting.set()
            with work.bind():
                return encoder.cached_encoder("ffmpeg", fixtures.rule(encoder="nvenc"))
        with patch.object(encoder, "encoder_usable", side_effect=detect) as probe, ThreadPoolExecutor(max_workers=2) as pool:
            owner = pool.submit(select, 1)
            self.assertTrue(probing.wait(3))
            waiter = pool.submit(select, 2)
            self.assertTrue(waiting.wait(3))
            budget.abort(encoder.Cancelled("stop"))
            for future in (owner, waiter):
                with self.assertRaises(encoder.Cancelled):
                    future.result(timeout=3)
            probe.assert_called_once()

    def test_batch_obeys_folder_device_rule_and_global_caps(self):
        root = Path.cwd()
        def op(name, rule_id, device=1):
            return {"status": "ready", "source": str(root / name / "a.mp4"), "identity":{"device":device, "size":100},
                    "rule":{"id":rule_id, "maxFiles":1}, "media":{"duration":1}}
        ops = [op("slow", "A"), op("slow/sub", "B"), op("fast","A"), op("fast","B"),
               op("more","C"), op("external","D",2), op("external","E",2)]
        limits = parallel.limits_for(custom(files=3, perDrive=2, folders=[{"path":str(root / "slow"),"files":1}]))
        with patch.object(parallel.shutil, "disk_usage") as disk:
            disk.return_value.free = 1024 ** 3
            self.assertEqual(parallel.select_batch(ops, limits), ([ops[0], ops[3], ops[5]], []))
            disk.return_value.free = 64 * 1024 ** 2 + 150
            self.assertEqual(parallel.select_batch(ops, limits), ([ops[0], ops[5]], []))
            disk.return_value.free = 0
            self.assertEqual(parallel.select_batch(ops, limits), ([], ops))

    def test_slots_are_atomic_and_queued_work_can_stop(self):
        budget = parallel.Budget(parallel.limits_for(custom(ffmpeg=1, software=1, cpu=4)))
        ready = threading.Event()
        def blocked():
            ready.set()
            with budget.slots(software=1, ffmpeg=1, cpu=3):
                self.fail("over budget")
        with ThreadPoolExecutor(max_workers=1) as pool, budget.slots(hardware=1, ffmpeg=1, cpu=1):
            future = pool.submit(blocked)
            self.assertTrue(ready.wait(3))
            self.assertEqual(budget.snapshot()["used"], {"hardware":1, "ffmpeg":1, "cpu":1})
            budget.abort(encoder.Paused("stop"))
            with self.assertRaises(encoder.Cancelled):
                future.result(timeout=3)
        self.assertFalse(any(budget.used.values()))

    def test_nested_quality_workers_share_process_and_thread_limits(self):
        import tempfile
        limits = parallel.limits_for(custom(quality=3, ffmpeg=1, cpu=4, threads=2))
        budget = parallel.Budget(limits)
        seen = []
        def measure(*args):
            seen.append((parallel.gpu_args("h264_nvenc"), args[-1], budget.snapshot()["used"]))
            time.sleep(.01)
            return 99, 5000
        limits["gpu"] = 2
        with tempfile.TemporaryDirectory() as folder, parallel.Work(budget, {}).bind(), \
                patch.object(encoder.quality, "measure", side_effect=measure), patch.object(parallel.os, "cpu_count", return_value=8):
            encoder.quality.search("ffmpeg", "movie", {"duration":100}, [640,360], "h264", "h264_nvenc", 95, folder)
        self.assertGreaterEqual(len(seen), 3)
        for gpu, threads, usage in seen:
            self.assertEqual((gpu, threads), (["-gpu", "2"], 2))
            self.assertEqual(usage, {"quality":1,"ffmpeg":1,"cpu":2,"hardware":1})
        self.assertFalse(any(budget.used.values()))


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg/FFprobe required")
class BatchTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixtures.EncodingPipelineTests.setUpClass()

    @classmethod
    def tearDownClass(cls):
        fixtures.EncodingPipelineTests.tearDownClass()

    def setUp(self):
        self.case = fixtures.EncodingPipelineTests()
        self.case.setUp()
        self.addCleanup(self.case.tearDown)
        self.client = self.case.client
        self.second = self.case.folder / "second.mp4"
        shutil.copyfile(self.case.source, self.second)
        self.client.data[0]["files"].append({"id": "8", "path": str(self.second)})
        self.configure()

    def configure(self, **overrides):
        data = encoder.storage.get_plugin_settings(encoder.PLUGIN_ID)
        params = dict(files=2, perDrive=2, ffmpeg=2, software=2, probes=2, cpu=4, threads=1)
        data["encoding"].update(custom(**{**params, **overrides}))
        encoder.storage.set_plugin_settings(encoder.PLUGIN_ID, data)

    def start(self):
        return encoder.start_run(self.client, self.case.preview(), {})["id"]

    def test_visual_preview_defers_busy_hardware_until_run_when_waiting(self):
        self.case.set_rules([fixtures.rule(action="reencode", quality="visual", vmaf=95, encoder="nvenc")])
        self.configure(fallback="wait")
        with patch.object(encoder, "encoder_usable", return_value=False) as detect:
            preview = self.case.preview()
        detect.assert_not_called()
        self.assertEqual([o["status"] for o in preview["operations"]], ["ready", "ready"])

    def test_failure_after_hardware_detection_honors_auto_and_explicit_policies(self):
        source = self.case.preview()["operations"][0]
        process = encoder.run_process
        for preference in ("auto", "nvenc"):
            for policy in ("cpu", "wait", "fail"):
                with self.subTest(preference=preference, policy=policy):
                    attempts = []
                    def fail_hardware(command, *args):
                        if "-c:v:0" in command:
                            kind = command[command.index("-c:v:0") + 1]
                            attempts.append(kind)
                            if kind == "h264_nvenc":
                                raise encoder.PluginError("NVENC device unavailable")
                        return process(command, *args)
                    limits = parallel.limits_for(custom(fallback=policy, cpu=4))
                    output = self.case.folder / (preference + "-" + policy + ".tmp")
                    op = dict(source, rule=dict(source["rule"], encoder=preference), output=str(output))
                    with parallel.Work(parallel.Budget(limits), op).bind(), \
                            patch.object(encoder, "encoder_usable", return_value=True), \
                            patch.object(encoder, "run_process", side_effect=fail_hardware), \
                            patch.object(parallel, "time", SimpleNamespace(sleep=lambda _: None)):
                        if preference == "auto" or policy == "cpu":
                            encoder.encode(self.client, {"id":"test"}, op)
                            self.assertEqual(attempts, ["h264_nvenc", "libx264"])
                            self.assertTrue(op["fallback"])
                            self.assertEqual(op["status"], "validated")
                        else:
                            with self.assertRaisesRegex(encoder.PluginError, "unavailable"):
                                encoder.encode(self.client, {"id":"test"}, op)
                            self.assertEqual(attempts, ["h264_nvenc"] * (13 if policy == "wait" else 1))

    def test_parallel_preview_and_encodes_publish_one_at_a_time_and_recover(self):
        barrier = threading.Barrier(2, timeout=10)
        probe, process = encoder.probe, encoder.run_process
        def paired_probe(*args):
            barrier.wait()
            return probe(*args)
        with patch.object(encoder, "probe", side_effect=paired_probe):
            run_id = self.start()
        self.assertEqual([o["fileId"] for o in encoder.get("run", run_id)["operations"]], ["7","8"])
        seen = []
        def paired_encoder(command, current, stage, duration):
            if stage == "Encoding":
                encoder.report(current, stage, .3)
                barrier.wait()
                seen.append(parallel.current.get().budget.snapshot())
                barrier.wait()
            return process(command, current, stage, duration)
        with patch.object(encoder, "run_process", side_effect=paired_encoder):
            run = encoder.worker(self.client, run_id)
        self.assertEqual(len(seen), 2)
        self.assertTrue(all(item["used"]["software"] == 2 and len(item["active"]) == 2 for item in seen))
        self.assertEqual([o["status"] for o in run["operations"]], ["reconciling", "validated"])
        self.assertFalse(Path(run["operations"][1]["destination"]).exists())
        # A performance change must not invalidate prepared output or create a different filename.
        self.case.set_rules([fixtures.rule(maxFiles=1)])
        self.assertEqual(encoder.rules_digest(encoder.settings()["rules"]), run["rulesDigest"])
        self.assertEqual(run["settings"]["performance"]["files"], 2)
        with patch.object(self.client, "attach", side_effect=RuntimeError("index delayed")):
            run = encoder.finalize(self.client, run_id)
        self.assertEqual(run["status"], "recovery")
        encoder.recover(self.client, run)
        with patch.object(encoder, "encode", side_effect=AssertionError("must use existing bytes")):
            for _ in range(2):
                run = encoder.finalize(self.client, run_id)
                run = encoder.worker(self.client, run_id)
        self.assertEqual(run["status"], "completed")
        self.assertEqual([o["status"] for o in run["operations"]], ["completed", "completed"])
        self.assertEqual(len(self.client.scene("1")["files"]), 4)
        self.assertEqual(self.second.read_bytes(), self.case.original)

    def interrupt(self, pause):
        run_id = self.start()
        barrier = threading.Barrier(2, timeout=10)
        def interrupt(command, current, *args):
            Path(command[-1]).write_bytes(b"partial")
            if barrier.wait() == 0:
                encoder.records.put("pause" if pause else "cancel", current, {"requested": True})
            barrier.wait()
            encoder.check_stop(current)
        with patch.object(encoder, "run_process", side_effect=interrupt):
            run = encoder.worker(self.client, run_id)
        self.assertEqual(run["status"], "paused" if pause else "cancelled")
        self.assertEqual([o["status"] for o in run["operations"]], ["ready" if pause else "cancelled"]*2)
        self.assertFalse(list(self.case.folder.glob("*.tmp")))
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        self.assertEqual(self.case.source.read_bytes(), self.case.original)
        self.assertEqual(self.second.read_bytes(), self.case.original)

    def test_pause_stops_the_whole_batch(self):
        self.interrupt(True)

    def test_cancel_stops_the_whole_batch(self):
        self.interrupt(False)

    def locked_stop(self, mode):
        run_id = self.start()
        pending = encoder.get("run", run_id)["operations"]
        paths = [self.case.folder / (".dirty-tasks-" + op["id"] + ".tmp") for op in pending]
        barrier = threading.Barrier(2, timeout=10)
        def interrupt(command, current, *args):
            Path(command[-1]).write_bytes(b"partial")
            if barrier.wait() == 0:
                encoder.records.put(mode, current, {"requested": True})
            barrier.wait()
            encoder.check_stop(current)

        unlink = Path.unlink
        def locked(path, *args, **kwargs):
            if path == paths[0]:
                raise PermissionError("locked")
            return unlink(path, *args, **kwargs)

        with patch.object(encoder, "run_process", side_effect=interrupt), patch.object(Path, "unlink", locked):
            run = encoder.worker(self.client, run_id)
            self.assertEqual(run["status"], "recovery")
            self.assertIn("Retry recovery", run["error"])
            self.assertTrue(paths[0].exists())
            self.assertFalse(paths[1].exists())
            self.assertEqual(run["operations"][0]["output"], str(paths[0]))
            self.assertTrue(run["operations"][0]["cleanupPending"])
            self.assertNotIn("cleanupPending", run["operations"][1])
            self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
            self.assertFalse(encoder.records.get("pause", run_id)["requested"])
            encoder.recover_run(self.client, {"id":run_id})
            self.assertEqual(encoder.get("run",run_id)["status"], "recovery")
            self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        with patch.object(self.client, "queue", side_effect=AssertionError("cleanup cannot queue encoding")):
            encoder.recover_run(self.client, {"id":run_id})
        run = encoder.get("run", run_id)
        self.assertEqual(run["status"], "paused" if mode == "pause" else "cancelled")
        self.assertEqual([op["status"] for op in run["operations"]], ["ready" if mode == "pause" else "cancelled"]*2)
        self.assertNotIn("error", run)
        self.assertFalse(any(path.exists() for path in paths))
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        self.assertEqual(self.case.source.read_bytes(), self.case.original)
        self.assertEqual(self.second.read_bytes(), self.case.original)

    def test_pause_cleanup_retries_only_locked_files_and_returns_to_paused(self):
        self.locked_stop("pause")

    def test_cancel_cleanup_retries_only_locked_files_and_remains_cancelled(self):
        self.locked_stop("cancel")

    def test_stranded_cleanup_respects_organization_and_cancel_supersedes_pause(self):
        run = encoder.get("run", self.start())
        args = {"id":run["id"]}
        op = run["operations"][0]
        path = self.case.folder / (".dirty-tasks-" + op["id"] + ".tmp")
        path.write_bytes(b"validated")
        op.update(status="validated", output=str(path))
        encoder.save("run", run)
        with patch.object(Path, "unlink", side_effect=PermissionError("locked")):
            encoder.pause_run(self.client, args)
        stale = encoder.get("run", run["id"])
        self.assertEqual(stale["status"], "recovery")
        encoder.reservation.acquire("organization", "org")
        with self.assertRaisesRegex(RuntimeError, "Another file task"):
            encoder.recover_run(self.client, args)
        self.assertTrue(path.exists())
        encoder.reservation.release("organization", "org")
        encoder.cancel_run(self.client, args)
        self.assertFalse(path.exists())
        self.assertEqual(encoder.get("run", run["id"])["status"], "cancelled")
        path.write_bytes(b"unrelated")
        with self.assertRaisesRegex(encoder.PluginError, "another session"):
            encoder.recover(self.client, stale)
        self.assertEqual(path.read_bytes(), b"unrelated")
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))

    def test_locked_failed_output_does_not_abort_or_reencode_its_sibling(self):
        run_id = self.start()
        original, unlink = encoder.encode, Path.unlink
        op = encoder.get("run", run_id)["operations"][0]
        partial = self.case.folder / (".dirty-tasks-" + op["id"] + ".tmp")

        def fail_one(client, run, item):
            if item["id"] == op["id"]:
                partial.write_bytes(b"partial")
                raise encoder.PluginError("bad input")
            return original(client, run, item)

        def locked(path, *args, **kwargs):
            if path == partial:
                raise PermissionError("locked")
            return unlink(path, *args, **kwargs)

        with patch.object(encoder, "encode", side_effect=fail_one), patch.object(Path, "unlink", locked):
            run = encoder.worker(self.client, run_id)
            self.assertEqual([o["status"] for o in run["operations"]], ["failed", "reconciling"])
            encoder.finalize(self.client, run_id)
            run = encoder.worker(self.client, run_id)
        self.assertEqual(run["status"], "recovery")
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        with patch.object(self.client, "queue", side_effect=AssertionError("must only retry deletion")):
            encoder.recover_run(self.client, {"id":run_id})
        run = encoder.get("run", run_id)
        self.assertEqual(run["status"], "completed")
        self.assertEqual([o["status"] for o in run["operations"]], ["failed", "completed"])
        self.assertEqual(run["operations"][0]["reason"], "bad input")
        self.assertFalse(partial.exists())
        self.assertTrue(Path(run["operations"][1]["destination"]).is_file())

    def test_cancelling_a_publication_collision_retries_only_the_locked_temp(self):
        run_id = self.start()
        dest = Path(encoder.get("run", run_id)["operations"][0]["destination"])
        dest.write_bytes(b"unrelated")
        run = encoder.worker(self.client, run_id)
        self.assertEqual(run["status"], "recovery")
        args = {"id":run_id}
        with patch.object(Path, "unlink", side_effect=PermissionError("locked")):
            encoder.cancel_run(self.client, args)
        self.assertEqual(encoder.get("run", run_id)["status"], "recovery")
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        encoder.recover_run(self.client, args)
        self.assertEqual(encoder.get("run", run_id)["status"], "cancelled")
        self.assertFalse(list(self.case.folder.glob("*.tmp")))
        self.assertEqual(dest.read_bytes(), b"unrelated")
        self.assertEqual(self.case.source.read_bytes(), self.case.original)

    def test_recovery_resets_every_unfinished_file(self):
        run = encoder.get("run", self.start())
        run["status"] = "running"
        for op in run["operations"]:
            path = self.case.folder / (".dirty-tasks-" + op["id"] + ".tmp")
            path.write_bytes(b"partial")
            op.update(status="encoding", output=str(path))
        encoder.save("run",run)
        encoder.recover(self.client, run)
        self.assertEqual([o["status"] for o in run["operations"]],["ready","ready"])
        self.assertFalse(list(self.case.folder.glob("*.tmp")))

    def test_direct_recovery_of_a_locked_interrupted_encode_parks_until_cleanup(self):
        run = encoder.get("run", self.start())
        run["status"] = "running"
        op = run["operations"][0]
        path = self.case.folder / (".dirty-tasks-" + op["id"] + ".tmp")
        path.write_bytes(b"partial")
        op.update(status="encoding", output=str(path))
        encoder.save("run", run)
        args = {"id":run["id"]}
        with patch.object(Path, "unlink", side_effect=PermissionError(str(path))):
            encoder.recover_run(self.client, args)
        stored = encoder.get("run", run["id"])
        self.assertEqual(stored["status"], "recovery")
        self.assertNotIn(str(path), stored["error"])
        self.assertIn("Retry recovery", stored["error"])
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        with patch.object(encoder, "save", side_effect=RuntimeError("write interrupted")):
            with self.assertRaisesRegex(RuntimeError, "write interrupted"):
                encoder.recover_run(self.client, args)
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))
        encoder.recover_run(self.client, args)
        self.assertEqual(encoder.get("run", run["id"])["status"], "paused")
        self.assertFalse(path.exists())

    def test_low_space_wait_is_optional_and_resumes(self):
        self.configure(waitForSpace=True)
        run_id = self.start()
        checks = []
        select = parallel.select_batch
        free = [0, 20 * 1024**3]
        def simulate(ops, limits):
            if not free:
                return [],[]
            checks.append(limits["waitForSpace"])
            with patch.object(parallel.shutil, "disk_usage") as disk:
                disk.return_value.free = free.pop(0)
                return select(ops, limits)
        with patch.object(parallel, "select_batch", side_effect=simulate), patch.object(encoder.time, "sleep"), \
                patch.object(encoder, "prepare_batch", side_effect=encoder.Cancelled("admitted")) as prepare:
            result = encoder.worker(self.client, run_id)
        self.assertEqual(checks, [True, True])
        prepare.assert_called_once()
        self.assertEqual(result["status"], "cancelled")
        self.configure(waitForSpace=False)
        run_id = self.start()
        with patch.object(parallel.shutil, "disk_usage") as disk:
            disk.return_value.free = 0
            result = encoder.worker(self.client, run_id)
        self.assertTrue(all(o["status"] == "failed" for o in result["operations"]))

    def test_reserved_temp_file_is_never_overwritten(self):
        run_id = self.start()
        run = encoder.get("run", run_id)
        op = run["operations"][0]
        occupied = self.case.folder / (".dirty-tasks-" + op["id"] + ".tmp")
        occupied.write_bytes(b"keep")
        encoder.prepare_batch(self.client, run, [op], parallel.limits_for(run["settings"]))
        self.assertEqual(op["status"], "failed")
        self.assertEqual(occupied.read_bytes(), b"keep")

    def test_invalid_budget_releases_reservation(self):
        run_id = self.start()
        run = encoder.get("run", run_id)
        run["settings"]["performance"]["files"] = 0
        encoder.save("run",run)
        self.assertEqual(encoder.worker(self.client, run_id)["status"], "failed")
        self.assertIsNone(encoder.storage.get_metadata(encoder.reservation.NAMESPACE, "active"))

    def test_single_file_failure_does_not_discard_successful_sibling(self):
        run_id = self.start()
        original = encoder.encode
        def fail_one(client, run, op):
            if op["fileId"] == "7":
                raise encoder.PluginError("bad input")
            original(client, run, op)
        with patch.object(encoder, "encode", side_effect=fail_one):
            run = encoder.worker(self.client, run_id)
        self.assertEqual([op["status"] for op in run["operations"]], ["failed","reconciling"])
        self.assertEqual(self.case.source.read_bytes(), self.case.original)
