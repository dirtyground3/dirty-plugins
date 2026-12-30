"""Opt-in integration against an isolated Stash; never contacts port 9999.

python -B tests/test_dirty_tasks_stash_integration.py --binary /path/to/stash
Add --serve to leave the synthetic fixture open for browser review until Ctrl+C or --stop-file.
Add --development after `npm run build:dev` to decode the served inline TSX maps.
"""
import http.server
import json
from fractions import Fraction
from pathlib import Path
import shutil
import subprocess
import threading

from stash_fixture import open_fixture, parse_arguments, serve, verify_served_bundle, wait_for


def identify_scene(fixture, scene_id, title="Synthetic encoding fixture"):
    from go_hub_install_probe import SCRAPER

    fixture.gql("mutation($id:ID!){sceneUpdate(input:{id:$id,title:\"Before Identify\"}){id}}", {"id": scene_id})
    class Metadata(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            payload = json.dumps({"title": title}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_):
            pass

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Metadata) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            (fixture.root / "scrapers" / "dirtyProbe.yml").write_text(
                SCRAPER.format(url="http://127.0.0.1:" + str(server.server_port)), encoding="utf-8")
            fixture.gql("mutation{reloadScrapers}")
            identify = {"sources": [{"source": {"scraper_id": "dirtyProbe"}}], "sceneIDs": [scene_id],
                        "options": {"fieldOptions": [{"field": "title", "strategy": "OVERWRITE"}]}}
            fixture.gql("mutation($input:IdentifyMetadataInput!){metadataIdentify(input:$input)}", {"input": identify})
            wait_for(lambda: not fixture.gql("{jobQueue{id}}")["jobQueue"])
            result = fixture.gql("query($id:ID!){findScene(id:$id){title}}", {"id": scene_id})
            assert result["findScene"]["title"] == title, result
        finally:
            server.shutdown()
            thread.join()


def verify_frontend(fixture):
    detail = verify_served_bundle(fixture, "DirtyTasks", "dirtyTasks", "dirtyTasks.js",
                                  {"Settings": "src/index", "ScheduleMonitor": "src/schedules"})
    print("PASS: " + detail, flush=True)


