"""Opt-in Captions acceptance with isolated Stash and synthetic subtitles only.

Run after npm run build. Add --go-hub to test temporary Python-free packages.
Add --probe-helper with a compiled captions test executable to exercise Stop.
Add --serve --stop-file for browser review.
Never uses the live port 9999, personal media, or the live database.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import time
from unittest import mock

from plugin_paths import runtime_path
from test_dirty_tasks_stash_integration import Fixture, wait_for, add_build_mode_argument, select_build_mode, verify_served_bundle
from test_dirty_file_extractor_stash_integration import finish, job
from test_dirty_tasks_organization_stash_integration import operation


def op(fixture, mode, **args):
    return operation(fixture, "dirtyCaptions", mode=mode, **args)


def settings(fixture, values=None):
    if values is None:
        return operation(fixture, "dirtyPlugins", mode="getSettings", pluginId="dirtyCaptions")["settings"]
    return operation(fixture, "dirtyPlugins", mode="setSettings", pluginId="dirtyCaptions", settings=values)


def all_scenes(fixture):
    return fixture.gql('{findScenes(filter:{per_page:-1}){scenes{id title custom_fields files{id path}}}}')["findScenes"]["scenes"]


def settled(fixture):
    wait_for(lambda: not fixture.gql("{jobQueue{id}}") ["jobQueue"])
    value = op(fixture, "indexStatus")
    assert value["status"] == "Finished", value
    return value


def verify_frontend(fixture):
    detail = verify_served_bundle(fixture, "DirtyCaptions", "dirtyCaptions", "dirtyCaptions.js",
                                  {"CaptionsController": "CaptionsController", "IndexSettings": "IndexSettings", "IndexMonitor": "IndexMonitor"})
    print("PASS: " + detail, flush=True)


def exercise(fixture):
    values = {"enabled": True, "showByDefault": True, "preferredLanguage": "eng", "indexEnabled": False, "refreshAfterScan": False}
    settings(fixture, values)
    inputs = fixture.root / "synthetic-subtitle-inputs"
    inputs.mkdir()
    for name, line in (("english", "Hello synthetic caption"), ("french", "Bonjour scène synthétique")):
        (inputs / (name + ".srt")).write_text("1\n00:00:01,000 --> 00:00:03,000\n" + line + "\n\n2\n00:00:04,000 --> 00:00:06,000\n" + line + " again\n", encoding="utf-8")
    video = fixture.root / "media" / "synthetic-captions.mp4"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25",
                    "-i", str(inputs / "english.srt"), "-i", str(inputs / "french.srt"), "-map", "0:v", "-map", "1:0", "-map", "2:0",
                    "-c:v", "libx264", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-metadata:s:s:1", "language=fra",
                    "-disposition:s:0", "0", "-disposition:s:1", "default", "-t", "8", str(video)], check=True)
    empty = fixture.root / "media" / "synthetic-empty.mp4"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "color=c=green:size=160x90:rate=25",
                    "-t", "2", "-c:v", "libx264", str(empty)], check=True)
    hashes = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in (video, empty)}
    fixture.scan()
    scenes = all_scenes(fixture)
    captions = next(scene for scene in scenes if Path(scene["files"][0]["path"]) == video)
    no_captions = next(scene for scene in scenes if Path(scene["files"][0]["path"]) == empty)
    for scene in scenes:
        fixture.gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}', {"input": {
            "id": scene["id"], "title": "Synthetic " + ("captions" if scene["id"] == captions["id"] else "without captions"),
            "custom_fields": {"partial": {"personal": "keep"}}}})
    before_files = sorted(str(path.relative_to(fixture.root)) for path in (fixture.root / "media").rglob("*"))
    result = op(fixture, "captions", sceneId=captions["id"], fileId=captions["files"][0]["id"])
    assert [track["language"] for track in result["tracks"]] == ["eng", "fra"]
    assert all(track["vtt"].startswith("WEBVTT") for track in result["tracks"])
    assert "scène synthétique" in result["tracks"][1]["vtt"] and result["tracks"][1]["default"]
    assert not op(fixture, "captions", sceneId=no_captions["id"])["tracks"]
    assert before_files == sorted(str(path.relative_to(fixture.root)) for path in (fixture.root / "media").rglob("*"))
    assert not any(path.suffix in (".vtt", ".srt") for path in (fixture.root / "plugins").rglob("*"))
    print("PASS: real FFmpeg stdout WebVTT, two languages/Unicode/default flags, empty media, no generated subtitle sidecars", flush=True)

    values["indexEnabled"] = True
    settings(fixture, values)
    op(fixture, "indexRefresh")
    first = settled(fixture)
    assert first["probed"] == 2 and first["errors"] == 0, first
    indexed = {scene["id"]: scene for scene in all_scenes(fixture)}
    assert indexed[captions["id"]]["custom_fields"] == {"personal": "keep", "Contains embedded captions": "Yes", "Contains embedded text captions": "Yes", "Caption index status": "Ready"}
    assert indexed[no_captions["id"]]["custom_fields"]["Contains embedded captions"] == "No"
    for field, value, expected in (("Contains embedded text captions", "Yes", captions["id"]),
                                   ("Contains embedded captions", "No", no_captions["id"])):
        filtered = fixture.gql('query($filter:SceneFilterType!){findScenes(scene_filter:$filter){scenes{id}}}',
                               {"filter": {"custom_fields": [{"field": field, "modifier": "EQUALS", "value": [value]},
                                                            {"field": "personal", "modifier": "EQUALS", "value": ["keep"]}]}})
        assert filtered["findScenes"]["scenes"] == [{"id": expected}], filtered
    print("PASS: native caption criteria combine with unrelated custom-field criteria", flush=True)
    rating_tag = fixture.gql('mutation{tagCreate(input:{name:"Synthetic rating criterion"}){id}}')["tagCreate"]["id"]
    for update in ({"tag_ids": [rating_tag]}, {"rating100": 80}, {"title": "Synthetic captions metadata edit"}):
        fixture.gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}',
                    {"input": {"id": captions["id"], **update}})
        assert op(fixture, "indexStatus")["jobId"] == first["jobId"], "Metadata saves must not launch caption jobs"
        assert not fixture.gql("{jobQueue{id}}")["jobQueue"]
    fixture.gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}',
                {"input": {"id": captions["id"], "tag_ids": [], "rating100": None, "title": captions["title"]}})
    print("PASS: rating, rating-tag and title saves launch no caption work", flush=True)
    # Playback answers from the map: unavailable but unchanged media without subtitles
    # needs no file access, and a result the map already holds queues no index job.
    held_empty = fixture.root / "held-synthetic-empty.mp4"
    empty.rename(held_empty)
    try:
        assert op(fixture, "captions", sceneId=no_captions["id"])["tracks"] == []
    finally:
        held_empty.rename(empty)
    assert len(op(fixture, "captions", sceneId=captions["id"])["tracks"]) == 2
    assert op(fixture, "indexStatus")["jobId"] == first["jobId"]
    print("PASS: playback of indexed media reads the file map, skips files without subtitles and queues no job", flush=True)
    # Physically unavailable but unchanged media proves the fast path skips file
    # access based on Stash's stored map. This is confined to this fixture.
    held = fixture.root / "held-synthetic.mp4"
    video.rename(held)
    try:
        op(fixture, "indexRefresh")
        skipped = settled(fixture)
        assert skipped["probed"] == 0 and skipped["errors"] == 0 and skipped["skipped"] == 2, skipped
        op(fixture, "indexRefresh", force=True)
        failed = settled(fixture)
        assert failed["errors"] == 1, failed
        fields = next(scene for scene in all_scenes(fixture) if scene["id"] == captions["id"])["custom_fields"]
        assert fields == {"personal": "keep", "Caption index status": "Error"}, fields
    finally:
        held.rename(video)
    op(fixture, "indexRefresh", force=True)
    forced = settled(fixture)
    assert forced["forceRun"] and forced["probed"] == 2 and forced["errors"] == 0, forced
    print("PASS: partial owned fields preserve personal metadata; file-ID map skips unavailable unchanged media, forced errors stay unverified, forced reprobe recovers", flush=True)

    job_id = fixture.gql('mutation($input:ScanMetadataInput!){metadataScan(input:$input)}',
                         {"input": {"paths": [str(fixture.root / "media")], "scanGenerateCovers": False}})["metadataScan"]
    finish(fixture, job_id)
    start = fixture.gql('query($id:ID!){findJob(input:{id:$id}){startTime}}', {"id": job_id})["findJob"]["startTime"]
    assert op(fixture, "indexAfterScan", jobId=job_id, startTime=start)["skipped"] == "disabled"
    values["refreshAfterScan"] = True
    settings(fixture, values)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: op(fixture, "indexAfterScan", jobId=job_id, startTime=start), range(2)))
    # A client can see the claimed Queued state before the owner publishes its
    # Stash job ID. Verify the published ID and actual completed task.
    queued = {str(result["jobId"]) for result in results if result["jobId"]}
    assert len(queued) == 1 and job_id not in queued, results
    final = settled(fixture)
    assert str(final["jobId"]) == str(int(job_id) + 1)
    finish(fixture, final["jobId"])
    assert final["probed"] == 0 and final["skipped"] == 2
    replay = op(fixture, "indexAfterScan", jobId=job_id, startTime=start)
    assert replay["jobId"] == final["jobId"] and replay["lastFullScan"] == final["lastFullScan"]
    database = fixture.root / "plugins" / "dirtyPlugins" / "dirty_plugins.sqlite3"
    with sqlite3.connect(database) as database_connection:
        database_connection.execute(
            "INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)",
            ("dirtyPlugins.internalScans", "98765", str(time.time())),
        )
    assert op(fixture, "indexAfterScan", jobId="98765", startTime=datetime.now(timezone.utc).isoformat())["skipped"] == "internal"
    print("PASS: opt-in completed Scan, two-client deduplication/replay and internal-scan exclusion; unchanged media never reprobed", flush=True)
    for scene in all_scenes(fixture):
        path = Path(scene["files"][0]["path"])
        assert hashlib.sha256(path.read_bytes()).hexdigest() == hashes[path.name]
        original = next(item for item in scenes if item["id"] == scene["id"])
        assert scene["files"] == original["files"] and scene["custom_fields"]["personal"] == "keep"
    print("PASS: media bytes, file/scene identity and unrelated fields preserved; hook workers settle without recursion", flush=True)
    return {"captions": captions["id"], "empty": no_captions["id"], "captionFile": captions["files"][0]["id"]}


def verify_interruption(fixture, arm, heartbeat):
    def wait_probe():
        heartbeat.unlink(missing_ok=True)
        arm.touch()
        queued = op(fixture, "indexRefresh", force=True)
        assert queued["jobId"], queued
        wait_for(lambda: heartbeat.stat().st_size >= 3, timeout=15)
        return queued["jobId"]

    before = all_scenes(fixture)
    original = {file["path"]: hashlib.sha256(Path(file["path"]).read_bytes()).digest()
                for scene in before for file in scene["files"]}
    try:
        paused_job = wait_probe()
        op(fixture, "indexCancel")
        arm.unlink()
        finish(fixture, paused_job)
        assert op(fixture, "indexStatus")["status"] == "Cancelled"
        assert op(fixture, "indexBootstrap")["jobId"] == paused_job
        assert all_scenes(fixture) == before

        stopped_job = wait_probe()
        fixture.gql('mutation($id:ID!){stopJob(job_id:$id)}', {"id": stopped_job})
        wait_for(lambda: job(fixture, stopped_job)["status"] == "CANCELLED", timeout=15)
        wait_for(lambda: op(fixture, "indexStatus")["status"] == "Interrupted", timeout=15)
        last_size = heartbeat.stat().st_size
        time.sleep(.25)
        assert last_size == heartbeat.stat().st_size, "Probe is still running after Stash killed the hub"
        assert all_scenes(fixture) == before
    finally:
        arm.unlink(missing_ok=True)
    op(fixture, "indexRefresh")
    resumed = settled(fixture)
    assert resumed["errors"] == 0 and all_scenes(fixture) == before
    assert all(hashlib.sha256(Path(path).read_bytes()).digest() == expected for path, expected in original.items())
    print("PASS: index pause and forced hub termination during a probe preserve fields and media, stop the child, and allow refresh", flush=True)


def run_fixture(args, probe_root=None):
    environment = {}
    if probe_root:
        environment = {"DIRTY_CAPTION_FIXTURE_FFPROBE": shutil.which("ffprobe"),
                       "DIRTY_CAPTION_FIXTURE_ARM": str(probe_root / "arm"),
                       "DIRTY_CAPTION_FIXTURE_HEARTBEAT": str(probe_root / "heartbeat")}

    def prepare(root):
        plugin = root / "plugins" / "dirtyCaptions"
        shutil.copytree(runtime_path("DirtyCaptions"), plugin, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        if args.go_hub:
            manifest = plugin / "dirtyCaptions.yml"
            original = manifest.read_text(encoding="utf-8")
            python_exec = 'exec:\n  - python\n  - "{pluginDir}/dirty_captions.py"\n'
            assert python_exec in original
            manifest.write_text(original.replace(python_exec, "exec:\n  - ../dirtyPlugins/dirty-plugins-hub\n"),
                                encoding="utf-8")
            for path in plugin.glob("*.py"):
                path.unlink()
        if probe_root:
            config = root / "config.yml"
            lines = config.read_text(encoding="utf-8").splitlines()
            probe = "ffprobe_path: " + json.dumps(str(args.probe_helper.resolve(strict=True)))
            config.write_text("\n".join(probe if line.startswith("ffprobe_path:") else line for line in lines) + "\n",
                              encoding="utf-8")

    with mock.patch.dict(os.environ, environment):
        fixture = Fixture(args.binary, prefix="dirty-captions-stash-", prepare=prepare, go_hub=args.go_hub)
    try:
        if args.go_hub:
            assert not list((fixture.root / "plugins").rglob("*.py"))
        fixture.gql("mutation{reloadPlugins}")
        fixture.gql("mutation{setPluginsEnabled(enabledMap:{dirtyPlugins:true,dirtyCaptions:true})}")
        print("FIXTURE " + fixture.url + " " + str(fixture.root), flush=True)
        verify_frontend(fixture)
        ids = exercise(fixture)
        if probe_root:
            verify_interruption(fixture, probe_root / "arm", probe_root / "heartbeat")
        print("FIXTURE_IDS " + json.dumps(ids), flush=True)
        if args.serve:
            print("UI " + fixture.url + "/scenes/" + ids["captions"], flush=True)
            while not args.stop_file or not args.stop_file.exists():
                time.sleep(1)
    except Exception:
        fixture.log.flush()
        print((fixture.root / "stash.log").read_text(encoding="utf-8", errors="replace")[-3500:], flush=True)
        raise
    finally:
        fixture.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True)
    parser.add_argument("--go-hub", type=Path)
    parser.add_argument("--probe-helper", type=Path)
    parser.add_argument("--serve", action="store_true")
    parser.add_argument("--stop-file", type=Path)
    add_build_mode_argument(parser)
    args = parser.parse_args()
    select_build_mode(args)
    if args.probe_helper and not args.go_hub:
        parser.error("--probe-helper requires --go-hub")
    if args.probe_helper:
        with tempfile.TemporaryDirectory(prefix="dirty-captions-probe-") as directory:
            run_fixture(args, Path(directory))
    else:
        run_fixture(args)


if __name__ == "__main__":
    main()
