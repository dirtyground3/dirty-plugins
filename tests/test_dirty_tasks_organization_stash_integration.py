"""Opt-in organization checks against disposable Stash and synthetic media only.

Run after npm run build. --serve --stop-file retains the fixture for UI review.
Never connects to live port 9999 or reads its media/database.
"""
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess

from stash_fixture import open_fixture, parse_arguments, serve, verify_served_bundle, wait_for
from test_dirty_tasks_stash_integration import identify_scene
from tasks_tagger_fixture import exercise_tag_updates


def operation(fixture, plugin, mode, **args):
    if plugin == "dirtyTasks":
        args.setdefault("task", "organization")
    return fixture.operation(plugin, mode, **args)


def settings(fixture, values=None):
    snapshot = operation(fixture, "dirtyTasks", mode="getTaskSettings", section="organization")
    if values is None:
        return snapshot["settings"]
    execution = operation(fixture, "dirtyTasks", mode="getTaskSettings", section="execution")
    desired = dict(execution["settings"], **{key: values.get(key + "Trigger", values.get("automationMode", "manual")) for key in ("move", "rename", "tags")})
    if desired != execution["settings"]:
        operation(fixture, "dirtyTasks", mode="saveTaskSettings", section="execution", settings=desired, expectedRevision=execution["revision"])
    return operation(fixture, "dirtyTasks", mode="saveTaskSettings", section="organization", settings=values, expectedRevision=snapshot["revision"])


def preview(fixture, values):
    return operation(fixture, "dirtyTasks", mode="preview", settings=values)


def scenes(fixture):
    return fixture.gql('{findScenes(filter:{per_page:-1}){scenes{id title details files{id path}}}}')["findScenes"]["scenes"]


def synthetic(fixture, name, color):
    path = fixture.root / "media" / (name + ".mp4")
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i",
                    "color=c=" + color + ":size=160x90:rate=25", "-t", "2", "-c:v", "libx264", str(path)], check=True)
    return path


def verify_frontend(fixture):
    detail = verify_served_bundle(fixture, "DirtyTasks", "dirtyTasks", "dirtyTasks.js",
                                  {"Settings": "src/index", "ScheduleMonitor": "src/schedules"})
    print("PASS: " + detail, flush=True)