def exercise(fixture):
    fixture.gql("mutation{reloadPlugins}")
    fixture.gql("mutation{setPluginsEnabled(enabledMap:{dirtyPlugins:true,dirtyTasks:true})}")
    verify_frontend(fixture)
    source = fixture.root / "media" / "synthetic.mp4"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-t", "3", "-c:v", "libx264", "-crf", "5", str(source)], check=True)
    original = source.read_bytes()
    fixture.scan()
    scene = fixture.gql("{findScenes{scenes{id files{id}}}}") ["findScenes"]["scenes"][0]
    fixture.gql("mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}", {"input": {"id": scene["id"], "title": "Synthetic encoding fixture", "rating100": 80, "details": "Preserve this metadata"}})
    rule = {"id": "reduce", "name": "Synthetic resize", "enabled": True, "mode": "manual", "condition": {"all": True, "scene": {}, "find": {}, "query": ""},
            "action": "resize", "width": 320, "height": 180, "mbps": .2, "codec": "h264", "encoder": "cpu", "format": "keep"}
    fixture.settings([rule])
    preview = fixture.op("preview")
    preview = fixture.wait_record("getPreview", preview["id"], {"ready"})
    assert preview["counts"].get("ready") == 1, preview
    run = fixture.op("startRun", id=preview["id"])
    run = fixture.wait_record("getRun", run["id"], {"completed"})
    assert run["counts"].get("completed") == 1, run
    current = fixture.gql("query($id:ID!){findScene(id:$id){id title details rating100 files{id path width height}}}", {"id": scene["id"]})["findScene"]
    assert current["id"] == scene["id"] and current["title"] == "Synthetic encoding fixture"
    assert current["details"] == "Preserve this metadata" and current["rating100"] == 80
    assert len(current["files"]) == 2, current
    assert current["files"][0]["id"] == scene["files"][0]["id"], "Original stays primary"
    assert source.read_bytes() == original
    output = next(f for f in current["files"] if f["id"] != scene["files"][0]["id"])
    assert (output["width"], output["height"]) == (320, 180)
    assert Path(output["path"]).exists() and run["addedBytes"] > 0
    assert fixture.gql("{findScenes{count}}") ["findScenes"]["count"] == 1, "No duplicate scene remains"
    preview = fixture.op("preview")
    preview = fixture.wait_record("getPreview", preview["id"], {"ready"})
    assert not preview["counts"].get("ready"), preview
    assert preview["counts"].get("unchanged") == 2
    print("PASS: same scene, two files, original bytes/primary/metadata preserved, output attached, repeat runs skipped", flush=True)
    rule.update(width=160, height=90)
    fixture.settings([rule])
    execution = fixture.op("getTaskSettings", section="execution")
    fixture.op("saveTaskSettings", section="execution", settings={**execution["settings"], "encoding": {rule["id"]: "identify"}}, expectedRevision=execution["revision"])
    assert "encoding" not in fixture.op("getTaskSettings", section="execution")["settings"]
    identify_scene(fixture, scene["id"])
    assert [r["id"] for r in fixture.op("listRuns")] == [run["id"]], "Encoding rules run only by hand"
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    second = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    assert second["counts"].get("completed") == 1, second
    assert len(fixture.gql("query($id:ID!){findScene(id:$id){files{id}}}", {"id": scene["id"]})["findScene"]["files"]) == 3
    assert source.read_bytes() == original
    print("PASS: an earlier Identify trigger is ignored and nothing encodes by itself", flush=True)

    def manage(mode, run_id):
        queued = fixture.op(mode, id=run_id, **({"confirmed": True} if mode == "deleteOriginals" else {}))
        action_id = queued["fileAction"]["id"]
        def finished():
            action = fixture.op("getRun", id=run_id).get("fileAction") or {}
            return action if action.get("id") == action_id and action.get("status") == "completed" else None
        return wait_for(finished)

    assert manage("makePrimary", run["id"])["changed"] == 1
    assert not fixture.op("getRun", id=run["id"])["fileActions"]["makePrimary"], "Already primary: action is unavailable"
    try:
        fixture.op("makePrimary", id=run["id"])
        raise AssertionError("A stale click must not queue an action with no eligible files")
    except RuntimeError as error:
        assert "No eligible files" in str(error)
    # Retain an original whose bytes changed after encoding, even at the same size.
    source.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    assert manage("deleteOriginals", run["id"])["changed"] == 0
    assert source.exists()
    source.write_bytes(original)
    assert manage("makePrimary", second["id"])["changed"] == 1
    assert manage("deleteOriginals", run["id"])["changed"] == 1
    assert not source.exists(), "Only the original is deleted from disk"
    current = fixture.gql("query($id:ID!){findScene(id:$id){title details rating100 files{id path}}}", {"id": scene["id"]})["findScene"]
    assert len(current["files"]) == 2 and all(Path(file["path"]).is_file() for file in current["files"])
    assert current["files"][0]["id"] != output["id"], "An unrelated current primary is preserved"
    assert current["title"] == "Synthetic encoding fixture" and current["details"] == "Preserve this metadata" and current["rating100"] == 80
    assert not fixture.op("getRun", id=run["id"])["fileActions"]["deleteOriginals"], "Deleted originals: action is unavailable"
    try:
        fixture.op("deleteOriginals", id=run["id"], confirmed=True)
        raise AssertionError("A stale deletion click must not queue an empty action")
    except RuntimeError as error:
        assert "No eligible files" in str(error)
    print("PASS: job-scoped primary changes, already-primary skip, changed-original retention and native old-file deletion", flush=True)
    exercise_parallel(fixture, dict(rule, width=320, height=180))
    exercise_audio(fixture, rule)
    exercise_volume(fixture, rule)
    exercise_repair(fixture, rule)
    exercise_shipped_profiles(fixture)
    exercise_profile_parameters(fixture)
    exercise_extra_options(fixture)


