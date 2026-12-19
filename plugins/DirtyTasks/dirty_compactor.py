"""DirtyTasks encoding: bounded media preparation and journaled publication through Stash."""
from __future__ import annotations

import json
import math
import os
from fractions import Fraction
from functools import cached_property
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor, wait, FIRST_COMPLETED
from contextlib import nullcontext

for folder in ("dirtyPlugins", "DirtyPlugins"):
    shared = Path(__file__).resolve().parent.parent / folder
    if (shared / "dirty_plugins_storage.py").is_file():
        sys.path.insert(0, str(shared))
        break
import dirty_plugins_storage as storage
from dirty_plugins_client import StashClient as BaseClient, contain_child_process, stash_tools
from dirty_plugins_protocol import StashReporter
sys.path.insert(0, str(Path(__file__).resolve().parent))
from dirty_compactor_rules import (
    ENCODERS, PluginError, Cancelled, Paused, Skipped, digest, file_hash, identity, validate_settings, dimensions, target_mbps,
    audio_only as is_audio, fit_rule,
    quick_hash, container_video_bitrate,
)
import dirty_compactor_quality as quality
import dirty_compactor_parallel as parallel
import dirty_compactor_store as records
from dirty_compactor_workflow import Run, OperationJournal, transition_run
from dirty_tasks_settings import get_section
import dirty_tasks_lock as reservation

PLUGIN_ID = "dirtyTasks"
ROOT = Path(__file__).resolve().parent
PRIVATE = ROOT / "runtime" / "private"
TERMINAL = {"completed", "cancelled", "failed"}
FIELDS = "id title files{id path size width height duration video_codec bit_rate}"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # Windows: no console flash for tools


def settings():
    return validate_settings(get_section("encoding"))


class Client(BaseClient):
    def queue(self, plugin_id, args, description):
        return super().queue(plugin_id, {"task": "encoding", **args}, description)

    def attach(self, scene_id, path):
        # Scan may associate matching bytes automatically, or create a fresh
        # scene. Merge only the fresh scene that exclusively owns our output.
        target = self.scene(scene_id)
        if not target:
            raise PluginError("Original scene no longer exists")
        existing = next((f for f in target["files"] if f["path"] == str(path)), None)
        if existing:
            return existing
        found = self.call("query($path:String!){findFile(path:$path){id ... on VideoFile{width height size}}}",
                          {"path": str(path)})["findFile"]
        owners = self.call("query($scene:SceneFilterType!){findScenes(scene_filter:$scene,filter:{per_page:2}){scenes{id files{id path}}}}",
                           {"scene": {"files_filter": {"path": {"value": str(path), "modifier": "EQUALS"}}}})["findScenes"]["scenes"]
        if len(owners) != 1 or len(owners[0]["files"]) != 1 or owners[0]["files"][0]["path"] != str(path):
            raise PluginError("Encoded file has unexpected scene associations; retry attachment after checking it")
        self.call("mutation($input:SceneMergeInput!){sceneMerge(input:$input){id}}",
                  {"input": {"source": [owners[0]["id"]], "destination": str(scene_id)}})
        result = self.scene(scene_id)
        attached = next((f for f in result["files"] if f["path"] == str(path)), None)
        if not attached:
            raise PluginError("Stash did not attach the encoded file")
        return attached

    def scenes(self, condition=None):
        condition = condition or {}
        page = 1
        while True:
            find = dict(condition.get("find") or {})
            find.update(page=page, per_page=100, sort="id", direction="ASC")
            data = self.call("query($filter:FindFilterType,$scene:SceneFilterType){findScenes(filter:$filter,scene_filter:$scene){scenes{" + FIELDS + "}}}",
                             {"filter": find, "scene": condition.get("scene") or {}})["findScenes"]["scenes"]
            yield from data
            if len(data) < 100:
                break
            page += 1

    def scene(self, scene_id):
        return self.call("query($id:ID!){findScene(id:$id){" + FIELDS + "}}", {"id": str(scene_id)})["findScene"]

    def file_action_scenes(self, scene_ids):
        ids = list(scene_ids)
        for offset in range(0, len(ids), 100):
            scenes = self.call("query($ids:[ID!]!){findScenes(ids:$ids,filter:{per_page:100}){scenes{id files{id path size}}}}",
                               {"ids": ids[offset:offset + 100]})["findScenes"]["scenes"]
            yield from scenes

    def set_primary(self, scene_id, file_id):
        result = self.call("mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){files{id}}}",
                           {"input": {"id": str(scene_id), "primary_file_id": str(file_id)}})["sceneUpdate"]
        if not result or not result["files"] or str(result["files"][0]["id"]) != str(file_id):
            raise PluginError("Stash did not make the encoded file primary")

    def delete_file(self, file_id):
        if not self.call("mutation($ids:[ID!]!){deleteFiles(ids:$ids)}", {"ids": [str(file_id)]})["deleteFiles"]:
            raise PluginError("Stash did not delete the original file")

    def has_shared_files(self, scene_id, file_ids):
        # Stash's explicit IDs bypass filters. Keep the ID inside scene_filter
        # so it is combined with the file-owner criterion in the database.
        result = self.call("query($id:ID!,$scene:SceneFilterType!){findScene(id:$id){files{id}} findScenes(scene_filter:$scene,filter:{per_page:1}){count}}", {
            "id": str(scene_id),
            "scene": {"id": {"value": int(scene_id), "modifier": "EQUALS"},
                      "files_filter": {"scene_count": {"value": 1, "modifier": "GREATER_THAN"}}},
        })
        current = result["findScene"]
        if current is None or sorted(str(file["id"]) for file in current["files"]) != sorted(file_ids):
            raise PluginError("Scene files changed since preview")
        return result["findScenes"]["count"] > 0

    def matches_scene(self, scene_id, condition):
        scene = {"id": {"value": int(scene_id), "modifier": "EQUALS"}}
        if condition.get("scene"):
            scene["AND"] = condition["scene"]
        result = self.call("query($filter:FindFilterType,$scene:SceneFilterType!){findScenes(filter:$filter,scene_filter:$scene){count}}", {
            "filter": dict(condition.get("find") or {}, per_page=1), "scene": scene,
        })["findScenes"]
        return result["count"] > 0

    @cached_property
    def media_tools(self):
        # A client lives for one plugin invocation. Reuse both paths across the file workers.
        return stash_tools(self)

    def tool(self, name):
        path = self.media_tools[name]
        if not path:
            raise PluginError(name + " is unavailable. Configure its path in Stash.")
        return path

    def scan(self, path):
        job = self.call("mutation($input:ScanMetadataInput!){metadataScan(input:$input)}", {"input": {
            "paths": [str(path)], "rescan": True, "scanGenerateCovers": False,
            "scanGeneratePreviews": False, "scanGenerateImagePreviews": False,
            "scanGenerateSprites": False, "scanGeneratePhashes": False}})["metadataScan"]
        storage.internal_scan_register(job)
        return job


def packet_video_bitrate(executable, path, duration, stop=lambda: None, *, timeout=120):
    """Sum packets without retaining output or blocking cancellation on a pipe read."""
    command, flags = parallel.process_options([executable, "-v", "error", "-select_streams", "v:0", "-show_entries",
                                               "packet=size", "-of", "csv=p=0", str(path)])
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=flags)
    total = 0
    cleanup = lambda: None
    reader = None
    def read():
        nonlocal total
        incomplete = False
        for line in iter(lambda: process.stdout.readline(256), b""):
            complete = line.endswith(b"\n") or len(line) < 256
            if not incomplete and complete:
                value = line.strip().split(b",", 1)[0]
                if value.isdigit():
                    total += int(value)
            incomplete = not complete
    try:
        cleanup = contain_child_process(process)
        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        deadline = time.monotonic() + timeout
        while process.poll() is None:
            stop()
            if time.monotonic() >= deadline:
                raise PluginError("Video packet scan timed out")
            try:
                process.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                pass
        stop()
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()
        cleanup()
        if reader:
            reader.join(timeout=2)
        process.stdout.close()
    if process.returncode:
        raise PluginError("Video packet scan failed")
    return total * 8 / duration


def capture_tool(command, stop, timeout):
    command, flags = parallel.process_options(command)
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               creationflags=flags)
    cleanup = lambda: None
    try:
        cleanup = contain_child_process(process)
        deadline = time.monotonic() + timeout
        while True:
            stop()
            try:
                stdout, stderr = process.communicate(timeout=0.25)
                return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
            except subprocess.TimeoutExpired:
                if time.monotonic() >= deadline:
                    raise PluginError("Media tool timed out")
    finally:
        if process.poll() is None:
            process.kill()
            process.communicate()
        cleanup()


