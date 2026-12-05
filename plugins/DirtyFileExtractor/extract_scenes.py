#!/usr/bin/env python3
"""Backend for the DirtyFileExtractor plugin.

Stash invokes this program with its raw plugin protocol: a JSON object is read
from stdin and a JSON result is written to stdout. The browser passes scene,
marker, or image IDs; source paths are always resolved from Stash's GraphQL API.
"""

from __future__ import annotations

import math
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Iterable

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract_scenes_destinations import (
    sanitize_folder_name, destination_key, resolve_destination,
    resolve_generated_destination, reserve_destination, marker_clip_basename, format_bytes,
)
from extract_scenes_metadata import DEFAULTS, LIMITS, OPTIONS
from extract_scenes_plan import ExtractionOptions, ExtractionPlan, ExtractionProgress

PLUGIN_ID = "extractScenes"
VALID_COLLISION_POLICIES = {option["value"] for option in OPTIONS["collisionPolicy"]}
COPY_CHUNK_SIZE = 4 * 1024 * 1024
PROGRESS_INTERVAL_SECONDS = 0.5
SELECTION_BATCH_SIZE = 100
# Stash's IDs lookup fails a batch containing a deleted scene. ID criteria
# preserve missing-item reporting; 25 terms stay below SQLite's parser depth.
SCENE_SELECTION_BATCH_SIZE = 25


for folder in ("dirtyPlugins", "DirtyPlugins"):  # installed plugin ID, then source directory
    shared = Path(__file__).resolve().parent.parent / folder
    if (shared / "dirty_plugins_storage.py").is_file():
        sys.path.insert(0, str(shared))
        break
else:
    raise RuntimeError("DirtyPlugins shared storage is not installed")
import dirty_plugins_storage as shared_storage
from dirty_plugins_client import StashClient as BaseClient, contain_child_process, stash_tools
from dirty_plugins_protocol import Reporter
import dirty_plugins_protocol as protocol


class PluginError(RuntimeError):
    """An error that should be reported cleanly to Stash."""


class StashClient(BaseClient):
    def __init__(self, server_connection):
        super().__init__(server_connection, timeout=60, error_type=PluginError)
        self._ffmpeg_path = None
        self._ffmpeg_error = None

    def scenes(self, scene_ids: Iterable[str]) -> list[dict[str, Any]]:
        query = """
          query DirtyFileExtractorScenes($scene: SceneFilterType!, $filter: FindFilterType!) {
            findScenes(scene_filter: $scene, filter: $filter) {
              scenes { id title files { id path basename } }
            }
          }
        """
        condition = None
        for value in reversed(list(scene_ids)):
            criterion = {"id": {"value": int(value), "modifier": "EQUALS"}}
            if condition is not None:
                criterion["OR"] = condition
            condition = criterion
        if condition is None:
            return []
        data = self.call(query, {"scene": condition, "filter": {"per_page": SCENE_SELECTION_BATCH_SIZE}})
        return (data.get("findScenes") or {}).get("scenes") or []

    def markers(self, marker_ids: Iterable[str]) -> list[dict[str, Any]]:
        query = """
          query DirtyFileExtractorMarkers($ids: [ID!]) {
            findSceneMarkers(ids: $ids) {
              scene_markers {
                id
                title
                seconds
                end_seconds
                scene { id title files { id path basename duration } }
              }
            }
          }
        """
        data = self.call(query, {"ids": [str(value) for value in marker_ids]})
        result = data.get("findSceneMarkers") or {}
        return result.get("scene_markers") or []

    def images(self, image_ids: Iterable[str]) -> list[dict[str, Any]]:
        query = """
          query DirtyFileExtractorImages($ids: [ID!]) {
            findImages(ids: $ids) {
              images {
                id
                title
                visual_files {
                  ... on ImageFile { id path basename }
                  ... on VideoFile { id path basename }
                }
              }
            }
          }
        """
        data = self.call(query, {"ids": [str(value) for value in image_ids]})
        result = data.get("findImages") or {}
        return result.get("images") or []

    def ffmpeg_path(self) -> str:
        if self._ffmpeg_error is not None:
            raise PluginError(self._ffmpeg_error)
        if self._ffmpeg_path is None:
            try:
                self._ffmpeg_path = stash_tools(self)["ffmpeg"]
                if not self._ffmpeg_path:
                    raise PluginError(
                        "FFmpeg is required to extract markers but was not found. Set FFmpeg Executable Path "
                        "in Stash's settings"
                    )
            except Exception as error:
                # Every failed marker keeps its own result, without repeating
                # the same failed configuration lookup for the rest of the run.
                self._ffmpeg_error = str(error)
                raise
        return self._ffmpeg_path

    def extract_marker_clip(self, source: Path, destination: Path, start_seconds: float, end_seconds: float, on_progress: Any) -> None:
        extract_marker_clip(self.ffmpeg_path(), source, destination, start_seconds, end_seconds, on_progress)