def exercise_parallel(fixture, rule):
    # Two distinct videos avoid Stash's duplicate detection. The earlier scene
    # has only generated files and must not participate in this batch.
    originals = {}
    for angle in (90, 180):
        source = fixture.root / "media" / ("parallel-%d.mp4" % angle)
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25",
                        "-vf", "hue=h=%d" % angle, "-t", "4", "-c:v", "libx264", "-crf", "5", str(source)], check=True)
        originals[str(source)] = source.read_bytes()
    fixture.scan()
    fixture.settings([rule], performance={"profile": "custom", "files": 2, "perDrive": 2, "ffmpeg": 2,
                                          "software": 2, "cpu": 4, "threads": 1})
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"].get("ready") == 2, preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    assert run["counts"].get("completed") == 2, run
    scenes = fixture.gql("{findScenes{scenes{id files{id path width height}}}}")["findScenes"]["scenes"]
    assert len(scenes) == 3, scenes
    for path, contents in originals.items():
        scene, = [s for s in scenes if s["files"][0]["path"] == path]
        original, output = scene["files"]
        assert Path(original["path"]).read_bytes() == contents
        assert (output["width"], output["height"]) == (320, 180) and Path(output["path"]).exists()
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"].get("unchanged") == 6, preview
    print("PASS: two-file batch attached both outputs, preserved primary originals and skipped repeat work", flush=True)


def exercise_audio(fixture, rule):
    fixture.settings([])
    path = fixture.root / "media" / "audio-only.mkv"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
                    "-f", "lavfi", "-i", "sine=frequency=370", "-t", "2", "-c:v", "libx264", "-c:a", "wmav2", str(path)], check=True)
    original = path.read_bytes()
    fixture.scan()
    scenes = fixture.gql("{findScenes(filter:{per_page:-1}){scenes{id files{path}}}}")["findScenes"]["scenes"]
    scene, = [scene for scene in scenes if scene["files"][0]["path"] == str(path)]
    rule = dict(rule, action="reencode", audio="only", condition={"scene": {"id": {
        "value": int(scene["id"]), "modifier": "EQUALS"}}})
    fixture.settings([rule])
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"]["ready"] == 1, preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    output = run["operations"][0]["destination"]
    assert run["counts"].get("completed") == 1 and path.read_bytes() == original, run
    streams = json.loads(subprocess.check_output([shutil.which("ffprobe"), "-v", "error", "-show_streams", "-of", "json", output]))["streams"]
    assert [(s["codec_type"], s["codec_name"]) for s in streams] == [("video", "h264"), ("audio", "aac")], streams
    print("PASS: WMA audio converted to AAC with H.264 video and the original file retained", flush=True)


def exercise_volume(fixture, rule):
    """A quiet AC3 file is raised and becomes AAC, a level one is skipped, and neither is offered again."""
    fixture.settings([])
    levels = {"quiet": ("ac3", "-12dB"), "level": ("aac", "5dB")}
    paths = {name: fixture.root / "media" / (name + "-volume.mp4") for name in levels}
    for index, (name, (codec, volume)) in enumerate(levels.items()):
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
                        "-f", "lavfi", "-i", f"sine=frequency={410 + 40 * index}", "-t", "4", "-vf", f"hue=h={40 + 80 * index}",
                        "-c:v", "libx264", "-af", "volume=" + volume, "-c:a", codec, str(paths[name])], check=True)
    originals = {name: path.read_bytes() for name, path in paths.items()}
    fixture.scan()
    scenes = fixture.gql("{findScenes(filter:{per_page:-1}){scenes{id files{path}}}}")["findScenes"]["scenes"]
    ids = {scene["files"][0]["path"]: int(scene["id"]) for scene in scenes}
    fixture.settings([dict(rule, id=name, name=name, action="reencode", audio="only", level=True, condition={"scene": {"id": {
        "value": ids[str(path)], "modifier": "EQUALS"}}}) for name, path in paths.items()])
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"]["ready"] == 2, preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    results = {operation["rule"]["id"]: operation for operation in run["operations"]}
    assert results["quiet"]["status"] == "completed" and results["quiet"]["gains"][0] > 5, run
    assert results["level"]["status"] == "unchanged" and "already level" in results["level"]["reason"], run
    assert all(path.read_bytes() == originals[name] for name, path in paths.items())
    measured = subprocess.run([shutil.which("ffmpeg"), "-hide_banner", "-nostats", "-i", results["quiet"]["destination"],
                               "-map", "0:a", "-af", "ebur128=framelog=verbose", "-f", "null", "-"], check=True, capture_output=True, text=True).stderr
    loudness = float(measured.rsplit("I:", 1)[1].split()[0])
    assert abs(loudness + 16) < 1 and "Audio: aac" in measured, measured
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert not preview["counts"].get("ready") and preview["counts"].get("unchanged") == 3, preview
    print(f"PASS: a quiet AC3 track became AAC at {loudness} LUFS; a level video was skipped and nothing repeats", flush=True)