def exercise(fixture):
    originals = [synthetic(fixture, name, color) for name, color in
                 (("manual", "blue"), ("unknown", "green"), ("collision", "red"), ("missing", "yellow"))]
    hashes = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in originals}
    fixture.scan()
    original_scenes = scenes(fixture)
    for scene in original_scenes:
        name = Path(scene["files"][0]["path"]).stem
        # The unknown scene deliberately has no date/studio/title.
        fixture.gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}',
                    {"input": {"id": scene["id"], "title": "" if name == "unknown" else name.title(),
                               "details": "Preserve synthetic " + name + " metadata"}})
    def move_rules(*levels):
        return [{"name": "", "condition": {"scene": {}, "find": {}, "query": ""},
                 "destinationRoot": "", "hierarchyLevels": list(levels)}]

    values = {"moveEnabled": True, "moveRules": move_rules("Organized", "{studio}", "{year}"),
              "renameEnabled": True, "renameRequireStashId": False, "renamePattern": "{title}",
              "maxFilenameLength": 180, "multiValueSeparator": ", ", "automationMode": "manual",
              "approvedStrategyHash": "", "approvedPlanDigest": "", "tagUpdateEnabled": False, "taggerEndpoint": ""}
    saved = settings(fixture, values)["settings"]
    destination = fixture.root / "media" / "Organized" / "Unknown" / "Unknown"
    destination.mkdir(parents=True)
    sentinel = destination / "Collision.mp4"
    sentinel.write_bytes(b"synthetic collision sentinel")
    missing = fixture.root / "media" / "missing.mp4"
    held = fixture.root / "held-missing.mp4"
    missing.rename(held)
    plan = preview(fixture, values)
    assert plan["summary"]["ready"] == 2 and plan["summary"]["blocked"] == 1 and plan["summary"]["warnings"] == 1, plan
    assert settings(fixture) == saved
    assert all(path.exists() for path in originals if path != missing)
    assert not (destination / "Manual.mp4").exists()
    unknown = next(item for item in plan["operations"] if Path(item["source_path"]).stem == "unknown")
    assert Path(unknown["destination_path"]) == destination / "unknown.mp4"
    print("PASS: preview does not save/move; unknown folders, all-missing rename retention, missing-file warning and blocked collision", flush=True)

    changed = dict(values, maxFilenameLength=179)
    settings(fixture, changed)
    try:
        operation(fixture, "dirtyTasks", mode="execute", expectedStrategyHash=plan["strategy_hash"], expectedPlanDigest=plan["plan_digest"])
    except RuntimeError as error:
        assert "stale" in str(error), error
    else:
        raise AssertionError("Stale strategy must be rejected")
    assert (fixture.root / "media" / "manual.mp4").exists()
    settings(fixture, values)
    held.rename(missing)
    later = synthetic(fixture, "later", "purple")
    hashes[later.name] = hashlib.sha256(later.read_bytes()).hexdigest()
    fixture.scan()
    later_plan = preview(fixture, values)
    assert later_plan["strategy_hash"] == plan["strategy_hash"] and later_plan["plan_digest"] != plan["plan_digest"]
    assert later_plan["summary"]["ready"] == 4, later_plan
    result = operation(fixture, "dirtyTasks", mode="execute", expectedStrategyHash=plan["strategy_hash"], expectedPlanDigest=plan["plan_digest"])
    assert result["completed"] == 2 and result["failed"] == 0 and result["unreviewed"] == 2, result
    assert later.exists() and missing.exists() and sentinel.read_bytes() == b"synthetic collision sentinel"
    assert (destination / "Manual.mp4").exists() and (destination / "unknown.mp4").exists()
    assert not (fixture.root / "media" / "manual.mp4").exists()
    print("PASS: stale approval rejected; earlier preview stays immutable after a later preview; native confined move/rename skips restored/new unreviewed files and collisions", flush=True)

    automated = dict(values, moveRules=move_rules("Automated", "{studio}"), automationMode="scan",
                     moveTrigger="scan", renameTrigger="identify")
    reviewed = preview(fixture, automated)
    automated.update(approvedStrategyHash=reviewed["strategy_hash"], approvedPlanDigest=reviewed["plan_digest"])
    settings(fixture, automated)
    future = synthetic(fixture, "future", "orange")
    hashes[future.name] = hashlib.sha256(future.read_bytes()).hexdigest()
    automated_folder = fixture.root / "media" / "Automated" / "Unknown"
    fixture.scan()
    assert not future.exists() and (automated_folder / "future.mp4").exists()
    fixture.scan()
    assert (automated_folder / "future.mp4").exists(), "A Scan that changes nothing moves nothing"
    future_scene = next(scene for scene in scenes(fixture) if Path(scene["files"][0]["path"]).name == "future.mp4")
    identify_scene(fixture, future_scene["id"], "Future reviewed")
    assert [path.name for path in automated_folder.iterdir()] == ["Future reviewed.mp4"]
    hashes["future reviewed.mp4"] = hashes[future.name]
    # A scene matched after its Scan is moved by the next Scan, even when that Scan finds no changed file.
    future_path = Path(next(scene for scene in scenes(fixture) if scene["id"] == future_scene["id"])["files"][0]["path"])
    untouched = {scene["id"]: scene["files"][0]["path"] for scene in scenes(fixture) if scene["id"] != future_scene["id"]}
    deleted = synthetic(fixture, "deleted", "white")
    fixture.scan()
    deleted_scene = next(scene for scene in scenes(fixture) if Path(scene["files"][0]["path"]).name == "deleted.mp4")
    studio = fixture.gql('mutation{studioCreate(input:{name:"Matched later"}){id}}')["studioCreate"]["id"]
    edit = "mutation($id:ID!,$studio:ID!){sceneUpdate(input:{id:$id,studio_id:$studio}){id}}"
    for scene in (future_scene, deleted_scene):
        fixture.gql(edit, {"id": scene["id"], "studio": studio})
    fixture.gql("mutation($id:ID!){sceneDestroy(input:{id:$id,delete_file:true})}", {"id": deleted_scene["id"]})
    assert future_path.exists(), "an edit alone moves nothing"

    def scan_and_report():
        """Run a Scan and report it as an open Stash page does."""
        job = fixture.gql("mutation($input:ScanMetadataInput!){metadataScan(input:$input)}", {"input": {"paths": [str(fixture.root / "media")], "scanGenerateCovers": False}})["metadataScan"]
        wait_for(lambda: not fixture.gql("{jobQueue{id}}")["jobQueue"])
        start = fixture.gql("query($id:ID!){findJob(input:{id:$id}){startTime}}", {"id": job})["findJob"]["startTime"]
        results = [operation(fixture, "dirtyTasks", mode="afterScan", jobId=job, startTime=start) for _ in range(2)]
        wait_for(lambda: not fixture.gql("{jobQueue{id}}")["jobQueue"])
        return results

    first, second = scan_and_report()
    assert "queuedJobId" in first and "skipped" in second, (first, second)
    assert not future_path.exists() and (fixture.root / "media" / "Automated" / "Matched later" / future_path.name).exists()
    assert {scene["id"]: scene["files"][0]["path"] for scene in scenes(fixture) if scene["id"] != future_scene["id"]} == untouched
    assert all("skipped" in result for result in scan_and_report()), "nothing waits after the run"
    print("PASS: the next Scan moves a scene edited after its own Scan, once and alone, and passes over a deleted one", flush=True)
    print("PASS: Scan moves without renaming; Identify renames independently under the same approval; a repeated Scan changes nothing", flush=True)

    current = scenes(fixture)
    by_id = {scene["id"]: scene for scene in current}
    for original in original_scenes:
        scene = by_id[original["id"]]
        name = Path(original["files"][0]["path"]).stem
        assert scene["files"][0]["id"] == original["files"][0]["id"]
        assert scene["details"] == "Preserve synthetic " + name + " metadata"
    for scene in current:
        path = Path(scene["files"][0]["path"]).resolve()
        assert path.is_relative_to((fixture.root / "media").resolve())
        # A title-only rename changes case but preserves bytes.
        original_name = next(name for name in hashes if name.lower() == path.name.lower())
        assert hashlib.sha256(path.read_bytes()).hexdigest() == hashes[original_name]
    assert sentinel.read_bytes() == b"synthetic collision sentinel"
    print("PASS: all original file bytes, extensions, scene/file IDs and metadata preserved; every native destination confined to fixture source", flush=True)
    browser = dict(values, moveRules=move_rules("BrowserReview", "{studio}"), renamePattern="{title} - reviewed")
    settings(fixture, browser)
    return {"scenes": [scene["id"] for scene in current], "browserSettings": browser}