def as_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"1", "true", "yes", "on"}:
            return True
        if normalized in {"0", "false", "no", "off"}:
            return False
    if value is None:
        return default
    return bool(value)


def number_setting(settings: dict[str, Any], key: str, label: str) -> float:
    value = settings.get(key)
    if value is None or value == "":
        return DEFAULTS[key]
    bounds = LIMITS.get(key, {})
    try:
        result = float(value)
    except (TypeError, ValueError) as exc:
        raise PluginError(f"{label} must be a number (received {value!r})") from exc
    if not math.isfinite(result):
        raise PluginError(f"{label} must be a number (received {value!r})")
    if "min" in bounds and result < bounds["min"]:
        raise PluginError(f"{label} must be at least {bounds['min']:g}")
    if "max" in bounds and result > bounds["max"]:
        raise PluginError(f"{label} must be at most {bounds['max']:g}")
    return result


def finite_seconds(value: Any) -> float | None:
    """A time in seconds, or None when it is missing or not a finite number."""
    if isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _unique_ids(raw_ids: Any) -> list[str]:
    if raw_ids is None:
        return []
    if not isinstance(raw_ids, list):
        raise PluginError("Selected item IDs must be provided as a list")
    result: list[str] = []
    seen: set[str] = set()
    for value in raw_ids:
        item_id = str(value).strip()
        if item_id and item_id not in seen:
            result.append(item_id)
            seen.add(item_id)
    return result


def selections_from_args(args: dict[str, Any]) -> dict[str, list[str]]:
    selections = {kind: _unique_ids(args.get(f"{kind}_ids")) for kind in ("scene", "marker", "image")}
    if not any(selections.values()):
        raise PluginError("Select at least one scene, marker, or image before starting the copy")
    return selections


def _discard_partial(path: Path) -> None:
    """Best-effort removal of an unfinished temporary output."""
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def copy_file_chunked(source: Path, destination: Path, on_chunk: Any, max_bytes_per_second: float = 0) -> None:
    """Copy through a temporary sibling while reporting transferred bytes."""
    temporary = destination.with_name(f".{destination.name}.extract-scenes-{uuid.uuid4().hex}.part")
    started = time.monotonic()
    transferred = 0
    try:
        with source.open("rb") as input_file, temporary.open("xb") as output_file:
            while True:
                chunk = input_file.read(COPY_CHUNK_SIZE)
                if not chunk:
                    break
                output_file.write(chunk)
                transferred += len(chunk)
                on_chunk(len(chunk))
                if max_bytes_per_second > 0:
                    expected_elapsed = transferred / max_bytes_per_second
                    delay = expected_elapsed - (time.monotonic() - started)
                    if delay > 0:
                        time.sleep(delay)
        shutil.copystat(source, temporary)
        os.replace(temporary, destination)
    except BaseException:
        _discard_partial(temporary)
        raise