def exercise_repair(fixture, rule):
    """Each damaged file gets the smallest repair that works; a healthy one is skipped and remembered.
    Only repairs that replace their original delete it, once the run ends."""
    fixture.settings([])
    media = fixture.root / "media"
    ffmpeg = [shutil.which("ffmpeg"), "-v", "error"]
    paths, originals = {}, {}
    for index, name in enumerate(("healthy", "cut", "picture", "sound")):
        paths[name] = media / (name + "-repair.mpg")  # Stash does not scan .ts files by default
        subprocess.run([*ffmpeg, "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-f", "lavfi", "-i", f"sine=frequency={600 + 40 * index}",
                        "-t", "8", "-vf", f"hue=h={20 + 70 * index}", "-c:v", "libx264", "-g", "50", "-c:a", "aac", "-f", "mpegts", str(paths[name])], check=True)
    for name, track in (("picture", 256), ("sound", 257)):
        data, seen = bytearray(paths[name].read_bytes()), 0
        for at in range(len(data) // 188 // 3 * 188, len(data) - 187, 188):
            if (data[at + 1] & 31) << 8 | data[at + 2] == track:
                seen += 1
                if seen % 6 == 0:
                    data[at + 20:at + 120] = bytes(value ^ 0x5A for value in data[at + 20:at + 120])
        paths[name].write_bytes(data)
    whole = media / "whole.mkv"
    subprocess.run([*ffmpeg, "-i", str(paths["cut"]), "-c", "copy", str(whole)], check=True)
    data = whole.read_bytes()
    whole.unlink()
    paths["cut"].unlink()
    paths["cut"] = media / "cut-repair.mkv"
    paths["cut"].write_bytes(data[:len(data) * 2 // 3])
    originals = {name: path.read_bytes() for name, path in paths.items()}
    fixture.scan()
    scenes = fixture.gql("{findScenes(filter:{per_page:-1}){scenes{id files{path}}}}")["findScenes"]["scenes"]
    ids = {scene["files"][0]["path"]: int(scene["id"]) for scene in scenes}
    replaced = ("cut", "picture")
    choices = {"healthy": {"check": "quick", "replace": True}, "cut": {"replace": True}, "picture": {"check": "quick", "replace": True}, "sound": {"direct": True}}
    def repairs(**more):
        fixture.settings([dict(rule, id=name, name=name, action="repair", quality="balanced", codec="h264", encoder="cpu", format="allow", **choices.get(name, {}), **more,
                               condition={"scene": {"id": {"value": ids[str(path)], "modifier": "EQUALS"}}}) for name, path in paths.items()])

    repairs(skipChecks=["audio", "picture"])
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"] == {"found": 1, "unchanged": 3} and (preview["repairable"], preview["healthy"]) == (1, 3), preview
    assert preview["operations"][0]["reason"] == "Its ending is missing" and "checkSeconds" not in preview, preview
    repairs()
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["readyActions"]["repair"] == 3 and preview["repairable"] == 1 and preview["checkSeconds"] >= 0, preview
    try:
        fixture.op("startRun", id=preview["id"])
        raise AssertionError("A repair must not start without a check")
    except RuntimeError as error:
        assert "None of the selected files" in str(error), error
    check = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"], checkOnly=True)["id"], {"completed"})
    assert check["checkOnly"] and check["replaces"] and check["counts"] == {"found": 3, "unchanged": 1}, check
    assert check["repairable"] == 3 and (check["checked"], check["toCheck"]) == (3, 3), check
    assert [operation["status"] for operation in check["operations"]] == ["found"] * 3 + ["unchanged"], check
    assert all(path.read_bytes() == originals[name] for name, path in paths.items()), "A check changes nothing"
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"] == {"ready": 2, "found": 1, "unchanged": 1} and preview["healthy"] == 1, "A check remembers healthy files"
    run = fixture.wait_record("getRun", fixture.op("startRepair", id=check["id"])["id"], {"completed"})
    assert not fixture.op("getRun", id=check["id"]).get("repairable"), "Nothing is left to repair"
    results = {operation["rule"]["id"]: operation for operation in run["operations"]}
    assert {name: results[name].get("remade") for name in ("cut", "picture", "sound")} == {"cut": None, "picture": "video", "sound": "audio"}, run
    for name in ("cut", "picture", "sound"):
        assert results[name]["status"] == "completed", results[name]
        errors = subprocess.run([*ffmpeg, "-xerror", "-i", results[name]["destination"], "-f", "null", "-"], capture_output=True, text=True)
        assert errors.returncode == 0 and not errors.stderr.strip(), (name, errors.stderr)
    action = wait_for(lambda: next((a for a in [fixture.op("getRun", id=run["id"])["fileAction"]] if a["status"] == "completed"), None))
    assert (action["mode"], action["changed"], action["skipped"], action["failed"]) == ("replaceOriginals", 2, 0, 0), action
    assert not any(paths[name].exists() for name in replaced), "Repaired originals are deleted"
    assert all(path.read_bytes() == originals[name] for name, path in paths.items() if name not in replaced)
    for name, path in paths.items():
        files = fixture.gql("query($id:ID!){findScene(id:$id){files{path}}}", {"id": ids[str(path)]})["findScene"]["files"]
        expected = [results[name]["destination"]] if name in replaced else [str(path)] + ([results[name]["destination"]] if name == "sound" else [])
        assert [file["path"] for file in files] == expected, (name, files)
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert not preview["counts"].get("ready"), preview
    assert ["Already repaired", 1] in preview["skipReasons"], preview
    print("PASS: a check found the damaged files and changed nothing; repairs copied a cut-off video, re-encoded only the damaged picture or sound, skipped a healthy one, replaced only the chosen originals and repeat nothing", flush=True)


def exercise_shipped_profiles(fixture):
    """The other steps save rules from before profiles; these use each profile that settings start with."""
    fixture.settings([])
    expected = {"profile-1080p": ("hevc", 1920, 1080), "profile-smaller": ("hevc", 2560, 1440),
                "profile-everywhere": ("h264", 2560, 1440)}
    paths = {profile: fixture.root / "media" / (profile + ".wmv") for profile in expected}
    for index, path in enumerate(paths.values()):
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=2560x1440:rate=25",
                        "-f", "lavfi", "-i", f"sine=frequency={500 + 50 * index}", "-t", "2", "-c:v", "wmv2",
                        "-b:v", f"{40 + index}M", "-c:a", "wmav2", str(path)], check=True)
    fixture.scan()
    scenes = fixture.gql("{findScenes(filter:{per_page:-1}){scenes{id files{path}}}}")["findScenes"]["scenes"]
    ids = {scene["files"][0]["path"]: int(scene["id"]) for scene in scenes}
    fixture.settings([{"id": profile, "name": profile, "enabled": True, "profile": profile,
                       "condition": {"scene": {"id": {"value": ids[str(path)], "modifier": "EQUALS"}}}}
                      for profile, path in paths.items()])
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"].get("ready") == 3, preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    assert run["counts"].get("completed") == 3, run
    for operation in run["operations"]:
        output = operation["destination"]
        streams = json.loads(subprocess.check_output([shutil.which("ffprobe"), "-v", "error", "-show_streams", "-of", "json", output]))["streams"]
        video, audio = streams
        assert (video["codec_name"], video["width"], video["height"]) == expected[operation["rule"]["id"]], streams
        assert audio["codec_name"] == "aac" and output.endswith(".mp4"), streams
        print("PASS: " + operation["rule"]["id"] + " turned a WMV into " + video["codec_name"] + " MP4", flush=True)


def exercise_profile_parameters(fixture):
    """Quality level, speed, frame rate and color reach FFmpeg, on the CPU and on the GPU if there is one."""
    fixture.settings([])
    tuned = {"action": "reencode", "width": 1920, "height": 1080, "codec": "hevc", "format": "allow",
             "quality": "crf", "crf": 29, "speed": "faster", "fps": 30, "bits": 10}
    profiles = {"cpu": dict(tuned, encoder="cpu"), "auto": dict(tuned, encoder="auto"),
                "limit": dict(tuned, encoder="auto", action="resize", codec="h264", bits=8, crf=27),
                "visual": dict(tuned, encoder="cpu", quality="visual", vmaf=90)}
    del profiles["visual"]["crf"]
    paths = {key: fixture.root / "media" / ("tuned-" + key + ".mp4") for key in profiles}
    for index, path in enumerate(paths.values()):
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=60000/1001",
                        "-f", "lavfi", "-i", f"sine=frequency={900 + 50 * index}", "-t", "3", "-c:v", "libx264",
                        "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-b:v", "40M", "-minrate", "40M", "-maxrate", "40M",
                        "-bufsize", "40M", "-x264-params", "nal-hrd=cbr", "-c:a", "aac", str(path)], check=True)
    fixture.scan()
    scenes = fixture.gql("{findScenes(filter:{per_page:-1}){scenes{id files{path}}}}")["findScenes"]["scenes"]
    ids = {scene["files"][0]["path"]: int(scene["id"]) for scene in scenes}
    fixture.settings([dict(profile, id=key, name=key, enabled=True,
                           condition={"scene": {"id": {"value": ids[str(paths[key])], "modifier": "EQUALS"}}})
                      for key, profile in profiles.items()])
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    assert preview["counts"].get("ready") == len(profiles), preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    assert run["counts"].get("completed") == len(profiles), run
    for operation in run["operations"]:
        key = operation["rule"]["id"]
        streams = json.loads(subprocess.check_output([shutil.which("ffprobe"), "-v", "error", "-show_streams", "-of", "json",
                                                      operation["destination"]]))["streams"]
        video = streams[0]
        rate = float(Fraction(video["avg_frame_rate"]))
        assert abs(rate - 29.97) < 0.1 and ("10" in video["pix_fmt"]) == (profiles[key]["bits"] == 10), video
        if key == "visual":  # the search picks the level that reaches the wanted match
            assert 0 < operation["crf"] <= 51 and operation["vmaf"] >= profiles[key]["vmaf"], operation
        else:
            assert operation["crf"] == profiles[key]["crf"], operation
        print(f"PASS: {key} profile: {video['codec_name']} {video['pix_fmt']} {rate:.2f} fps, CRF {operation['crf']:g}"
              + (f", VMAF {operation['vmaf']}" if operation.get("vmaf") else ""), flush=True)