def exercise_organization_recovery(fixture):
    status = lambda: operation(fixture, "dirtyTasks", mode="organizationRecoveryStatus")
    assert status() == {"required": False}
    before = scenes(fixture)
    database = fixture.root / "plugins" / "dirtyPlugins" / "dirty_plugins.sqlite3"
    assert database.is_file()
    with sqlite3.connect(database) as connection:
        assert not connection.execute("SELECT value FROM dirty_metadata WHERE namespace='dirtyTasks.work' AND key='active'").fetchone()
        connection.execute("INSERT INTO dirty_metadata(namespace,key,value) VALUES('dirtyTasks.work','active',?)", (json.dumps({"kind": "organization", "owner": "synthetic-interrupted-task"}),))
    assert status() == {"required": True}
    assert scenes(fixture) == before, "status checks must not change library files or associations"
    assert operation(fixture, "dirtyTasks", mode="recoverOrganization") == {"recovered": True}
    assert status() == {"required": False}
    assert operation(fixture, "dirtyTasks", mode="recoverOrganization") == {"recovered": False}
    assert scenes(fixture) == before
    print("PASS: recovery is offered only for a synthetic abandoned organization reservation; recovery clears status and preserves scene/file associations", flush=True)


def add_video_sources(root):
    with (root / "config.yml").open("a", encoding="utf-8") as config:
        config.write("\n")
        for name in ("archive", "alternate"):
            path = root / name
            path.mkdir()
            config.write("  - path: " + json.dumps(str(path)) + "\n    excludeimage: false\n    excludevideo: false\n")