def probe(executable, path, stop=lambda: None):
    stop()
    result = capture_tool([executable, "-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", str(path)],
                          stop, 120)
    if result.returncode:
        raise PluginError("Could not probe media: " + result.stderr.decode(errors="replace")[-1000:])
    data = json.loads(result.stdout)
    streams = data.get("streams", [])
    video = [s for s in streams if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic")]
    if len(video) != 1:
        raise PluginError("Exactly one video stream is required")
    v = video[0]
    duration = float(data.get("format", {}).get("duration") or v.get("duration") or 0)
    if duration <= 0:
        raise PluginError("Unknown media duration")
    if v.get("color_transfer") in ("smpte2084", "arib-std-b67"):
        raise PluginError("HDR tone mapping is not supported")
    if int(v.get("width", 0)) % 2 or int(v.get("height", 0)) % 2:
        raise PluginError("Odd video dimensions are not supported without changing resolution")
    # Unknown bitrates must not masquerade as a reliable reduction estimate.
    rate = plausible_bitrate(v.get("bit_rate") or v.get("tags", {}).get("BPS") or v.get("tags", {}).get("BPS-eng"),
                             data.get("format", {}).get("bit_rate"))
    if not rate:
        rate = container_video_bitrate(streams, data.get("format", {}).get("bit_rate"))
    if not rate:
        # Matroska often omits stream bitrate. Sum compressed packet bytes,
        # not container bitrate (which includes audio and attachments).
        rate = packet_video_bitrate(executable, path, duration, stop)
    try:
        numerator, denominator = (v.get("avg_frame_rate") or "0/1").split("/")
        fps = float(numerator) / float(denominator) if float(denominator) else 0
    except ValueError:
        fps = 0
    return {"width": int(v["width"]), "height": int(v["height"]), "duration": duration, "fps": fps,
            "bitrate": rate, "codec": v.get("codec_name"), "streams": streams,
            "chapters": data.get("chapters", []), "format": data.get("format", {})}


def plausible_bitrate(stream_rate, format_rate):
    """Return the reported video bitrate, or 0 when it cannot be right.

    ASF/WMV (VC-1) streams are commonly reported as 1 bit/s, which would make
    every file look already compressed. Rates far below any real video, or
    above the whole container's rate, fall back to measuring packets.
    """
    try:
        rate = float(stream_rate or 0)
        total = float(format_rate or 0)
    except (TypeError, ValueError):
        return 0
    if rate < 10_000 or (total and rate > total * 1.5):
        return 0
    return rate


def timecode_streams(media):
    return [s for s in media["streams"] if s.get("codec_type") == "data" and s.get("codec_tag_string") == "tmcd"]


def mp4_timecode(media):
    """Only a single, continuous timecode track can be regenerated losslessly."""
    tracks = timecode_streams(media)
    video = next(s for s in media["streams"] if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic"))
    if len(tracks) != 1 or str(tracks[0].get("nb_frames")) != "1":
        raise PluginError("MP4 timecode must be one continuous track; no streams will be discarded")
    track = tracks[0]
    value = track.get("tags", {}).get("timecode")
    try:
        rate = Fraction(track.get("avg_frame_rate") or "0")
        video_rate = Fraction(video.get("avg_frame_rate") or "0")
        aligned = float(track.get("start_time", "nan")) == float(video.get("start_time", "nan")) == 0
    except (ValueError, ZeroDivisionError):
        rate = video_rate = 0
        aligned = False
    if not value or video.get("tags", {}).get("timecode", value) != value or rate <= 0 or rate != video_rate or not aligned:
        raise PluginError("MP4 timecode cannot be preserved from its metadata; no streams will be discarded")
    return value, rate


# Browsers cannot play WMA, so Stash can only stream a file with WMA audio
# through a live conversion. Encodes convert it to AAC; other streams are copied.
WMA = {"wmav1", "wmav2", "wmapro", "wmalossless", "wmavoice"}
AAC_BPS_PER_CHANNEL = 96_000
# Converting only the audio copies the video, so it only helps video browsers play.
BROWSER_VIDEO = {"h264", "hevc", "vp8", "vp9", "av1"}


def output_codec(stream, rule=None):
    """The codec a stream has after encoding. Reencode can keep every audio stream as it is."""
    keep = rule is not None and rule.get("audio") == "keep" and not is_audio(rule)
    if stream.get("codec_type") == "audio" and stream.get("codec_name") in WMA and not keep:
        return "aac"
    return stream.get("codec_name")


def aac_bitrate(stream):
    return AAC_BPS_PER_CHANNEL * max(1, int(stream.get("channels") or 2))


def winning_rule(client, rules, scene_id, audio):
    return next((rule for rule in rules if rule.get("enabled") and is_audio(rule) == audio
                 and client.matches_scene(scene_id, rule["condition"])), None)


def container_for(path, rule, media):
    suffix = Path(path).suffix.lower()
    # Stream-copy compatibility is deliberately conservative.
    types = {s.get("codec_type") for s in media["streams"]}
    unsupported = [s for s in media["streams"] if s.get("codec_type") not in {"video", "audio", "subtitle", "attachment"}
                   and s not in timecode_streams(media)]
    if unsupported:
        details = ", ".join(sorted({str(s.get("codec_tag_string") or s.get("codec_name") or s.get("codec_type") or "unknown") for s in unsupported}))
        raise PluginError("Unsupported data streams (" + details + "); no streams will be silently discarded")
    audio = {output_codec(s, rule) for s in media["streams"] if s.get("codec_type") == "audio"}
    subtitles = {s.get("codec_name") for s in media["streams"] if s.get("codec_type") == "subtitle"}
    mp4 = audio.issubset({"aac", "mp3", "ac3", "eac3", "alac"}) and subtitles.issubset({"mov_text"}) and "attachment" not in types
    if timecode_streams(media):
        if suffix == ".mov" and mp4:
            return suffix, "mov"
        if suffix in (".mp4", ".m4v") and mp4:
            mp4_timecode(media)
            return suffix, "mp4"
        if rule["format"] == "allow" and mp4:
            return ".mov", "mov"
        raise PluginError("Timecode tracks require an MP4/MOV-compatible output; no streams will be discarded")
    if suffix in (".mkv", ".mk3d"):
        return suffix, "matroska"
    if suffix in (".mp4", ".m4v", ".mov") and mp4:
        return suffix, "mov" if suffix == ".mov" else "mp4"
    if rule["format"] == "keep":
        raise PluginError("Container/stream combination cannot retain the selected codec; allow format change")
    return (".mp4", "mp4") if mp4 else (".mkv", "matroska")


def save(kind, record):
    updated = records.put(kind, record["id"], record, expected=record.get("_revision"))
    record.update(updated)
    return record


def get(kind, record_id):
    value = records.get(kind, str(record_id))
    if value is None:
        raise PluginError("Record not found")
    return value


def report(run_id, stage, progress=0):
    work = parallel.current.get()
    if work:
        work.report(stage, progress)
        return
    previous = records.get("progress", run_id) or {}
    records.put("progress", run_id, {"id": run_id, "stage": stage, "progress": progress, "heartbeat": time.time(),
                                               "pid": os.getpid(), "started": previous.get("started") or time.time()})
    if progress is not None:
        print("\x01p\x02" + str(max(0, min(1, progress))), file=sys.stderr, flush=True)


def hash_with_progress(path, update):
    update(0)
    last = time.monotonic()

    def progress(fraction):
        nonlocal last
        now = time.monotonic()
        if now - last >= 1 and fraction < 1:
            update(fraction)
            last = now

    result = file_hash(path, progress=progress)
    update(1)
    return result


def hash_file(run_id, path, stage):
    work = parallel.current.get()
    def update(fraction):
        if work:
            work.budget.check()
        report(run_id, stage, fraction)
    with work.stage(stage, hashes=1) if work else nullcontext():
        return hash_with_progress(path, update)


def check_cancel(run_id):
    if records.get("cancel", run_id):
        raise Cancelled("Cancelled; original retained")


def check_stop(run_id):
    """Cancellation, or a pause that stops the current encode until resumed."""
    work = parallel.current.get()
    if work:
        work.budget.check()
    check_cancel(run_id)
    if (records.get("pause", run_id) or {}).get("requested"):
        raise Paused("Paused; the interrupted file starts over when resumed")


def run_process(command, run_id, stage, duration=1):
    PRIVATE.mkdir(parents=True, exist_ok=True)
    log_path = PRIVATE / (uuid.uuid4().hex + ".log")
    events = queue.Queue()
    try:
        with log_path.open("wb") as errors:
            command, flags = parallel.process_options(command)
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors, stdin=subprocess.DEVNULL, creationflags=flags)
            close_job = contain_child_process(process)
            def read():
                for line in process.stdout:
                    events.put(line.decode(errors="replace").strip())
            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            last = time.monotonic()
            progress = 0
            try:
                check_stop(run_id)
                report(run_id, stage, 0)
                while process.poll() is None:
                    if time.monotonic() - last > 1:
                        check_stop(run_id)
                        report(run_id, stage, progress)
                        last = time.monotonic()
                    try:
                        line = events.get(timeout=0.2)
                        if line.startswith("out_time_us="):
                            progress = max(0, min(1, float(line.split("=", 1)[1]) / 1e6 / max(duration, 1)))
                    except (queue.Empty, ValueError):
                        pass
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
                reader.join(timeout=2)
                process.stdout.close()
                close_job()
        if process.returncode:
            raise PluginError(log_path.read_text(errors="replace")[-2000:] or "FFmpeg failed")
        report(run_id, stage, 1)
    finally:
        log_path.unlink(missing_ok=True)


def encoder_usable(ffmpeg, codec, kind):
    # NVENC rejects frames below its minimum size (128x128 fails on RTX 40
    # cards), which silently sent every "Auto" encode to the CPU.
    command = [ffmpeg, "-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=size=320x240:rate=25",
               "-t", "0.2", "-pix_fmt", "yuv420p", "-c:v", ENCODERS[codec][kind],
               *parallel.gpu_args(ENCODERS[codec][kind]), "-b:v", "500000", "-threads:v:0", "1", "-f", "null", "-"]
    try:
        work = parallel.current.get()
        if work:
            resource = "software" if kind == "cpu" else "hardware"
            with work.stage("Detecting encoder", ffmpeg=1, cpu=1, **{resource: 1}):
                work.report("Detecting encoder")
                result = capture_tool(command, work.budget.check, 20)
        else:
            result = subprocess.run(command, capture_output=True, timeout=20, creationflags=NO_WINDOW)
        return result.returncode == 0
    except Cancelled:
        raise
    except (OSError, subprocess.TimeoutExpired, PluginError):
        return False


def fallback_policy(preference, work):
    # Auto always has a software fallback, even if a hardware probe succeeded.
    return work.limits["fallback"] if work and preference not in ("auto", "cpu") else "cpu"


def pick_encoder(ffmpeg, codec, preference):
    """First usable encoder kind for a rule's preference, CPU last."""
    kinds = ["nvenc", "qsv", "amf", "cpu"] if preference == "auto" else [preference] + (["cpu"] if preference != "cpu" else [])
    work = parallel.current.get()
    policy = fallback_policy(preference, work)
    if policy != "cpu":
        kinds.remove("cpu")
    retry = policy == "wait" and not work.preview
    for _ in parallel.attempt_hardware(retry, lambda: work.budget.check()):
        selected = next((kind for kind in kinds if encoder_usable(ffmpeg, codec, kind)), None)
        if selected:
            break
        if retry:
            work.report("Waiting for hardware")
    if selected is None:
        raise PluginError("No usable encoder for the selected codec")
    return selected


def cached_encoder(ffmpeg, rule):
    work = parallel.current.get()
    key = (rule["codec"], rule["encoder"])
    # Share a single detection (including a failed retry sequence) per key in
    # this batch. Never hold the budget lock while probing or waiting.
    with work.budget.condition:
        result = work.budget.encoders.get(key)
        owner = result is None
        if owner:
            result = work.budget.encoders[key] = Future()
    if owner:
        try:
            result.set_result(pick_encoder(ffmpeg, *key))
        except BaseException as error:
            result.set_exception(error)
            raise
    elif not result.done():
        work.report("Waiting for encoder detection")
    work.budget.check()
    return result.result()


def capabilities(client):
    ffmpeg, ffprobe = client.tool("ffmpeg"), client.tool("ffprobe")
    result = {"ffmpeg": ffmpeg, "ffprobe": ffprobe, "encoders": {}}
    for codec in ENCODERS:
        result["encoders"][codec] = [kind for kind in ENCODERS[codec] if encoder_usable(ffmpeg, codec, kind)]
    return result


def plan_file(client, op, files, media):
    rule = op["rule"]
    audio_only = is_audio(rule)
    op["media"] = media
    op["dimensions"] = list(dimensions(media["width"], media["height"], rule))
    if audio_only:
        # Checked before the container: a file this action skips needs no format change.
        if all(output_codec(s) == s.get("codec_name") for s in media["streams"]):
            raise Skipped("No WMA audio to convert")
        if media["codec"] not in BROWSER_VIDEO:
            raise Skipped("Browsers cannot play this video; reencode the video instead")
        # The video is copied; its rate only sizes the disk-space check and estimate.
        op["mbps"] = round(media["bitrate"] / 1e6, 3)
    else:
        op["mbps"] = target_mbps(rule, op["dimensions"][0], op["dimensions"][1], media.get("fps"), media["bitrate"])
    if rule.get("quality") in quality.CRF["h264"] and not audio_only:
        op["crf"] = quality.CRF[rule["codec"]][rule["quality"]]
    suffix, muxer = container_for(op["source"], rule, media)
    # Video settings do not change an audio-only output. The default audio choice is not stored,
    # so outputs made before the choice existed keep their key.
    action_key = digest({"action": "audio", "format": rule["format"]} if audio_only else
                        {k: v for k, v in rule.items() if k not in ("id", "name", "mode", "trigger", "enabled", "condition", "maxFiles")
                         and not (k == "audio" and v == "aac")})
    op["actionKey"] = action_key
    completed = records.get("completed", completed_key(op))
    original = Path(op["source"])
    variant = ".dirtytasks-" + ("aac" if audio_only else rule["codec"] + "-" + "x".join(map(str, op["dimensions"]))) + "-" + action_key[:12]
    op.update(destination=str(original.with_name(original.stem[:140] + variant + suffix)), muxer=muxer)
    if completed and completed.get("actionKey") == action_key and same_file(completed, op) and (completed.get("notSmaller") or any(str(f["id"]) == completed.get("outputFileId") for f in files)):
        op.update(status="unchanged", reason="Would not get smaller with these settings" if completed.get("notSmaller")
                  else "An encoded version already exists for these settings")
    elif audio_only:
        pass  # Copying the video, no bitrate or quality condition applies.
    elif rule["action"] == "resize" and op["dimensions"] == [media["width"], media["height"]]:
        op.update(status="unchanged", reason="Already within the requested resolution")
    elif rule.get("quality") == "visual":
        # Quality is measured during the run, right before encoding.
        # Preview uses typical figures, or an earlier run's measurement.
        # With retries enabled, an explicitly selected device may be busy during
        # preview. Look up its measurement now and wait for it only in the worker.
        kind = rule["encoder"]
        if fallback_policy(kind, parallel.current.get()) != "wait":
            kind = cached_encoder(client.tool("ffmpeg"), rule)
        encoder = ENCODERS[rule["codec"]][kind]
        choice = records.get("qualitySearch", search_key(op, rule, encoder))
        if choice:
            op.update(crf=choice["crf"], vmaf=choice["vmaf"], mbps=choice["mbps"], measuredWith=encoder)
            skip = visual_skip_reason(choice, media, rule)
            if skip:
                op.update(status="unchanged", reason=skip)
    elif rule.get("quality") == "source" and rule["action"] == "reencode" and media["codec"] == rule["codec"]:
        op.update(status="unchanged", reason="Already uses " + {"h264": "H.264", "hevc": "H.265"}[rule["codec"]])
    elif rule.get("quality") != "source" and media["bitrate"] and media["bitrate"] <= op["mbps"] * 1e6:
        # Never raise a file's bitrate. A codec change still runs at
        # the original rate; anything else could not save space.
        if rule["action"] == "reencode" and media["codec"] != rule["codec"]:
            op.update(mbps=round(media["bitrate"] / 1e6, 3), convert=True)
        else:
            op.update(status="unchanged", reason="Already at or below target bitrate")
    elif rule["action"] == "reencode" and not media["bitrate"]:
        raise PluginError("Video bitrate is unknown; cannot prove a bitrate reduction")
    estimated = op["mbps"] * 1e6 * media["duration"] / 8
    other = sum(aac_bitrate(s) if output_codec(s, rule) != s.get("codec_name") else float(s.get("bit_rate") or 0)
                for s in media["streams"] if s["codec_type"] != "video") * media["duration"] / 8
    op["savings"] = max(0, op["identity"]["size"] - int((estimated + other) * 1.02))


def inspect_file(client, preview_id, budget, op, files, ffprobe):
    if op["status"] != "ready":
        return op
    def stop():
        budget.check()
        check_cancel(preview_id)
    try:
        stop()
        op["identity"] = identity(op["source"])
        with budget.preview_file(op), parallel.Work(budget, op, preview=True).bind():
            with budget.slots(hashes=1):
                op["quickHash"] = quick_hash(op["source"])
            with budget.slots(probes=1):
                media = probe(ffprobe, op["source"], stop)
            plan_file(client, op, files, media)
    except Cancelled as error:
        budget.abort(error)
        raise
    except Skipped as skipped:
        op.update(status="unchanged", reason=str(skipped))
    except (OSError, ValueError, PluginError) as error:
        op.update(status="blocked", reason=str(error))
    return op


def build_preview(client, preview):
    snapshot = preview["settings"]
    library = list(client.scenes())
    owners = {}
    for scene in library:
        for file in scene["files"]:
            owners.setdefault(str(file["id"]), set()).add(str(scene["id"]))
    operations = []
    listed = {}
    limits = parallel.limits_for(snapshot)
    budget = parallel.Budget(limits)
    width = min(limits["probes"], limits["files"])
    ffprobe = None
    # Audio rules copy the video, so they never compete with resize or reencode
    # rules: they come after them and take the files those leave unchanged.
    enabled = sorted((rule for rule in snapshot["rules"] if rule.get("enabled")), key=is_audio)
    won = {False: set(), True: set()}
    for rule_number, rule in enumerate(enabled, 1):
        audio_only = is_audio(rule)
        scenes = list(client.scenes(rule["condition"]))
        def candidates():
            for scene_number, scene in enumerate(scenes, 1):
                check_cancel(preview["id"])
                stage = ("Rule %d of %d · " % (rule_number, len(enabled)) if len(enabled) > 1 else "") + \
                    "scene %d of %d" % (scene_number, len(scenes))
                def overall(within=0.0):
                    # One 0-100% across every rule, so Stash's ETA stays meaningful.
                    return (rule_number - 1 + (scene_number - 1 + within) / max(1, len(scenes))) / max(1, len(enabled))
                report(preview["id"], "Checking files · " + stage, overall())
                sid = str(scene["id"])
                if sid in won[audio_only]:
                    continue
                won[audio_only].add(sid)
                files = scene.get("files") or []
                base = {"sceneId": sid, "title": scene.get("title") or "Scene " + sid, "rule": rule,
                        "sceneFiles": sorted(str(f["id"]) for f in files)}
                for file in files:
                    earlier = listed.get(str(file["id"]))
                    if earlier is not None and operations[earlier]["status"] == "ready":
                        # Resizing or reencoding converts WMA audio as well.
                        continue
                    op = dict(base, id=uuid.uuid4().hex, fileId=str(file["id"]), source=file["path"], status="ready", savings=0)
                    if preview.get("automatic") and rule.get("trigger", "manual") != preview.get("automationTrigger", "scan"):
                        op.update(status="manual", reason="Winning rule uses a different trigger")
                    elif preview.get("automationTrigger") == "schedule" and str(rule["id"]) not in preview.get("ruleIds", []):
                        op.update(status="manual", reason="Winning rule is scheduled at another time")
                    elif records.get("generated", str(file["id"])) and not audio_only:
                        # Converting audio copies the video, so an earlier output loses nothing.
                        op.update(status="unchanged", reason="Generated encoding; original files only")
                    elif any(len(owners.get(str(f["id"]), set())) > 1 for f in files):
                        op.update(status="blocked", reason="Scene has files shared with another scene")
                    yield op, files

        # Keep a bounded window in flight. Consume in library order before a later rule can win.
        pending = deque()
        def accept(op):
            earlier = listed.get(op["fileId"])
            if earlier is None:
                listed[op["fileId"]] = len(operations)
                operations.append(op)
            elif op["status"] == "ready":
                operations[earlier] = op
        with ThreadPoolExecutor(max_workers=width) as pool:
            try:
                for op, files in candidates():
                    if op["status"] == "ready" and not ffprobe:
                        ffprobe = client.tool("ffprobe")
                    pending.append(pool.submit(inspect_file, client, preview["id"], budget, op, files, ffprobe))
                    if len(pending) >= width:
                        accept(pending.popleft().result())
                for future in pending:
                    accept(future.result())
            except BaseException as error:
                budget.abort(error)
                raise
    check_cancel(preview["id"])
    preview.update(status="ready", operations=operations)
    save("preview", preview)
    return preview


def completed_key(op):
    """Same source and encoding recipe, including rules recreated with a new ID."""
    return digest([op["fileId"], op["actionKey"]])


def search_key(op, rule, encoder):
    """Identifies a quality measurement: same file, output size, encoder, and target."""
    return digest([quality.SEARCH_VERSION, op["quickHash"], op["identity"]["size"], op["dimensions"], encoder,
                   rule["vmaf"], quality.CRF_RANGE[rule["codec"]], quality.SAMPLE_SECONDS, quality.SAMPLE_POINTS])


def visual_skip_reason(choice, media, rule):
    if not choice["reached"]:
        return "Cannot reach VMAF %d in the quality search range" % rule["vmaf"]
    if media["bitrate"] and choice["mbps"] * 1e6 >= media["bitrate"] * 0.95:
        return "Would not get smaller at this visual quality"
    return None


def measure_quality(ffmpeg, run, op, encoder):
    """Find the constant-quality value for a "Match visual quality" file.

    Reuses an earlier measurement of the same file and settings. Raises
    Skipped when the file would not get meaningfully smaller at the target.
    """
    rule, media, key = op["rule"], op["media"], search_key(op, op["rule"], encoder)
    choice = records.get("qualitySearch", key)
    if not choice:
        tests = [0]

        def step():
            check_stop(run["id"])
            tests[0] += 1
            report(run["id"], "Measuring quality · test %d" % tests[0], min(0.95, (tests[0] - 1) / quality.SEARCH_STEPS))
        choice = quality.search(ffmpeg, op["source"], media, op["dimensions"], rule["codec"], encoder, rule["vmaf"],
                                PRIVATE / ("quality-" + op["id"]), step, lambda: check_stop(run["id"]))
        # Same file and settings give the same answer; later previews and runs reuse it.
        records.put("qualitySearch", key, {k: choice[k] for k in ("crf", "vmaf", "mbps", "reached")})
    op.update(crf=choice["crf"], vmaf=choice["vmaf"], mbps=choice["mbps"], measuredWith=encoder)
    reason = visual_skip_reason(choice, media, rule)
    if reason:
        raise Skipped(reason)


def same_file(completed, op):
    """Whether a remembered outcome belongs to this exact source file."""
    return bool(completed.get("quickHash")) and completed["quickHash"] == op["quickHash"]


def rules_digest(rules):
    # Scheduling limits are fixed for the duration of a run and do not change output bytes.
    # Rules saved with the audio action or All scenes compare in their current form.
    return digest([{key: value for key, value in rule.items() if key != "maxFiles"} for rule in map(fit_rule, rules)])


def rules_changed(run):
    """A run started before rules were converted stored its digest of the old form; its rules still compare."""
    current = rules_digest(settings()["rules"])
    return current != run["rulesDigest"] and current != rules_digest(run["settings"]["rules"])


def revalidate(client, run, op):
    if rules_changed(run):
        raise PluginError("Rules changed. Discard this output and generate a new preview.")
    scene = client.scene(op["sceneId"])
    if not scene or sorted(str(f["id"]) for f in scene["files"]) != op["sceneFiles"]:
        raise PluginError("Scene files changed since preview")
    current = next((f for f in scene["files"] if str(f["id"]) == op["fileId"]), None)
    if op["sceneFiles"]:
        changed = not current or current["path"] != op["source"] or identity(op["source"]) != op["identity"]
        if not changed and op.get("quickHash"):
            work = parallel.current.get()
            with work.budget.slots(hashes=1) if work else nullcontext():
                changed = quick_hash(op["source"]) != op["quickHash"]
        if not changed and op.get("sourceHash"):
            changed = hash_file(run["id"], op["source"], "Checking original file contents") != op["sourceHash"]
        if changed:
            raise PluginError("Original changed since preview; it has been retained")
        if not op.get("sourceHash"):
            # First check in a run: fingerprint the whole original now, before
            # anything is encoded or replaced; replacement and recovery use it.
            op["sourceHash"] = hash_file(run["id"], op["source"], "Checking original file contents")
    rule = winning_rule(client, run["settings"]["rules"], op["sceneId"], is_audio(op["rule"]))
    if not rule:
        raise PluginError("Scene no longer matches its rule")
    if rule["id"] != op["rule"]["id"]:
        raise PluginError("Winning rule changed since preview")
    # Refresh ownership immediately before a destructive operation.
    if client.has_shared_files(op["sceneId"], op["sceneFiles"]):
        raise PluginError("A file is now shared with another scene")


def op_mbps(op):
    # Runs planned before quality presets stored only the rule's custom Mbps.
    return float(op.get("mbps") or op["rule"]["mbps"])


def command_for(ffmpeg, op, output, encoder):
    rule, media = op["rule"], op["media"]
    command = [ffmpeg, "-hide_banner", "-v", "error", "-nostdin", "-n", "-noautorotate", "-i", op["source"],
               "-map", "0", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy", "-c:v:0", encoder]
    if op["muxer"] == "mp4" and timecode_streams(media):
        # FFmpeg cannot copy codec-none tmcd packets into MP4. Recreate the
        # single continuous track from its verified timecode and frame rate.
        # MOV instead copies the original track through the normal -map 0.
        timecode, _ = mp4_timecode(media)
        command += ["-map", "-0:d", "-metadata:s:v:0", "timecode=" + timecode, "-write_tmcd", "1"]
    work = parallel.current.get()
    if work:
        if work.limits["profile"] != "sequential":
            decode = min(work.limits["decode"], work.limits["threads"]) if encoder.startswith("lib") else work.limits["decode"]
            if encoder == "copy":
                decode = 1
            command[1:1] = ["-threads", str(decode), "-filter_threads", str(max(1, decode // 2))]
            command += ["-threads:v:0", str(work.limits["threads"] if encoder.startswith("lib") else 1)]
        command += parallel.gpu_args(encoder)
    if encoder != "copy":
        if op.get("crf") is not None:
            # Constant quality, capped at the source bitrate so it never grows.
            command += quality.quality_args(encoder, op["crf"], media.get("bitrate") or None)
        else:
            command += ["-b:v:0", str(int(op_mbps(op) * 1e6))]
        if op["dimensions"] != [media["width"], media["height"]]:
            command += ["-filter:v:0", "scale={}:{}".format(*op["dimensions"])]
        command += quality.keyframe_args(encoder)
    # -map 0 keeps the input's order, so the n-th audio input is output a:n.
    # WMA's millisecond timestamps jitter; once decoded they can step back a
    # few milliseconds, so aresample keeps the converted audio's clock steady.
    audio = [s for s in media["streams"] if s.get("codec_type") == "audio"]
    for number, stream in enumerate(audio):
        if output_codec(stream, rule) != stream.get("codec_name"):
            command += ["-c:a:%d" % number, "aac", "-b:a:%d" % number, str(aac_bitrate(stream)),
                        "-filter:a:%d" % number, "aresample=async=1"]
    if encoder.startswith("lib"):
        command += ["-preset", "medium"]
    if op["muxer"] in ("mp4", "mov"):
        command += ["-movflags", "+faststart"]
    return command + ["-progress", "pipe:1", "-f", op["muxer"], str(output)]


def encode(client, run, op):
    work = parallel.current.get()
    limits = work.limits
    ffmpeg, ffprobe = client.tool("ffmpeg"), client.tool("ffprobe")
    output = Path(op["output"])
    rule = op["rule"]
    codec, preference = rule["codec"], rule["encoder"]
    audio_only = is_audio(rule)
    selected = "cpu" if audio_only else cached_encoder(ffmpeg, rule)
    policy = fallback_policy(preference, work)
    op["fallback"] = not audio_only and preference not in ("cpu", "auto") and selected == "cpu"
    duration = op["media"]["duration"]
    for attempt in parallel.attempt_hardware(policy == "wait" and selected != "cpu", lambda: check_stop(run["id"])):
        try:
            op["encoder"] = "copy" if audio_only else ENCODERS[codec][selected]
            if rule.get("quality") == "visual" and op.get("measuredWith") != op["encoder"] and not audio_only:
                measure_quality(ffmpeg, run, op, op["encoder"])
            resource = "audio" if audio_only else "software" if selected == "cpu" else "hardware"
            threads = 1 if audio_only else limits["threads"] if selected == "cpu" else limits["decode"]
            stage = "Converting audio" if audio_only else "Encoding (CPU fallback)" if op["fallback"] else "Encoding"
            with work.stage(stage, ffmpeg=1, cpu=threads, **{resource: 1}):
                run_process(command_for(ffmpeg, op, output, op["encoder"]), run["id"], stage, duration)
            break
        except (Cancelled, Skipped):
            raise
        except PluginError as error:
            message = str(error).lower()
            hardware_failure = any(word in message for word in ("device", "nvenc", "cuda", "amf", "mfx", "qsv", "encoder"))
            if (selected == "cpu" or policy == "fail" or not hardware_failure or
                    any(word in message for word in ("no space", "permission denied", "invalid data"))):
                raise
            output.unlink(missing_ok=True)
            if policy == "wait":
                work.report("Waiting for hardware")
                continue
            op.update(encoder=ENCODERS[codec]["cpu"], fallback=True)
            if rule.get("quality") == "visual":
                measure_quality(ffmpeg, run, op, op["encoder"])
            with work.stage("CPU fallback", ffmpeg=1, cpu=limits["threads"], software=1):
                run_process(command_for(ffmpeg, op, output, op["encoder"]), run["id"], "Encoding (CPU fallback)", duration)
            break
    else:
        raise PluginError("Hardware encoder still unavailable after one minute")
    with work.stage("Checking encoded file details", probes=1):
        report(run["id"], "Checking encoded file details", None)
        result = probe(ffprobe, output, lambda: check_stop(run["id"]))
    original = op["media"]
    if [result["width"], result["height"]] != op["dimensions"] or abs(result["duration"] - original["duration"]) > max(0.25, original["duration"] * 0.001):
        raise PluginError("Output dimensions or duration failed validation")
    def streams(media, codec=lambda s: s.get("codec_name")):
        # Regenerated MP4 timecode follows the copied audio/subtitle streams.
        ordinary = [(s["codec_type"], codec(s) if s["codec_type"] != "video" else "video")
                    for s in media["streams"] if s["codec_type"] != "data"]
        data = [(s["codec_type"], s.get("codec_name"), s.get("codec_tag_string"), s.get("tags", {}).get("timecode"))
                for s in media["streams"] if s["codec_type"] == "data"]
        return ordinary + data
    if streams(result) != streams(original, lambda s: output_codec(s, rule)) or len(result["chapters"]) != len(original["chapters"]):
        raise PluginError("Output stream/chapters preservation failed validation")
    if op["muxer"] == "mp4" and timecode_streams(original):
        if mp4_timecode(result) != mp4_timecode(original):
            raise PluginError("Output timecode preservation failed validation")
    # Conversions at the original bitrate ("Same bitrate", or a target above
    # the original) and audio-only conversions are not required to shrink.
    converting = op["rule"].get("quality") == "source" or op.get("convert") or audio_only
    if not converting and output.stat().st_size >= op["identity"]["size"]:
        # Constant-quality sizes are only known after encoding; remember the
        # outcome so later previews skip this file with the same settings.
        records.put("completed", completed_key(op),
                              {"hash": op["sourceHash"], "quickHash": op.get("quickHash"), "actionKey": op["actionKey"], "notSmaller": True})
        raise PluginError("Output is not smaller; original retained")
    if not converting and op["rule"]["action"] == "reencode" and (not result["bitrate"] or result["bitrate"] >= original["bitrate"]):
        raise PluginError("Could not validate a lower video bitrate")
    threads = limits["decode"]
    decode = [] if limits["profile"] == "sequential" else ["-threads", str(threads), "-filter_threads", "1"]
    with work.stage("Validating", validation=1, ffmpeg=1, cpu=threads):
        run_process([ffmpeg, "-v", "error", "-xerror", "-nostdin", *decode, "-i", str(output), "-map", "0:v", "-map", "0:a?",
                     "-progress", "pipe:1", "-f", "null", "-"], run["id"], "Validating", original["duration"])
    op.update(outputHash=hash_file(run["id"], output, "Checking encoded file contents"),
              outputMedia=result, outputSize=output.stat().st_size, status="validated")

def cleanup_output(op):
    if not op.get("output"):
        return
    path = Path(op["output"])
    if path.name != ".dirty-tasks-" + op["id"] + ".tmp":
        raise PluginError("Unrecognized temporary output")
    path.unlink(missing_ok=True)


def discard_outputs(op):
    """Keep the journaled path until deletion succeeds, even for failed encodes."""
    try:
        cleanup_output(op)
    except OSError:
        op["cleanupPending"] = True
        return False
    op.pop("cleanupPending", None)
    return True


def commit(client, run, op):
    revalidate(client, run, op)
    check_cancel(run["id"])
    output, destination = Path(op["output"]), Path(op["destination"])
    if hash_file(run["id"], output, "Rechecking encoded file contents") != op["outputHash"]:
        raise PluginError("Encoded output changed; original retained")
    check_stop(run["id"])
    op["status"] = "publishing"
    save("run", run)
    # Windows rename is atomic and refuses an occupied destination. On POSIX,
    # link publishes exclusively (rename would replace an unrelated file).
    # Both names are journaled before publication for interrupted cleanup.
    if os.name == "nt":
        os.rename(output, destination)
    else:
        os.link(output, destination)
    cleanup_output(op)
    op["status"] = "reconciling"
    transition_run(run, "reconciling", save)
    report(run["id"], "Indexing encoded file", None)
    op["scanJob"] = str(client.scan(destination))
    save("run", run)
    client.queue(PLUGIN_ID, {"mode": "finalize", "id": run["id"]}, "DirtyTasks: encoding: attach encoded file")


def automatic_rules(kind, rule_ids=None):
    """Enabled rules for an automatic trigger; a schedule names the rules whose slot is due."""
    return [r for r in settings()["rules"] if r.get("enabled") and r.get("trigger") == kind
            and (kind != "schedule" or str(r["id"]) in (rule_ids or []))]


def queue_pending(client):
    for key in ("pending", "pending:scan", "pending:identify", "pending:schedule"):
        pending = records.get("control", key)
        if pending and pending.get("trigger"):
            kind = pending.get("automationTrigger", "scan")
            if automatic_rules(kind, pending.get("ruleIds")):
                client.queue(PLUGIN_ID, {"mode": "pendingAutomatic", "trigger": pending["trigger"], "automationTrigger": kind,
                                         **({"ruleIds": pending["ruleIds"]} if kind == "schedule" else {})},
                             "DirtyTasks: encoding: pending automatic evaluation")
            records.put("control", key, {"trigger": None}, expected=pending["_revision"])


def prepare_file(client, run, op, budget):
    # This private copy is never written to the run journal by a file thread.
    work = parallel.Work(budget, op)
    with work.bind():
        try:
            check_stop(run["id"])
            work.report("Checking source")
            revalidate(client, run, op)
            encode(client, run, op)
        except Cancelled as error:
            budget.abort(error)
            raise
        except Skipped as skipped:
            op.update(status="unchanged", reason=str(skipped))
        except Exception as error:
            op.update(status="failed", reason=str(error))
        if op["status"] in ("failed", "unchanged"):
            discard_outputs(op)
        return op


def prepare_batch(client, run, batch, limits):
    # Persist every temporary name before starting any children. After interruption
    # recovery knows exactly which unpublished files it may discard.
    budget = parallel.Budget(limits)
    available = []
    for op in batch:
        path = Path(op["source"]).with_name(".dirty-tasks-" + op["id"] + ".tmp")
        if os.path.lexists(path):
            op.update(status="failed", reason="Temporary output is occupied")
            continue
        op.update(status="encoding", output=str(path))
        available.append(op)
    save("run", run)
    batch = available
    if not batch:
        return
    with ThreadPoolExecutor(max_workers=len(batch)) as pool:
        pending = {pool.submit(prepare_file, client, run, dict(op), budget): op for op in batch}
        last = 0
        try:
            while pending:
                done, _ = wait(pending, timeout=0.25, return_when=FIRST_COMPLETED)
                if budget.error:
                    raise budget.error
                check_stop(run["id"])
                for future in done:
                    target = pending.pop(future)
                    target.update(future.result())
                    with budget.condition:
                        budget.active.pop(target["id"], None)
                if done:
                    save("run", run)
                if pending and (done or time.monotonic() - last >= 0.75):
                    snapshot = budget.snapshot()
                    # Preserve Stash's progress channel. Only the coordinator writes to stderr.
                    fractions = sum(item["progress"] or 0 for item in snapshot["active"])
                    fraction = min(1, (len(batch) - len(pending) + fractions) / len(batch))
                    print("\x01p\x02" + str(fraction), file=sys.stderr, flush=True)
                    records.put("progress", run["id"], dict(snapshot, stage="Preparing files",
                                progress=fraction, heartbeat=time.time(), pid=os.getpid()))
                    last = time.monotonic()
        except BaseException as error:
            budget.abort(error)
            raise


def check_trigger(run, op):
    if run["automatic"] and get_section("execution")["encoding"].get(str(op["rule"]["id"]), "manual") != run.get("automationTrigger", "scan"):
        raise Cancelled("Rule trigger changed")


def save_run_outcome(run, status, reason):
    run_id = run["id"]
    if records.get("cancel", run_id):
        status = "cancelled"
    if status == "paused":
        run.setdefault("pausedAt", time.time())
    locked = 0
    for op in run["operations"]:
        unfinished = op["status"] in ("encoding", "validated")
        # A failed or skipped file can also have a locked partial output.
        # Keep its outcome and let successful neighbours finish attaching.
        if unfinished or op.get("cleanupPending"):
            if not discard_outputs(op):
                locked += 1
                continue
        if unfinished:
            op["status"] = "ready"
        if status == "cancelled" and op["status"] == "ready":
            op.update(status="cancelled", reason=reason or "Cancelled; original retained")
    if locked:
        run["pendingStop"] = {"status": status, "reason": reason}
        run["error"] = ("Could not remove temporary files (%d). Close any applications using them, "
                        "then choose Retry recovery to finish cleanup." % locked)
        transition_run(run, "recovery", save)
    else:
        run.pop("pendingStop", None)
        run.pop("error", None)
        if status == "failed":
            run["error"] = reason
        transition_run(run, status, save)


def finish_run(client, run, status, reason=None):
    """Finish only after workers have exited and there is no publication to complete."""
    run_id = run["id"]
    if run.get("pendingStop"):
        # Another tab may already have completed cleanup and resumed the run.
        # Check the revision under an exclusive reservation before touching any path.
        reservation.acquire("encoding", run_id, exclusive=True)
        try:
            if get("run", run_id)["_revision"] != run["_revision"]:
                raise PluginError("This operation changed in another session. Refresh and retry.")
            save_run_outcome(run, status, reason)
        finally:
            reservation.release("encoding", run_id)
    else:
        save_run_outcome(run, status, reason)
        reservation.release("encoding", run_id)
    records.put("pause", run_id, {"requested": False})
    reservation.queue_pending(client)
    if run["status"] in TERMINAL:
        queue_pending(client)


def worker(client, run_id):
    run = get("run", run_id)
    run.setdefault("started", time.time())
    if not transition_run(run, "running", save, expected="queued"):
        return run
    reservation.acquire("encoding", run_id)
    try:
        try:
            limits = parallel.limits_for(run["settings"])
        except PluginError as error:
            finish_run(client, run, "failed", str(error))
            return run
        while True:
            check_stop(run_id)
            # Finish each validated batch through Stash's existing scan/finalize
            # hand-off, with at most one published but unattached output.
            op = next((item for item in run["operations"] if item["status"] == "validated"), None)
            if op:
                check_trigger(run, op)
                try:
                    commit(client, run, op)
                    return run
                except Cancelled:
                    raise
                except Exception as error:
                    op["reason"] = str(error)
                    if op["status"] in ("publishing", "reconciling", "attaching"):
                        transition_run(run, "recovery", save)
                        return run
                    discard_outputs(op)
                    op["status"] = "failed"
                    save("run", run)
                    continue
            batch, blocked = parallel.select_batch(run["operations"], limits)
            if batch:
                for item in batch:
                    check_trigger(run, item)
                try:
                    prepare_batch(client, run, batch, limits)
                except OSError as error:
                    run["error"] = str(error)
                    transition_run(run, "recovery", save)
                    return run
                continue
            if blocked and limits["waitForSpace"]:
                for item in blocked:
                    check_trigger(run, item)
                if rules_changed(run):
                    raise Cancelled("Rules changed while waiting for disk space")
                report(run_id, "Waiting for free disk space", None)
                for _ in range(10):
                    check_stop(run_id)
                    time.sleep(0.5)
                continue
            for item in blocked:
                item.update(status="failed", reason="Insufficient temporary disk space")
            finish_run(client, run, "completed")
            break
    except Paused:
        finish_run(client, run, "paused")
    except Cancelled as error:
        finish_run(client, run, "cancelled", str(error))
    return run


def finalize(client, run_id):
    run = get("run", run_id)
    if not transition_run(run, "finalizing", save, expected="reconciling"):
        return run
    op = next(o for o in run["operations"] if o["status"] in ("reconciling", "attaching"))
    try:
        target = Path(op["destination"])
        if not target.is_file() or hash_file(run["id"], target, "Checking indexed file contents") != op["outputHash"]:
            raise PluginError("Encoded file changed before attachment; original retained")
        # Preserve the original association as well as every pre-existing file.
        before = client.scene(op["sceneId"])
        if not before or not set(op["sceneFiles"]).issubset(str(f["id"]) for f in before["files"]):
            raise PluginError("Original scene associations changed before attachment")
        op["status"] = "attaching"
        save("run", run)
        report(run["id"], "Attaching encoded file", None)
        attached = client.attach(op["sceneId"], target)
        if int(attached["size"]) != target.stat().st_size or [int(attached["width"]), int(attached["height"])] != op["dimensions"]:
            raise PluginError("Stash has not indexed the expected encoded file")
        file_id = str(attached["id"])
        records.put("generated", file_id, {"sourceFileId": op["fileId"], "actionKey": op["actionKey"], "outputHash": op["outputHash"]})
        records.put("completed", completed_key(op), {"hash": op["sourceHash"], "quickHash": op["quickHash"],
                    "actionKey": op["actionKey"], "outputFileId": file_id})
        op.update(status="completed", outputFileId=file_id, addedBytes=op["outputSize"], actualSavings=0)
        # Later original files in this same scene now legitimately include our output.
        for other in run["operations"]:
            if other["sceneId"] == op["sceneId"] and file_id not in other["sceneFiles"]:
                other["sceneFiles"] = sorted(other["sceneFiles"] + [file_id])
        transition_run(run, "queued", save)
        client.queue(PLUGIN_ID, {"mode": "worker", "id": run_id}, "DirtyTasks: encoding: next file")
    except Exception as error:
        run["status"] = "recovery"
        op["reason"] = str(error)
        save("run", run)
    return run


def skip_reasons(operations):
    """Count why files were not planned, across every page of the record."""
    counts = {}
    for o in operations:
        if o["status"] in ("blocked", "unchanged", "manual"):
            # Probe errors append tool output after a colon; group by the summary.
            reason = str(o.get("reason") or o["status"]).split(":", 1)[0].strip()
            counts[reason] = counts.get(reason, 0) + 1
    return sorted(([reason, count] for reason, count in counts.items()), key=lambda item: (-item[1], item[0]))


def eta(progress, now=None):
    """Seconds left in a preview from its pace so far, once there is enough to go on.

    Preview progress is one 0-1 fraction for the whole plan. Runs instead
    estimate the remaining time from the number of files processed.
    """
    fraction, started = progress.get("progress") or 0, progress.get("started")
    elapsed = (now or time.time()) - (started or 0)
    # Half a percent and half a minute: rough at first, but it tightens as it goes.
    if not started or fraction < 0.005 or elapsed < 30:
        return None
    return round(elapsed * (1 - fraction) / fraction)


def public_record(record, page=1):
    result = {k: v for k, v in record.items() if k not in ("operations", "settings", "_revision")}
    operations = record.get("operations", [])
    page = max(1, int(page))
    result.update(total=len(operations), page=page, pages=max(1, math.ceil(len(operations) / 25)),
                  counts={state: sum(o["status"] == state for o in operations) for state in set(o["status"] for o in operations)},
                  estimatedSavings=sum(o.get("savings", 0) for o in operations if o["status"] == "ready"),
                  readyActions={action: sum(o["status"] == "ready" and (action == "audio") == is_audio(o["rule"]) and
                                            (action == "audio" or o["rule"]["action"] == action) for o in operations)
                                for action in ("resize", "reencode", "audio")},
                  actualSavings=sum(o.get("actualSavings", 0) for o in operations),
                  addedBytes=sum(o.get("addedBytes", 0) for o in operations),
                  originalBytes=original_bytes(operations),
                  skipReasons=skip_reasons(operations),
                  operations=[{k: o.get(k) for k in ("id", "sceneId", "title", "fileId", "source", "destination", "status", "reason", "savings", "dimensions", "mbps", "crf", "vmaf", "convert", "identity", "media", "rule", "actualSavings", "outputSize", "addedBytes")} for o in operations[(page - 1) * 25:page * 25]])
    result["progress"] = records.get("progress", record["id"]) if record["status"] in ("running", "planning", "reconciling", "finalizing") else None
    if "rulesDigest" in record and record["status"] not in TERMINAL:
        elapsed = (record.get("pausedAt") or time.time()) - record.get("started", time.time()) - record.get("pausedSeconds", 0)
        completed = result["counts"].get("completed", 0)
        processed = completed + result["counts"].get("failed", 0) + result["counts"].get("unchanged", 0)
        if elapsed > 0 and processed:
            result["filesPerHour"] = round(3600 * processed / elapsed, 2)
            result["remainingSeconds"] = round(elapsed * (len(operations) - processed) / processed)
        if result["progress"] and result["progress"].get("limits"):
            result["parallelism"] = result["progress"]["limits"]["files"]
    if result["progress"] and "rulesDigest" not in record:
        result["progress"]["eta"] = eta(result["progress"])
    if "rulesDigest" not in record and record["status"] in ("queued", "planning"):
        result["cancelRequested"] = bool(records.get("cancel", record["id"]))
    if "rulesDigest" in record and record["status"] not in TERMINAL | {"paused"}:
        result["pauseRequested"] = bool((records.get("pause", record["id"]) or {}).get("requested"))
    return result


def original_bytes(operations):
    """Size of the originals that have an encoded version, to compare with addedBytes."""
    return sum((o.get("identity") or {}).get("size", 0) for o in operations if o.get("addedBytes"))


def start_run(client, preview, args, automatic=False, trigger=None):
    current = settings()
    if preview["status"] != "ready" or rules_digest(current["rules"]) != rules_digest(preview["settings"]["rules"]):
        raise PluginError("Preview is not ready or rules changed")
    excluded = set(str(x) for x in args.get("excludedScenes", []))
    rules = {rule["id"]: rule for rule in current["rules"]}
    run = {"id": uuid.uuid4().hex, "status": "queued", "created": time.time(), "settings": current,
           "rulesDigest": rules_digest(current["rules"]), "automatic": automatic,
           "automationTrigger": preview.get("automationTrigger"),
           "operations": [dict(o, rule=rules[o["rule"]["id"]]) for o in preview["operations"]
                          if o["status"] == "ready" and o["sceneId"] not in excluded]}
    reservation.acquire("encoding", run["id"])
    try:
        result = records.claim_run(run, trigger)
    except Exception:
        reservation.release("encoding", run["id"])
        raise
    if result.get("duplicate") or result.get("coalesced"):
        reservation.release("encoding", run["id"])
        return result
    # A used preview is not offered again when the panel reopens.
    preview["runId"] = run["id"]
    save("preview", preview)
    try:
        client.queue(PLUGIN_ID, {"mode": "worker", "id": run["id"]}, "DirtyTasks: encoding: apply rules")
    except Exception:
        stored = get("run", run["id"])
        transition_run(stored, "failed", save)
        reservation.release("encoding", run["id"])
        raise
    return result


def tasks_active(client):
    """Whether any DirtyCompactor task is queued or running in Stash.

    Stash prefixes task descriptions, e.g. "Running plugin task: DirtyCompactor: ...".
    """
    state = client.call("{jobQueue{id description status}}")
    jobs = state.get("jobQueue")
    if "jobQueue" not in state or (jobs is not None and not isinstance(jobs, list)):
        raise PluginError("Could not check the encoding task status. Try again.")
    return any(j.get("status") not in ("FINISHED", "FAILED", "CANCELLED")
               and "DirtyTasks: encoding:" in str(j.get("description", "")) for j in jobs or [])


def park_stranded(client, run):
    """Pause a queued or running run that no Stash task is running, for example after a restart.

    It then stops holding the file lock and can be resumed or cancelled. A run with an encoded
    file still waiting to be attached keeps the lock until it is recovered.
    """
    if run["status"] not in ("queued", "running"):
        return False
    if any(op["status"] in ("publishing", "reconciling", "attaching") for op in run["operations"]):
        return False
    if tasks_active(client):
        return False
    finish_run(client, run, "paused")
    return True


def release_stranded(client):
    """Free the file lock from an encoding run that no Stash task is running; return that run."""
    raw = storage.get_metadata(reservation.NAMESPACE, "active")
    current = json.loads(raw) if raw else {}
    owner = current.get("owner", "") if current.get("kind") == "encoding" else ""
    # File actions ("run:action") change files and keep their own explicit recovery.
    run = records.get("run", owner) if owner and ":" not in owner else None
    return run if run and park_stranded(client, run) else None


def recover(client, run):
    if run["status"] in TERMINAL:
        raise PluginError("This run does not need recovery")
    if tasks_active(client):
        raise PluginError("Encoding tasks are still queued or running")
    if run.get("pendingStop"):
        finish_run(client, run, **run["pendingStop"])
        return run
    reservation.acquire("encoding", run["id"])
    run.pop("error", None)
    # A pending publication always takes precedence over prepared neighbours.
    op = next((o for o in run["operations"] if o["status"] in ("publishing", "reconciling", "attaching")), None)
    if op:
        destination = Path(op["destination"])
        if destination.exists():
            if file_hash(destination) != op.get("outputHash"):
                raise PluginError("Destination is occupied by another file; it has been retained")
            if not discard_outputs(op):
                raise PluginError("Temporary output is in use. Close the application using it and retry attachment.")
            op["status"] = "reconciling"
            transition_run(run, "reconciling", save)
            op["scanJob"] = str(client.scan(destination))
            save("run", run)
            client.queue(PLUGIN_ID, {"mode": "finalize", "id": run["id"]}, "DirtyTasks: encoding: retry attachment")
            return run
        # Publication did not leave a destination. Treat its temp as interrupted.
        op["status"] = "encoding"
    for item in run["operations"]:
        if item["status"] == "encoding":
            if not discard_outputs(item):
                # No publication is pending. Release the files while the user
                # closes the application holding the interrupted output.
                finish_run(client, run, "paused")
                return run
            item["status"] = "ready"
    transition_run(run, "queued", save)
    client.queue(PLUGIN_ID, {"mode": "worker", "id": run["id"]}, "DirtyTasks: encoding: resume")
    return run


def capabilities_handler(client, args):
    return capabilities(client)


def queue_preview(client, args):
    preview = {
        "id": uuid.uuid4().hex,
        "status": "queued",
        "settings": settings(),
        "automatic": bool(args.get("automatic")),
        "created": time.time(),
    }
    save("preview", preview)
    client.queue(PLUGIN_ID, {"mode": "plan", "id": preview["id"]}, "DirtyTasks: encoding: calculate preview")
    return {"id": preview["id"]}


def plan_preview(client, args):
    preview = get("preview", args["id"])
    try:
        preview["status"] = "planning"
        save("preview", preview)
        build_preview(client, preview)
    except Cancelled:
        preview = get("preview", args["id"])
        preview["status"] = "cancelled"
        save("preview", preview)
    except Exception as error:
        preview.update(status="failed", error=str(error))
        save("preview", preview)
    return {"id": preview["id"]}


def latest_preview(client, args):
    for preview in records.list_records("preview", limit=20):
        if preview.get("automatic"):
            continue
        if preview.get("runId") or preview.get("status") in ("discarded", "cancelled", "failed"):
            return None
        return {"id": preview["id"]} if rules_digest(preview["settings"]["rules"]) == rules_digest(settings()["rules"]) else None
    return None


def discard_preview(client, args):
    preview = get("preview", args["id"])
    if preview["status"] in ("queued", "planning"):
        raise PluginError("Cancel the preview before discarding it")
    preview["status"] = "discarded"
    save("preview", preview)
    return {"id": preview["id"]}


def reconcile_stopped_preview(client, preview):
    if preview["status"] in ("queued", "planning") and not tasks_active(client):
        # Stash restarted or the task was stopped from its task queue.
        preview.update(status="failed", error="The preview task stopped before finishing. Run Preview again.")
        save("preview", preview)


def get_preview(client, args):
    preview = get("preview", args["id"])
    reconcile_stopped_preview(client, preview)
    return public_record(preview, args.get("page", 1))


def start_run_handler(client, args):
    return start_run(client, get("preview", args["id"]), args)


def handle_automatic_trigger(client, args):
    mode = args.get("mode")
    kind = args.get("automationTrigger") or "scan"
    if kind not in ("scan", "identify", "schedule"):
        raise PluginError("A Scan, Identify or schedule trigger is required")
    rule_ids = [str(item) for item in args.get("ruleIds") or []] if kind == "schedule" else None
    scheduled = {"ruleIds": rule_ids} if kind == "schedule" else {}
    if not automatic_rules(kind, rule_ids):
        return {"paused": True}
    if mode == "startAutomaticRun":
        if storage.internal_scan_check(args.get("jobId"), args.get("startTime")):
            return {"internal": True}
        if not args.get("startTime") or not args.get("jobId"):
            raise PluginError("Completed job identity is required")
        trigger = digest([kind, str(args["jobId"]), args["startTime"]])
        previous_trigger = records.get("trigger", trigger)
        if previous_trigger and previous_trigger.get("queued") is not False:
            return {"duplicate": True}
        # Queue planning, never do expensive probing in the browser request.
        claim = records.put("trigger", trigger, {"queued": True}, expected=previous_trigger["_revision"] if previous_trigger else -1)
        try:
            client.queue(PLUGIN_ID, {"mode": "pendingAutomatic", "trigger": trigger, "automationTrigger": kind, **scheduled},
                         "DirtyTasks: encoding: " + ("scheduled evaluation" if kind == "schedule" else "automatic evaluation"))
        except Exception:
            records.put("trigger", trigger, {"queued": False, "error": "Queue failed"})
            raise
        return claim
    def defer():
        # Waiting scheduled slots add up to one evaluation of all their rules.
        waiting = records.get("control", "pending:" + kind) or {}
        if kind == "schedule" and waiting.get("trigger"):
            scheduled["ruleIds"] = sorted(set(waiting.get("ruleIds") or []) | set(rule_ids))
        records.put("control", "pending:" + kind, {"trigger": args["trigger"], "automationTrigger": kind, **scheduled})
        return {"coalesced": True}
    file_work = storage.get_metadata(reservation.NAMESPACE, "active")
    if file_work and json.loads(file_work).get("kind") == "organization":
        return defer()
    active = records.get("control", "active")
    if active:
        current = get("run", active["id"])
        if current["status"] not in TERMINAL:
            return defer()
    preview = {
        "id": uuid.uuid4().hex,
        "status": "planning",
        "settings": settings(),
        "automatic": True,
        "automationTrigger": kind,
        **scheduled,
        "created": time.time(),
    }
    save("preview", preview)
    build_preview(client, preview)
    return start_run(client, preview, {}, automatic=True)


def run_worker(client, args):
    return public_record(worker(client, args["id"]))


def finalize_handler(client, args):
    return public_record(finalize(client, args["id"]))


def get_run(client, args):
    run = get("run", args["id"])
    result = public_record(run, args.get("page", 1))
    action = run.get("fileAction") or {}
    if action.get("mode") == "deleteOriginals" and action.get("status") == "running":
        progress = records.get("fileActionProgress", run["id"])
        if progress and progress["actionId"] == action["id"]:
            result["fileAction"] = dict(action, progress=progress["detail"])
    try:
        result["fileActions"] = available_file_actions(client, run)
    except Exception:
        result["fileActions"] = {"makePrimary": False, "deleteOriginals": False,
                                 "error": "Could not check available files. Retrying…"}
    return result


def list_runs(client, args):
    return [{"id": run["id"], "status": run["status"], "created": run["created"], "automatic": run["automatic"],
             "addedBytes": sum(o.get("addedBytes", 0) for o in run["operations"]),
             "originalBytes": original_bytes(run["operations"]),
             "counts": {"completed": sum(o["status"] == "completed" for o in run["operations"])}}
            for run in records.list_records("run")]


def cancel_preview(client, args):
    records.put("cancel", args["id"], {"requested": True})
    return {"requested": True}


def cancel_run(client, args):
    run = get("run", args["id"])
    if run["status"] in TERMINAL:
        return {"requested": False}
    records.put("cancel", run["id"], {"requested": True})
    # Without a Stash task nothing would see the request, so stop a stranded run here.
    if park_stranded(client, run):
        return {"requested": True}
    if run["status"] == "paused":
        finish_run(client, run, "cancelled")
    elif run["status"] == "recovery" and not tasks_active(client):
        op = next((o for o in run["operations"] if o["status"] in ("publishing", "reconciling", "attaching")), None)
        if run.get("pendingStop") or (op and Path(op["destination"]).is_file() and file_hash(op["destination"]) == op.get("outputHash")):
            recover(client, run)
        else:
            if op:
                # Publication failed or the destination belongs to someone else.
                # Only the journaled temporary file may be discarded.
                op["status"] = "encoding"
            finish_run(client, run, "cancelled")
    # Published files are retained and attachment finishes before stopping.
    return {"requested": True}


def pause_run(client, args):
    run = get("run", args["id"])
    if run["status"] in TERMINAL or run["status"] == "paused":
        return {"requested": False}
    if run["status"] == "recovery":
        raise PluginError("Retry recovery or cancel the run before pausing it")
    # The encoder stops at its next check; a published file finishes attaching first.
    records.put("pause", run["id"], {"requested": True})
    # Without a Stash task nothing would see the request, so a stranded run pauses now
    # and organization that waited for the files starts.
    park_stranded(client, run)
    return {"requested": True}


def resume_run(client, args):
    run = get("run", args["id"])
    if run["status"] != "paused":
        raise PluginError("This run is not paused")
    reservation.acquire("encoding", run["id"])
    records.put("pause", run["id"], {"requested": False})
    if "pausedAt" in run and "started" in run:
        run["pausedSeconds"] = run.get("pausedSeconds", 0) + max(0, time.time() - run.pop("pausedAt"))
    run.pop("pausedAt", None)
    transition_run(run, "queued", save)
    client.queue(PLUGIN_ID, {"mode": "worker", "id": run["id"]}, "DirtyTasks: encoding: resume")
    return {"id": run["id"]}


def recover_run(client, args):
    recover(client, get("run", args["id"]))
    return {"id": args["id"]}


def queue_file_action(client, args):
    run = get("run", args["id"])
    if run["status"] not in TERMINAL:
        raise PluginError("Finish or cancel this run before managing its files")
    if args["mode"] == "deleteOriginals" and args.get("confirmed") is not True:
        raise PluginError("Confirm deletion of this run's original files first")
    previous = run.get("fileAction") or {}
    if previous.get("status") in ("queued", "running"):
        if not args.get("retry") or tasks_active(client):
            raise PluginError("This run's file action is still active; recover it only if its Stash task has stopped")
        reservation.release("encoding", run["id"] + ":" + previous["id"])
    elif previous.get("id") and not tasks_active(client):
        # A process can stop after saving its final result but before releasing.
        reservation.release("encoding", run["id"] + ":" + previous["id"])
    if not any(o["status"] == "completed" and o.get("outputFileId") for o in run["operations"]):
        raise PluginError("This run has no completed encoded files")
    if not (args.get("retry") and previous.get("status") in ("queued", "running")):
        if not available_file_actions(client, run)[args["mode"]]:
            raise PluginError("No eligible files remain for this action")
    # Each action reserves file work independently. An explicit recovery checks
    # Stash's queue before releasing an interrupted action's exact reservation.
    action = {"id": uuid.uuid4().hex, "mode": args["mode"], "status": "queued",
              "changed": 0, "skipped": 0, "failed": 0, "reasons": []}
    run["fileAction"] = action
    owner = run["id"] + ":" + action["id"]
    reservation.acquire("encoding", owner)
    saved = False
    try:
        save("run", run)
        saved = True
        client.queue(PLUGIN_ID, {"mode": "runFileAction", "id": run["id"], "actionId": action["id"]},
                     "DirtyTasks: encoding: " + ("delete old files" if args["mode"] == "deleteOriginals" else "make new files primary"))
    except Exception:
        try:
            if saved:
                action["status"] = "failed"
                save("run", run)
        finally:
            reservation.release("encoding", owner)
        raise
    return public_record(run)


def encoded_file(scene, op, *, verify_hash=None):
    file = next((f for f in scene["files"] if str(f["id"]) == str(op["outputFileId"])), None)
    if not file or str(file["id"]) == str(op["fileId"]):
        raise PluginError("Encoded replacement is no longer attached")
    # Resolve by the recorded ID: organization may have moved either file.
    try:
        current = identity(file["path"])
        valid = current["size"] == op.get("outputSize") and current != op.get("invalidOutputIdentity")
        if verify_hash:
            if valid and op.get("outputHash") and verify_hash(file["path"]) != op["outputHash"]:
                # Remember a failed content check without rereading the file on
                # every UI poll. A changed file identity allows another attempt.
                op["invalidOutputIdentity"] = identity(file["path"])
                valid = False
            valid = valid and bool(op.get("outputHash"))
    except OSError:
        valid = False
    if not valid:
        raise PluginError("Encoded replacement is missing or changed")
    return file


def primary_candidate(scene, operations):
    if not scene["files"]:
        return None
    primary = str(scene["files"][0]["id"])
    candidates = []
    for op in operations:
        try:
            file = encoded_file(scene, op)
        except (PluginError, OSError):
            continue
        if str(file["id"]) == primary:
            return None
        candidates.append((op, file))
    return next((file for op, file in candidates if str(op["fileId"]) == primary),
                candidates[0][1] if candidates else None)


def original_file(scene, op, output_ids):
    source = next((f for f in scene["files"] if str(f["id"]) == str(op["fileId"])), None)
    if not source:
        raise PluginError("Original is already removed or no longer attached")
    if str(source["id"]) in output_ids:
        raise PluginError("Original is also a replacement in this job")
    current = identity(source["path"])
    if (not op.get("sourceHash") or not op.get("outputHash") or current == op.get("invalidSourceIdentity")
            or current["size"] != op["identity"]["size"]):
        raise PluginError("Original is missing or changed; retained")
    return source


def file_action_groups(run):
    groups = {}
    for op in run["operations"]:
        if op["status"] == "completed" and op.get("outputFileId"):
            groups.setdefault(str(op["sceneId"]), []).append(op)
    return groups


def available_file_actions(client, run):
    available = {"makePrimary": False, "deleteOriginals": False}
    if run["status"] not in TERMINAL or (run.get("fileAction") or {}).get("status") in ("queued", "running"):
        return available
    groups = file_action_groups(run)
    if not groups:
        return available
    for scene in client.file_action_scenes(groups):
        operations = groups[str(scene["id"])]
        if not available["makePrimary"] and primary_candidate(scene, operations):
            available["makePrimary"] = True
        if not available["deleteOriginals"]:
            output_ids = {str(op["outputFileId"]) for op in operations}
            for op in operations:
                try:
                    original_file(scene, op, output_ids)
                    encoded_file(scene, op)
                except (PluginError, OSError):
                    continue
                available["deleteOriginals"] = not client.has_shared_files(scene["id"], [str(f["id"]) for f in scene["files"]])
                break
        if all(available.values()):
            break
    return available


def run_file_action(client, args):
    run = get("run", args["id"])
    action = run.get("fileAction") or {}
    if action.get("id") != args.get("actionId") or action.get("status") != "queued":
        return public_record(run)
    action["status"] = "running"
    save("run", run)
    deleting = action["mode"] == "deleteOriginals"
    groups = file_action_groups(run)
    reasons = {}

    total = sum(map(len, groups.values())) if deleting else 0
    reporter = StashReporter()

    def deletion_progress(stage, progress=None, within_file=0):
        # The journal can be large. Update this small record independently,
        # and only use it for the matching action in get_run.
        processed = action["changed"] + action["skipped"] + action["failed"]
        records.put("fileActionProgress", run["id"], {"actionId": action["id"], "detail": {
            "current": processed + 1, "total": total, "stage": stage, "progress": progress}})
        reporter.progress((processed + within_file) / total)

    def verify_contents(path, stage, offset):
        return hash_with_progress(path, lambda fraction: deletion_progress(stage, fraction, offset + .45 * fraction))

    def note(reason, failed=False):
        action["failed" if failed else "skipped"] += 1
        reasons[reason] = reasons.get(reason, 0) + 1

    try:
        reservation.acquire("encoding", run["id"] + ":" + action["id"])
        for scene_id, operations in groups.items():
            if deleting:
                for op in operations:
                    try:
                        deletion_progress("Checking scene files")
                        scene = client.scene(scene_id)
                        if not scene:
                            raise PluginError("Scene no longer exists")
                        source = original_file(scene, op, {str(o["outputFileId"]) for o in operations})
                        replacement = encoded_file(scene, op, verify_hash=lambda path: verify_contents(
                            path, "Checking encoded replacement", 0))
                        try:
                            unchanged = (bool(op.get("sourceHash"))
                                         and identity(source["path"])["size"] == op["identity"]["size"]
                                         and verify_contents(source["path"], "Checking original file", .45) == op["sourceHash"])
                        except OSError:
                            raise PluginError("Original could not be read; retained")
                        if not unchanged:
                            try:
                                op["invalidSourceIdentity"] = identity(source["path"])
                            except (OSError, PluginError):
                                pass
                            raise PluginError("Original is missing or changed; retained")
                        deletion_progress("Finishing deletion in Stash", within_file=.9)
                        if client.has_shared_files(scene_id, [str(f["id"]) for f in scene["files"]]):
                            raise PluginError("Scene has shared files; originals retained")
                        if str(scene["files"][0]["id"]) == str(source["id"]):
                            client.set_primary(scene_id, replacement["id"])
                        client.delete_file(source["id"])
                        action["changed"] += 1
                    except PluginError as error:
                        note(str(error))
                    except Exception:
                        note("Could not delete an original; check Stash and retry", failed=True)
            else:
                try:
                    scene = client.scene(scene_id)
                    if not scene or not scene["files"]:
                        raise PluginError("Scene no longer exists or has no files")
                    replacement = primary_candidate(scene, operations)
                    if replacement is None:
                        note("No new file needs to become primary or its replacement is unavailable")
                    else:
                        client.set_primary(scene_id, replacement["id"])
                        action["changed"] += 1
                except PluginError as error:
                    note(str(error))
                except Exception:
                    note("Could not update a scene; check Stash and retry", failed=True)
            action["reasons"] = sorted(([reason, count] for reason, count in reasons.items()), key=lambda item: (-item[1], item[0]))
            save("run", run)
        action["status"] = "completed"
        save("run", run)
        if deleting:
            reporter.progress(1)
    finally:
        reservation.release("encoding", run["id"] + ":" + action["id"])
        reservation.queue_pending(client)
        queue_pending(client)
    return public_record(run)


HANDLERS = {
    'capabilities': capabilities_handler,
    'preview': queue_preview,
    'plan': plan_preview,
    'latestPreview': latest_preview,
    'discardPreview': discard_preview,
    'getPreview': get_preview,
    'startRun': start_run_handler,
    'startAutomaticRun': handle_automatic_trigger,
    'pendingAutomatic': handle_automatic_trigger,
    'worker': run_worker,
    'finalize': finalize_handler,
    'getRun': get_run,
    'listRuns': list_runs,
    'cancelPreview': cancel_preview,
    'cancelRun': cancel_run,
    'pauseRun': pause_run,
    'resumeRun': resume_run,
    'retryRecovery': recover_run,
    'makePrimary': queue_file_action,
    'deleteOriginals': queue_file_action,
    'runFileAction': run_file_action,
}

def dispatch(client, args):
    handler = HANDLERS.get(args.get("mode"))
    if handler is None:
        raise PluginError("Unknown operation")
    return handler(client, args)


def run(payload, _reporter=None):
    return dispatch(Client(payload.get("server_connection") or {}), payload.get("args") or {})