def exercise_extra_options(fixture):
    """Extra options and filters change the output, mistakes are found first and nothing can name a file."""
    base = {"id": "p", "name": "Extra", "action": "reencode", "width": 1920, "height": 1080, "codec": "h264", "encoder": "cpu",
            "format": "allow", "quality": "crf", "crf": 27, "speed": "veryfast"}
    check = lambda **changes: fixture.op("checkProfile", profile={**base, **changes})
    good = check(options="-bf 0 -x264-params aq-mode=3", filters="hue=s=0")
    assert good["encoder"] == "libx264" and "problem" not in good, good
    assert "-bf:v:0 0 -x264-params:v:0 aq-mode=3" in good["command"] and "-filter:v:0 hue=s=0" in good["command"], good
    for changes, expected in [({"options": "-tune flim"}, "flim"), ({"options": "-x264-params aq-mode=banana"}, "aq-mode"),
                              ({"options": "-spatial_aq 1"}, "not an option of libx264"), ({"filters": "hqdn3d=nosuch=2"}, "nosuch"),
                              ({"options": "-x265-params aq-mode=banana", "codec": "hevc"}, "banana"),
                              ({"options": "-x264-params stats=x"}, "not available"), ({"filters": "movie=x"}, "not available")]:
        assert expected in check(**changes).get("problem", ""), (changes, check(**changes))
    try:
        fixture.settings([dict(base, id="bad", enabled=True, condition={}, options="-passlogfile x")])
        raise AssertionError("a file option was saved")
    except RuntimeError as error:
        assert "not available" in str(error), error
    print("PASS: FFmpeg's complaints are reported and options that name files are refused", flush=True)

    fixture.settings([])
    rules = {"extra": dict(base, options="-bf 0", filters="hue=s=0"),
             "measured": dict(base, quality="visual", vmaf=90, options="-bf 0", filters="hue=s=0,hqdn3d=4"),
             "typo": dict(base, options="-tune flim")}
    paths = {key: fixture.root / "media" / ("extra-" + key + ".mp4") for key in rules}
    for index, path in enumerate(paths.values()):
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-t", "3",
                        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-b:v", f"{30 + index}M", "-minrate", f"{30 + index}M",
                        "-maxrate", f"{30 + index}M", "-bufsize", "30M", "-x264-params", "nal-hrd=cbr", str(path)], check=True)
    fixture.scan()
    scenes = fixture.gql("{findScenes(filter:{per_page:-1}){scenes{id files{path}}}}")["findScenes"]["scenes"]
    ids = {scene["files"][0]["path"]: int(scene["id"]) for scene in scenes}
    fixture.settings([dict(rule, id=key, name=key, enabled=True,
                           condition={"scene": {"id": {"value": ids[str(paths[key])], "modifier": "EQUALS"}}}) for key, rule in rules.items()])
    preview = fixture.wait_record("getPreview", fixture.op("preview")["id"], {"ready"})
    blocked = [op for op in preview["operations"] if op["status"] == "blocked"]
    assert preview["counts"].get("ready") == 2 and [op["rule"]["id"] for op in blocked] == ["typo"] and "flim" in blocked[0]["reason"], preview
    run = fixture.wait_record("getRun", fixture.op("startRun", id=preview["id"])["id"], {"completed"})
    done = [op for op in run["operations"] if op["status"] == "completed"]
    assert len(done) == 2, run
    for operation in done:
        output = operation["destination"]
        video = json.loads(subprocess.check_output([shutil.which("ffprobe"), "-v", "error", "-show_streams", "-of", "json", output]))["streams"][0]
        frame = subprocess.check_output([shutil.which("ffmpeg"), "-v", "error", "-i", output, "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"])
        color = frame[1280 * 720:]
        assert video["has_b_frames"] == 0 and max(abs(value - 128) for value in color) <= 3, video
        print("PASS: " + operation["rule"]["id"] + " profile: no B-frames and no color"
              + (f", VMAF {operation['vmaf']} against the filtered original" if operation.get("vmaf") else ""), flush=True)


def main():
    args = parse_arguments(__doc__)
    with open_fixture(args, "DirtyTasks") as fixture:
        exercise(fixture)
        serve(args, fixture, "/plugins/dirty-plugins?plugin=dirtyTasks")


if __name__ == "__main__":
    main()