def _ffmpeg_timestamp(value: float) -> str:
    return f"{max(0.0, float(value)):.6f}"


def _parse_ffmpeg_time(value: str) -> float:
    try:
        hours, minutes, seconds = value.strip().split(":", 2)
        return int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    except (TypeError, ValueError):
        return 0.0


def extract_marker_clip(ffmpeg_path: str, source: Path, destination: Path, start_seconds: float, end_seconds: float, on_progress: Any, *, timeout: float | None = None) -> None:
    """Create an accurate MP4 clip for one marker through FFmpeg."""
    duration = float(end_seconds) - float(start_seconds)
    if not math.isfinite(duration) or not math.isfinite(start_seconds) or start_seconds < 0 or duration <= 0:
        raise PluginError(f"Invalid marker interval: {start_seconds!r} to {end_seconds!r}")
    temporary = destination.with_name(f".{destination.stem}.extract-scenes-{uuid.uuid4().hex}.part.mp4")
    command = [
        ffmpeg_path, "-hide_banner", "-loglevel", "error", "-nostdin",
        "-ss", _ffmpeg_timestamp(start_seconds), "-i", str(source), "-t", _ffmpeg_timestamp(duration),
        "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "0",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "192k",
        "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-y", str(temporary),
    ]
    process = None
    try:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        cleanup = lambda: None
        reader = None
        output_lines: list[str] = []
        progress = 0.0
        def read():
            nonlocal progress
            for raw_line in iter(lambda: process.stdout.readline(4096), b""):
                line = raw_line.decode("utf-8", errors="replace").strip()
                if line.startswith("out_time="):
                    elapsed = _parse_ffmpeg_time(line.split("=", 1)[1])
                    progress = min(max(elapsed / duration, 0.0), 1.0)
                elif line and not line.startswith("progress="):
                    output_lines.append(line)
                    del output_lines[:-20]
        try:
            cleanup = contain_child_process(process)
            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            # Long clips get more time; every clip has a hard one-hour ceiling.
            deadline = time.monotonic() + (timeout if timeout is not None else max(120, min(3600, duration * 20)))
            while process.poll() is None:
                on_progress(progress)
                if time.monotonic() >= deadline:
                    raise PluginError("FFmpeg marker extraction timed out")
                try:
                    process.wait(timeout=0.2)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()
            cleanup()
            if reader:
                reader.join(timeout=2)
            process.stdout.close()
        if process.returncode != 0:
            detail = "\n".join(output_lines).strip()
            raise PluginError(f"FFmpeg marker extraction failed with exit code {process.returncode}" + (f": {detail}" if detail else ""))
        # Callback cancellation still aborts before the output is published.
        on_progress(1.0)
        os.replace(temporary, destination)
    except FileNotFoundError as exc:
        _discard_partial(temporary)
        if process is None:
            raise PluginError(f"FFmpeg executable was not found: {ffmpeg_path}") from exc
        raise
    except BaseException:
        _discard_partial(temporary)
        raise


def _scene_item(scene: dict[str, Any]) -> dict[str, Any]:
    scene_id = str(scene.get("id") or "")
    return {
        "kind": "scene",
        "id": scene_id,
        "title": scene.get("title"),
        "folder_kind": "scene",
        "folder_id": scene_id,
        "files": scene.get("files") or [],
    }