def exercise_destinations(fixture):
    paths = [synthetic(fixture, "first", "green"), synthetic(fixture, "second", "red")]
    content = {path.name: hashlib.sha256(path.read_bytes()).digest() for path in paths}
    fixture.scan()
    before = {scene["files"][0]["id"]: scene["id"] for scene in scenes(fixture)}
    tagged = next(iter(before.values()))
    fixture.gql('mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}',
                {"input": {"id": tagged, "stash_ids": [{"endpoint": "https://example.invalid/graphql",
                                                        "stash_id": "10000000-0000-4000-8000-000000000001"}]}})
    migrated = preview(fixture, {"moveEnabled": True, "moveRequireStashId": True, "hierarchyLevels": ["Tagged"]})
    assert [op["scene_id"] for op in migrated["operations"] if op["status"] == "ready"] == [tagged], migrated
    print("PASS: the former Stash ID requirement moves only scenes with a Stash ID", flush=True)
    target, alternate = fixture.root / "archive", fixture.root / "alternate"
    values = {"moveEnabled": True,
              "moveRules": [{"name": "Unorganized", "condition": {"scene": {"organized": False}, "find": {}, "query": ""},
                             "destinationRoot": str(target), "hierarchyLevels": ["By height", "{height}"]}]}
    settings(fixture, values)
    summary = operation(fixture, "dirtyTasks", mode="ruleSummary", settings=values, action="move", seed=1)
    planned = preview(fixture, values)
    assert (summary["total"], summary["unmatched"], summary["rules"][0]["count"]) == (2, 0, 2)
    assert summary["rules"][0]["example"]["destination_path"] in {op["destination_path"] for op in planned["operations"]}
    assert planned["summary"]["cross_source"] == 2, planned
    override = {planned["operations"][0]["file_id"]: str(alternate)}
    revised = operation(fixture, "dirtyTasks", mode="preview", settings=values, overrides=override)
    assert planned["plan_digest"] != revised["plan_digest"] and all(path.exists() for path in paths)
    assert "overrides" not in settings(fixture)
    result = operation(fixture, "dirtyTasks", mode="execute", expectedStrategyHash=revised["strategy_hash"],
                       expectedPlanDigest=revised["plan_digest"])
    assert result["completed"] == 2 and result["failed"] == 0, result
    after = scenes(fixture)
    assert {scene["files"][0]["id"]: scene["id"] for scene in after} == before
    for scene in after:
        item = scene["files"][0]
        path = Path(item["path"])
        expected = alternate if item["id"] in override else target
        assert path.parent.parent == expected / "By height" and hashlib.sha256(path.read_bytes()).digest() == content[path.name]
    assert not any(path.exists() for path in paths)
    print("PASS: native moves across three Stash sources preserve file IDs, scenes and content with a one-run override", flush=True)


def main():
    args = parse_arguments(__doc__)
    with open_fixture(args, "DirtyTasks", prepare=add_video_sources) as routing:
        exercise_destinations(routing)
    with open_fixture(args, "DirtyTasks") as fixture:
        verify_frontend(fixture)
        ids = exercise(fixture)
        exercise_tag_updates(fixture, operation, settings)
        exercise_organization_recovery(fixture)
        print("FIXTURE_IDS " + json.dumps(ids), flush=True)
        serve(args, fixture, "/plugins/dirty-plugins?plugin=dirtyTasks&docsCapture=1")


if __name__ == "__main__":
    main()