def resolve_selected_items(
    client: StashClient,
    selections: dict[str, list[str]],
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    items: list[dict[str, Any]] = []
    missing: list[dict[str, str]] = []

    scene_ids = selections.get("scene", [])
    scenes_by_id = _selected_by_id(client.scenes, scene_ids, SCENE_SELECTION_BATCH_SIZE)
    for scene_id in scene_ids:
        scene = scenes_by_id.get(scene_id)
        if scene:
            items.append(_scene_item(scene))
        else:
            missing.append({"scene_id": scene_id, "reason": "scene not found"})

    marker_ids = selections.get("marker", [])
    markers_by_id = _selected_by_id(client.markers, marker_ids)
    for marker_id in marker_ids:
        marker = markers_by_id.get(marker_id)
        if not marker:
            missing.append({"marker_id": marker_id, "reason": "marker not found"})
            continue
        scene = marker.get("scene")
        if not scene:
            missing.append({"marker_id": marker_id, "reason": "marker has no parent scene"})
            continue
        items.append({
            **_scene_item(scene), "kind": "marker", "id": marker_id, "marker_title": marker.get("title"),
            "seconds": marker.get("seconds"), "end_seconds": marker.get("end_seconds"),
        })

    image_ids = selections.get("image", [])
    images_by_id = _selected_by_id(client.images, image_ids)
    for image_id in image_ids:
        image = images_by_id.get(image_id)
        if not image:
            missing.append({"image_id": image_id, "reason": "image not found"})
            continue
        items.append({"kind": "image", "id": image_id, "title": image.get("title"), "folder_kind": "image",
                      "folder_id": image_id, "files": image.get("visual_files") or []})

    return items, missing


def _selected_by_id(fetch, ids, batch_size=SELECTION_BATCH_SIZE):
    unique = list(dict.fromkeys(ids))
    result = {}
    for offset in range(0, len(unique), batch_size):
        result.update((str(item["id"]), item) for item in fetch(unique[offset:offset + batch_size]))
    return result


def _normalize_extraction_settings(settings: dict[str, Any]) -> ExtractionOptions:
    destination_value = str(settings.get("destinationFolder") or DEFAULTS["destinationFolder"]).strip()
    if not destination_value:
        raise PluginError("Set Destination folder under Settings > Plugins > DirtyFileExtractor first")

    destination_root = Path(os.path.expandvars(os.path.expanduser(destination_value)))
    if destination_root.exists() and not destination_root.is_dir():
        raise PluginError(f"Destination is not a folder: {destination_root}")

    policy = str(settings.get("collisionPolicy") or DEFAULTS["collisionPolicy"]).strip().lower()
    if policy not in VALID_COLLISION_POLICIES:
        raise PluginError(f"File collision policy must be rename, skip, or overwrite (received {policy!r})")
    return ExtractionOptions(destination_root, policy,
                             as_bool(settings.get("createSceneFolders"), DEFAULTS["createSceneFolders"]),
                             as_bool(settings.get("dryRun"), DEFAULTS["dryRun"]),
                             number_setting(settings, "maxCopySpeedMBps", "Maximum copy speed (MiB/s)"),
                             number_setting(settings, "defaultMarkerSeconds", "Default marker clip length (seconds)"))


SKIP_REASONS = {
    "skip": "a file with that name already exists and the collision policy is skip",
    "same-file": "the destination is the source file itself",
}


def _item_label(entry: dict[str, str]) -> str:
    kind = next((kind for kind in ("marker", "scene", "image") if entry.get(f"{kind}_id")), None)
    label = f"{kind} {entry[f'{kind}_id']}" if kind else "file"
    return label + (f" ({entry['source']})" if entry.get("source") else "")


def _skip_message(entry: dict[str, str]) -> str:
    return f"Skipped {_item_label(entry)}: {SKIP_REASONS.get(entry.get('reason'), entry.get('reason'))}"


def _log_unprocessed(plan: ExtractionPlan, reporter) -> None:
    """Name each item that will produce no file, so the log explains a short result."""
    for entry in plan.missing:
        reporter.error(f"Missing {_item_label(entry)}: {entry.get('reason')}")
    for entry in plan.skipped:
        reporter.info(_skip_message(entry))


def _create_folder(folder: Path, created: list[Path]) -> None:
    """Create folder and remember each level this run added."""
    new_levels = []
    while not folder.exists() and folder.parent != folder:
        new_levels.append(folder)
        folder = folder.parent
    for level in reversed(new_levels):
        level.mkdir(exist_ok=True)
        created.append(level)


def _remove_empty_folders(created: list[Path]) -> None:
    """A run that wrote nothing into a folder it created leaves no empty folder behind."""
    for folder in reversed(created):
        try:
            folder.rmdir()
        except OSError:
            pass  # It holds output, or something else uses it.


def _plan_extraction_items(items, options: ExtractionOptions, initial_missing=()) -> ExtractionPlan:
    plan = ExtractionPlan(operations=[], skipped=[], missing=list(initial_missing), destinations=set())
    seen_sources: set[str] = set()
    for item in items:
        _plan_extraction_item(item, options, plan, seen_sources)
    return plan


def _plan_extraction_item(item, options: ExtractionOptions, plan: ExtractionPlan, seen_sources: set[str]) -> None:
    dry_run, policy = options.dry_run, options.policy
    pending, skipped, missing, planned_destinations = plan.operations, plan.skipped, plan.missing, plan.destinations
    kind = str(item.get("kind") or "item")
    item_id = str(item.get("id") or "")
    item_destination = options.destination_root
    if options.create_item_folders:
        folder_name = sanitize_folder_name(item.get("title"), str(item.get("folder_id") or item_id), str(item.get("folder_kind") or kind))
        item_destination = options.destination_root / folder_name

    files = item.get("files") or []
    if not files:
        missing.append({f"{kind}_id": item_id, "reason": f"{kind} has no files"})
        return

    if kind == "marker":
        source_info = files[0]
        # Each bad record is reported on its own, so the rest of the selection still extracts.
        start_seconds = finite_seconds(item.get("seconds"))
        if start_seconds is None:
            missing.append({"marker_id": item_id, "reason": f"marker start time is not a number ({item.get('seconds')!r})"})
            return
        # A duration Stash does not know counts as unknown, like 0.
        video_seconds = finite_seconds(source_info.get("duration")) or 0.0
        if 0 < video_seconds <= start_seconds:
            missing.append({"marker_id": item_id, "reason": "marker starts at or after the end of the video"})
            return
        if item.get("end_seconds") is not None:
            end_seconds = finite_seconds(item["end_seconds"])
            if end_seconds is None:
                missing.append({"marker_id": item_id,
                                "reason": f"marker end time is not a number ({item['end_seconds']!r})"})
                return
        else:
            end_seconds = start_seconds + options.default_marker_seconds
            if video_seconds > 0:
                end_seconds = min(end_seconds, video_seconds)
        if start_seconds < 0 or end_seconds <= start_seconds:
            missing.append({"marker_id": item_id, "reason": "marker end time is not after its start time"})
            return
        source = Path(str(source_info.get("path") or ""))
        if not source.is_file():
            missing.append({"marker_id": item_id, "source": str(source), "reason": "source file not found"})
            return
        basename = marker_clip_basename(str(source_info.get("basename") or source.name), item.get("marker_title"), item_id)
        final_destination, action = resolve_generated_destination(item_destination / basename, policy, planned_destinations)
        if action == "skip":
            skipped.append({"marker_id": item_id, "source": str(source), "reason": action})
            return
        planned_destinations.add(destination_key(final_destination))
        pending.append({
            "kind": "marker", "marker_id": item_id, "source_path": source, "seconds": start_seconds, "end_seconds": end_seconds,
            "destination_path": final_destination, "action": "dry-run" if dry_run else action, "size": 0,
        })
        return

    for file_info in files:
        source = Path(str(file_info.get("path") or ""))
        source_key = os.path.normcase(os.path.abspath(str(source)))
        if source_key in seen_sources:
            skipped.append({"source": str(source), "reason": "duplicate selection"})
            continue
        seen_sources.add(source_key)

        if not source.is_file():
            missing.append({"source": str(source), "reason": "source file not found"})
            continue

        basename = str(file_info.get("basename") or source.name)
        final_destination, action = resolve_destination(source, item_destination / basename, policy, planned_destinations)
        if action in {"skip", "same-file"}:
            skipped.append({"source": str(source), "reason": action})
            continue
        planned_destinations.add(destination_key(final_destination))
        pending.append({
            "kind": kind, "source_path": source, "destination_path": final_destination,
            "action": "dry-run" if dry_run else action, "size": source.stat().st_size,
        })


def _execute_extraction_plan(plan: ExtractionPlan, options: ExtractionOptions, reporter, marker_clip_extractor):
    pending, planned_destinations, skipped = plan.operations, plan.destinations, plan.skipped
    policy, dry_run = options.policy, options.dry_run
    copied: list[dict[str, str]] = []
    failed: list[dict[str, str]] = []
    created_folders: list[Path] = []
    progress = ExtractionProgress(pending, reporter, PROGRESS_INTERVAL_SECONDS)
    for index, item in enumerate(pending, start=1):
        source = item["source_path"]
        final_destination = item["destination_path"]
        file_size = int(item["size"])

        if not dry_run:
            _create_folder(final_destination.parent, created_folders)
        claimed = False
        if not dry_run and policy != "overwrite":
            claimed = reserve_destination(final_destination)
            if not claimed:
                # Another process claimed the planned name after planning.
                # Release our reservation and resolve a fresh collision.
                planned_destinations.discard(destination_key(final_destination))
                if item["kind"] == "marker":
                    final_destination, action = resolve_generated_destination(final_destination, policy, planned_destinations)
                else:
                    final_destination, action = resolve_destination(source, final_destination, policy, planned_destinations)
                if action in {"skip", "same-file"}:
                    skipped.append({"source": str(source), "reason": action})
                    reporter.info(_skip_message(skipped[-1]))
                    continue
                if not reserve_destination(final_destination):
                    raise PluginError(
                        f"Destination {final_destination} was claimed by another "
                        "process. Re-run the extraction to resolve collisions."
                    )
                planned_destinations.add(destination_key(final_destination))
                claimed = True
                item["destination_path"] = final_destination

        if item["kind"] == "marker":
            reporter.info(
                f"[{index}/{len(pending)}] Extracting marker {item['marker_id']} "
                f"({item.get('seconds')}–{item.get('end_seconds')} seconds) from "
                f"{source} -> {final_destination}"
            )
        else:
            reporter.info(
                f"[{index}/{len(pending)}] Copying {source} -> {final_destination} "
                f"({format_bytes(file_size)})"
            )

        if not dry_run:
            try:
                if item["kind"] == "marker" and marker_clip_extractor is None:
                    raise PluginError("Marker clip extraction is unavailable")
                if item["kind"] == "marker":
                    marker_clip_extractor(source, final_destination, float(item["seconds"]), float(item["end_seconds"]),
                                          progress.marker_callback(index))
                else:
                    copy_file_chunked(source, final_destination, progress.copy_callback(), options.max_copy_speed_bytes)
            except BaseException as exc:
                if claimed:
                    try:
                        if final_destination.stat().st_size == 0:
                            final_destination.unlink()
                    except OSError:
                        pass
                if not isinstance(exc, Exception):
                    # Never swallow KeyboardInterrupt/SystemExit.
                    raise
                # A single unreadable source or failed copy must not discard the
                # items already completed in this run.
                reporter.error(f"[{index}/{len(pending)}] Failed {source}: {exc}")
                failed.append({"source": str(source), "destination": str(final_destination), "kind": str(item["kind"]), "error": str(exc)})
                continue

        progress.complete(index, file_size)
        reporter.info(f"[{index}/{len(pending)}] Finished {final_destination}")
        copied.append({"source": str(source), "destination": str(final_destination), "action": str(item["action"]), "kind": str(item["kind"])})

    _remove_empty_folders(created_folders)
    return copied, failed


def _extraction_result(options, requested_counts, copied, skipped, missing, failed):
    return {
        "destination": str(options.destination_root),
        "dry_run": options.dry_run,
        "scenes_requested": requested_counts.get("scene", 0),
        "markers_requested": requested_counts.get("marker", 0),
        "images_requested": requested_counts.get("image", 0),
        "files_copied": len(copied),
        "marker_clips_extracted": sum(1 for item in copied if item.get("kind") == "marker"),
        "files_skipped": len(skipped),
        "files_missing": len(missing),
        "files_failed": len(failed),
        "copied": copied,
        "skipped": skipped,
        "missing": missing,
        "failed": failed,
    }


def _copy_resolved_items(
    items: Iterable[dict[str, Any]],
    requested_counts: dict[str, int],
    settings: dict[str, Any],
    reporter: Reporter | None = None,
    initial_missing: Iterable[dict[str, str]] = (),
    marker_clip_extractor: Any | None = None,
) -> dict[str, Any]:
    reporter = reporter or Reporter()
    options = _normalize_extraction_settings(settings)
    total_requested = sum(requested_counts.values())
    reporter.info(f"Preparing {total_requested} selected item{'s' if total_requested != 1 else ''}")
    reporter.progress(0.0)
    plan = _plan_extraction_items(items, options, initial_missing)
    pending = plan.operations
    size_description = format_bytes(sum(int(item["size"]) for item in pending))
    marker_clip_count = sum(1 for item in pending if item["kind"] == "marker")
    if marker_clip_count:
        size_description += f" plus {marker_clip_count} marker clip{'s' if marker_clip_count != 1 else ''}"
    reporter.info(f"Resolved {len(pending)} file{'s' if len(pending) != 1 else ''} ({size_description}) for destination {options.destination_root}")
    if options.max_copy_speed_mib > 0:
        reporter.info(f"Copy speed limited to {options.max_copy_speed_mib:g} MiB/s")
    else:
        reporter.info("Copy speed is unlimited")
    _log_unprocessed(plan, reporter)

    copied, failed = _execute_extraction_plan(plan, options, reporter, marker_clip_extractor)
    reporter.progress(1.0)
    reporter.info(
        f"DirtyFileExtractor finished: {len(copied)} copied, {len(plan.skipped)} skipped, "
        f"{len(plan.missing)} missing, {len(failed)} failed"
    )
    return _extraction_result(options, requested_counts, copied, plan.skipped, plan.missing, failed)


def copy_selected(
    client: StashClient,
    selections: dict[str, list[str]],
    settings: dict[str, Any],
    reporter: Reporter | None = None,
) -> dict[str, Any]:
    items, missing = resolve_selected_items(client, selections)
    counts = {kind: len(selections.get(kind, [])) for kind in selections}
    return _copy_resolved_items(items, counts, settings, reporter, missing, getattr(client, "extract_marker_clip", None))


def run(payload: dict[str, Any], reporter: Reporter | None = None) -> dict[str, Any]:
    reporter = reporter or Reporter()
    server_connection = payload.get("server_connection") or {}
    if not isinstance(server_connection, dict):
        raise PluginError("Missing Stash server connection details")
    args = payload.get("args") or {}
    if not isinstance(args, dict):
        raise PluginError("Plugin arguments must be an object")

    reporter.info("DirtyFileExtractor started")
    client = StashClient(server_connection)
    reporter.info("Reading DirtyFileExtractor settings")
    settings = shared_storage.get_plugin_settings(PLUGIN_ID)
    return copy_selected(client, selections_from_args(args), settings, reporter)


def main() -> int:
    return protocol.serve("DirtyFileExtractor", run, default_mode="copy")


if __name__ == "__main__":
    raise SystemExit(main())
