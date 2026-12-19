#!/usr/bin/env python3
"""Plan and execute safe file organization in DirtyTasks."""

from __future__ import annotations

import hashlib
import json
import os
import random
import re
import stat
import sys
import uuid
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dirty_tasks_metadata import CONSTANTS as ALL_CONSTANTS
import dirty_tasks_destinations as routes
CONSTANTS = ALL_CONSTANTS["organization"]  # noqa: E402
from dirty_tasks_templates import (
    _clean_text, scene_variables, scene_template_variables, template_variable_names, _normalized_path,
    find_source_root, render_destination_folder, render_destination_filename, validate_destination,
)


# These storage keys predate DirtyTasks. Keep existing approvals and job claims readable.
REVIEW_NAMESPACE = "dirtyTidy.reviewedPlans"
AUTOMATION_NAMESPACE = "dirtyTidy.automationJobs"
TAG_AUTOMATION_NAMESPACE = "dirtyTidy.tagUpdateJobs"
PERFORMER_AUTOMATION_NAMESPACE = "dirtyTidy.performerUpdateJobs"
STRATEGY_VERSION = 7
DEFAULT_SETTINGS = CONSTANTS["defaultSettings"]
AUTOMATION_MODES = {"manual", "scan", "identify", "schedule"}
TRIGGERS = {"scan", "identify", "schedule"}
STRATEGY_SETTING_KEYS = (
    "moveEnabled",
    "renameEnabled",
    "maxFilenameLength",
    "multiValueSeparator",
)
TAG_MODES = ("merge", "replace")


for folder in ("dirtyPlugins", "DirtyPlugins"):  # installed plugin ID, then source directory
    shared = Path(__file__).resolve().parent.parent / folder
    if (shared / "dirty_plugins_storage.py").is_file():
        sys.path.insert(0, str(shared))
        break
else:
    raise RuntimeError("DirtyPlugins shared storage is not installed")
import dirty_plugins_storage as shared_storage
from dirty_tasks_settings import PLUGIN_ID, get_section
from dirty_plugins_client import StashClient as BaseClient
from dirty_plugins_protocol import Reporter
from dirty_tasks_tags import update_scene_tags
SCENE_QUERY_PAGE_SIZE = 100


def snapshot_fields(settings: dict[str, Any]) -> str:
    """Fetch the reviewed strategy's inputs, plus the identities/labels needed by the plan."""
    templates = [level for rule in settings["moveRules"] for level in rule["hierarchyLevels"]] \
        if settings["moveEnabled"] else []
    if settings["renameEnabled"]:
        templates = [*templates, *(rule["pattern"] for rule in settings["renameRules"])]
    names = {name for template in templates for name in template_variable_names(template)}
    scene_fields = ["id title"]
    for tokens, fields in (
        ({"date", "year", "month", "day"}, "date"),
        ({"rating", "grade", "rating_bucket"}, "rating100"),
        ({"organized"}, "organized"),
        ({"studio", "parent_studio"}, "studio { name parent_studio { name } }"),
        ({"performers", "first_performer", "female_performers", "females_performers", "male_performers",
          "first_female_performer", "first_male_performer", "performer_count"}, "performers { name gender }"),
        ({"tags", "first_tag"}, "tags { name }"),
        ({"group", "group_position"}, "groups { scene_index group { name } }"),
    ):
        if names & tokens:
            scene_fields.append(fields)
    if "stash_id" in names:
        scene_fields.append("stash_ids { stash_id }")
    file_fields = ["id path basename"]
    for tokens, fields in (
        ({"duration", "duration_bucket"}, "duration"),
        ({"resolution", "height"}, "height"),
        ({"video_codec"}, "video_codec"),
    ):
        if names & tokens:
            file_fields.append(fields)
    return " ".join([*scene_fields, "files { " + " ".join(file_fields) + " }"])


class PluginError(RuntimeError):
    """An error that should be shown cleanly in Stash."""


class StashClient(BaseClient):
    def __init__(self, server_connection):
        super().__init__(server_connection, timeout=120, error_type=PluginError)

    def library_snapshot(self, settings: dict[str, Any]) -> tuple[list[str], list[dict[str, Any]]]:
        query = """
          query DirtyTasksScenes($filter: FindFilterType) {
            configuration { general { stashes { path excludeVideo } } }
            findScenes(filter: $filter) {
              count
              scenes {
                %s
              }
            }
          }
        """ % snapshot_fields(settings)
        scenes: list[dict[str, Any]] = []
        roots: list[str] = []
        page = 1
        total = None
        while total is None or len(scenes) < total:
            data = self.call(query, {"filter": {"page": page, "per_page": SCENE_QUERY_PAGE_SIZE, "sort": "id", "direction": "ASC"}})
            if not roots:
                stashes = ((data.get("configuration") or {}).get("general") or {}).get("stashes") or []
                roots = [str(stash["path"]) for stash in stashes if stash.get("path") and not stash.get("excludeVideo")]
            result = data.get("findScenes") or {}
            batch = result.get("scenes") or []
            total = int(result.get("count") or 0)
            scenes.extend(batch)
            if not batch:
                break
            page += 1
        if settings["moveEnabled"]:
            routes.match_scenes(self, scenes, settings["moveRules"])
        if settings["renameEnabled"]:
            routes.match_scenes(self, scenes, settings["renameRules"], routes.RENAME)
        return roots, scenes

    def file_path(self, file_id: str) -> str:
        data = self.call(
            "query DirtyTasksFile($ids:[ID!]) { findFiles(ids:$ids) { files { id path } } }",
            {"ids": [str(file_id)]},
        )
        files = (data.get("findFiles") or {}).get("files") or []
        return next((str(item.get("path") or "") for item in files if str(item.get("id")) == str(file_id)), "")

    def move_file(self, operation: dict[str, Any]) -> bool:
        if operation.get("cross_source"):
            config = self.call("query DirtyTasksSources { configuration { general { stashes { path excludeVideo } } } }")
            roots = [item["path"] for item in config["configuration"]["general"]["stashes"]
                     if item.get("path") and not item.get("excludeVideo")]
            if (find_source_root(operation["source_path"], roots) != operation["source"]
                    or routes.target_error(operation["destination_root"], operation["destination_folder"], roots)):
                raise PluginError("Stash sources changed after preview. Generate a new preview.")
        input_value: dict[str, Any] = {
            "ids": [str(operation["file_id"])],
            "destination_folder": operation["destination_folder"],
        }
        if operation["destination_basename"] != operation["source_basename"]:
            input_value["destination_basename"] = operation["destination_basename"]
        data = self.call("mutation DirtyTasksMove($input: MoveFilesInput!) { moveFiles(input: $input) }", {"input": input_value})
        return bool(data.get("moveFiles"))


def as_bool(value: Any, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "1", "yes", "on"}:
            return True
        if normalized in {"false", "0", "no", "off"}:
            return False
    if value is None:
        return default
    return bool(value)


def normalize_settings(raw: Any) -> dict[str, Any]:
    """Return the canonical strategy settings.

    This is the single source of truth for DirtyTasks organization settings. The settings
    panel mirrors these rules client-side so the strategy hash it saves always
    matches the plan the backend builds from the same values.
    """
    source = raw if isinstance(raw, dict) else {}
    try:
        max_length = int(source.get("maxFilenameLength", DEFAULT_SETTINGS["maxFilenameLength"]))
    except (TypeError, ValueError):
        max_length = int(DEFAULT_SETTINGS["maxFilenameLength"])
    separator_value = source.get("multiValueSeparator", DEFAULT_SETTINGS["multiValueSeparator"])
    if separator_value is None:
        separator_value = DEFAULT_SETTINGS["multiValueSeparator"]
    separator = str(separator_value)
    if not separator:
        separator = str(DEFAULT_SETTINGS["multiValueSeparator"])
    automation_mode = str(source.get("automationMode") or "manual").strip().lower()
    if automation_mode not in AUTOMATION_MODES:
        automation_mode = "manual"
    approved_hash = str(source.get("approvedStrategyHash") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", approved_hash):
        approved_hash = ""
    approved_digest = str(source.get("approvedPlanDigest") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", approved_digest):
        approved_digest = ""

    def endpoint(key):
        return source[key].strip() if isinstance(source.get(key), str) else ""

    def tag_mode(key):
        return source.get(key) if source.get(key) in TAG_MODES else "merge"
    return {
        "moveEnabled": as_bool(source.get("moveEnabled"), True),
        "moveRules": (routes.normalize_rules(source["moveRules"]) if "moveRules" in source else
                      routes.legacy_rules(source, DEFAULT_SETTINGS["moveRules"][0]["hierarchyLevels"])),
        "renameEnabled": as_bool(source.get("renameEnabled"), False),
        "renameRules": (routes.normalize_rename_rules(source["renameRules"]) if "renameRules" in source else
                        routes.legacy_rename_rules(source, DEFAULT_SETTINGS["renameRules"][0]["pattern"])),
        "maxFilenameLength": max(16, min(255, max_length)),
        "multiValueSeparator": separator[:10],
        "automationMode": automation_mode,
        "tagUpdateEnabled": as_bool(source.get("tagUpdateEnabled"), DEFAULT_SETTINGS["tagUpdateEnabled"]),
        "taggerEndpoint": endpoint("taggerEndpoint"),
        "tagUpdateMode": tag_mode("tagUpdateMode"),
        "performerUpdateEnabled": as_bool(source.get("performerUpdateEnabled"), False),
        "performerEndpoint": endpoint("performerEndpoint"),
        "performerUpdateMode": tag_mode("performerUpdateMode"),
        "approvedStrategyHash": approved_hash,
        "approvedPlanDigest": approved_digest,
    }


def strategy_hash(settings: dict[str, Any]) -> str:
    normalized = normalize_settings(settings)
    strategy = {
        "strategyVersion": STRATEGY_VERSION,
        "settings": {key: normalized[key] for key in STRATEGY_SETTING_KEYS},
    }
    # Keep approvals made before move rules valid while the lone rule still equals those settings.
    legacy = routes.legacy_form(normalized["moveRules"])
    if legacy is None:
        strategy["settings"]["moveRules"] = normalized["moveRules"]
    else:
        strategy["settings"].update(moveRequireStashId=legacy["moveRequireStashId"],
                                    hierarchyLevels=legacy["hierarchyLevels"])
        if legacy["destinationRoot"]:
            strategy["settings"]["destinationRoot"] = legacy["destinationRoot"]
    renames = routes.legacy_rename_form(normalized["renameRules"])
    if renames is None:
        strategy["settings"]["renameRules"] = normalized["renameRules"]
    else:
        strategy["settings"].update(renames)
    encoded = json.dumps(strategy, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _normalized_operation(operation: dict[str, Any]) -> dict[str, str]:
    source = str(operation.get("source_path") or "")
    destination = str(operation.get("destination_path") or "")
    return {
        "file_id": str(operation.get("file_id") or ""),
        "source_path": _normalized_path(source) if source else "",
        "destination_path": _normalized_path(destination) if destination else "",
    }


def operation_key(operation: dict[str, Any]) -> tuple[str, str, str]:
    normalized = _normalized_operation(operation)
    return normalized["file_id"], normalized["source_path"], normalized["destination_path"]


def source_fingerprint(path: str) -> list[int] | None:
    """Identify a regular source file without reading its media contents."""
    try:
        info = os.stat(path)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode):
        return None
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns]


def reviewed_operations(operations: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        ({**_normalized_operation(operation), "source_fingerprint": operation["source_fingerprint"]}
         for operation in operations if operation.get("status") == "ready"),
        key=lambda operation: (operation["file_id"], operation["source_path"], operation["destination_path"]),
    )


def reviewed_digest(strategy_digest: str, operations: Iterable[dict[str, Any]], overrides=None) -> str:
    # Stored paths are already canonical. Do not resolve them again: a later
    # symlink change must not reinterpret an earlier preview's authorization.
    ready = sorted(
        (operation["file_id"], operation["source_path"], operation["destination_path"], operation["source_fingerprint"])
        for operation in operations
    )
    identity = {"strategyHash": strategy_digest, "operations": ready}
    if overrides:
        identity["overrides"] = sorted(overrides.items())
    encoded = json.dumps(identity, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def plan_digest(strategy_digest: str, operations: Iterable[dict[str, Any]], overrides=None) -> str:
    """Identify the exact ready operations and source files in a preview."""
    return reviewed_digest(strategy_digest, reviewed_operations(operations), overrides)


def save_reviewed_plan(plan: dict[str, Any]) -> None:
    """Retain an immutable preview, including when another tab previews later."""
    operations = reviewed_operations(plan["operations"])
    overrides = routes.normalize_overrides(plan.get("overrides"))
    digest = reviewed_digest(plan["strategy_hash"], operations, overrides)
    if digest != plan["plan_digest"]:
        raise PluginError("The preview changed before it could be recorded. Generate a new preview.")
    payload = {"strategyHash": plan["strategy_hash"], "planDigest": digest, "operations": operations}
    if overrides:
        payload["overrides"] = overrides

    def retain(current):
        if current and current != payload:
            raise PluginError("The recorded preview does not match its identity. Generate a new preview.")
        return current or payload

    shared_storage.update_json_metadata(REVIEW_NAMESPACE, digest, retain)


def load_reviewed_plan(preview_digest: str, strategy_digest: str, *, overrides=None) -> dict[tuple[str, str, str], list[int]] | None:
    """Return only the operations and source identities in this exact preview."""
    if not re.fullmatch(r"[0-9a-f]{64}", preview_digest):
        return None
    raw = shared_storage.get_metadata(REVIEW_NAMESPACE, preview_digest)
    if not raw:
        return None
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict) or payload.get("strategyHash") != strategy_digest or payload.get("planDigest") != preview_digest:
        return None
    operations = payload.get("operations")
    if not isinstance(operations, list):
        return None
    for operation in operations:
        if not isinstance(operation, dict) or any(not isinstance(operation.get(key), str) or not operation[key]
                                                  for key in ("file_id", "source_path", "destination_path")):
            return None
        fingerprint = operation.get("source_fingerprint")
        if not isinstance(fingerprint, list) or len(fingerprint) != 4 or any(type(value) is not int for value in fingerprint):
            return None
    try:
        selected = routes.normalize_overrides(payload.get("overrides"))
    except ValueError:
        return None
    if reviewed_digest(strategy_digest, operations, selected) != preview_digest:
        return None
    if overrides is not None:
        overrides.update(selected)
    return {
        (operation["file_id"], operation["source_path"], operation["destination_path"]): operation["source_fingerprint"]
        for operation in operations
    }


def build_operation(scene: dict[str, Any], file_info: dict[str, Any], roots: list[str], settings: dict[str, Any], *,
                    normalize=None, scene_values=None, override=None, check_target=None) -> dict[str, Any]:
    source_path = str(file_info.get("path") or "")
    source_basename = str(file_info.get("basename") or Path(source_path).name)
    source_root = find_source_root(source_path, roots, normalize=normalize)
    warnings: list[str] = []
    invalid_tokens: set[str] = set()
    missing_tokens: set[str] = set()
    skipped_rename_tokens: set[str] = set()

    operation: dict[str, Any] = {
        "scene_id": str(scene.get("id") or ""),
        "scene_title": _clean_text(scene.get("title")),
        "file_id": str(file_info.get("id") or ""),
        "source": source_root or "",
        "destination_root": source_root or "",
        "source_path": source_path,
        "source_basename": source_basename,
        "destination_folder": str(Path(source_path).parent),
        "destination_basename": source_basename,
        "destination_path": source_path,
        "actions": [],
        "status": "ready",
        "warnings": warnings,
    }

    if not source_path or not source_root:
        operation["status"] = "blocked"
        warnings.append("The file is not inside a configured Stash source.")
        return operation
    fingerprint = source_fingerprint(source_path)
    if fingerprint is None:
        operation["status"] = "warning"
        warnings.append("Skipped because the Stash file record points to a missing or inaccessible source file.")
        return operation
    operation["source_fingerprint"] = fingerprint

    variables = scene_variables(scene, file_info, source_root, settings["multiValueSeparator"], scene_values=scene_values)
    # A scene that matches no rule keeps its folder or filename, like any scene outside a filter.
    move_rule = routes.matched_rule(settings, scene, variables) if settings["moveEnabled"] else 0
    rename_rule = routes.matched_rule(settings, scene, variables, routes.RENAME) if settings["renameEnabled"] else 0

    destination_folder = str(Path(source_path).parent)
    destination_root = source_root
    if move_rule:
        rule = settings["moveRules"][move_rule - 1]
        destination_root = override or rule["destinationRoot"] or source_root
        levels = rule["hierarchyLevels"]
        operation.update(can_route=True, destination_root=destination_root, destination_rule=move_rule,
                         cross_source=destination_root != source_root)
        folder = render_destination_folder(destination_root, levels, variables)
        if folder.error:
            operation["status"] = "blocked"
            warnings.append(folder.error)
            return operation
        destination_folder = folder.value
        error = (check_target(destination_root, destination_folder) if check_target else
                 routes.target_error(destination_root, destination_folder, roots, normalize))
        if error:
            operation["status"] = "blocked"
            operation["destination_folder"] = destination_folder
            operation["destination_path"] = str(Path(destination_folder) / source_basename)
            warnings.append(error)
            return operation
        missing_tokens.update(folder.missing)
        invalid_tokens.update(folder.invalid)

    destination_basename = source_basename
    if rename_rule:
        operation["rename_rule"] = rename_rule
        pattern = settings["renameRules"][rename_rule - 1]["pattern"]
        filename = render_destination_filename(source_basename, pattern, variables, settings["maxFilenameLength"])
        warnings.extend(filename.warnings)
        if filename.error:
            operation["status"] = "blocked"
            warnings.append(filename.error)
            return operation
        destination_basename = filename.value
        if len(scene.get("files") or []) > 1:
            variant = " - file-" + str(file_info["id"])
            name = Path(destination_basename)
            if len(variant) + len(name.suffix) >= settings["maxFilenameLength"]:
                variant = "-" + hashlib.sha256(str(file_info["id"]).encode()).hexdigest()[:8]
            limit = max(1, settings["maxFilenameLength"] - len(variant) - len(name.suffix))
            if not name.stem.endswith(variant):
                destination_basename = name.stem[:limit] + variant + name.suffix
        invalid_tokens.update(filename.invalid)
        skipped_rename_tokens.update(filename.missing)

    destination_path = str(Path(destination_folder) / destination_basename)
    operation["destination_folder"] = destination_folder
    operation["destination_basename"] = destination_basename
    operation["destination_path"] = destination_path

    if invalid_tokens:
        operation["status"] = "blocked"
        warnings.append("Unknown variables: " + ", ".join(sorted(invalid_tokens)))
    if missing_tokens:
        warnings.append("Used Unknown for: " + ", ".join(sorted(missing_tokens)))
    if skipped_rename_tokens:
        warnings.append("Skipped empty filename variables: " + ", ".join(sorted(skipped_rename_tokens)))
    validation = validate_destination(source_path, destination_root, source_basename, destination_folder, destination_basename, operation["status"], normalize=normalize)
    operation["status"] = validation.status
    operation["actions"] = validation.actions
    warnings.extend(validation.warnings)
    return operation


def build_plan(roots: list[str], scenes: list[dict[str, Any]], raw_settings: dict[str, Any], actions=None, *, overrides=None) -> dict[str, Any]:
    settings = normalize_settings(raw_settings)
    overrides = routes.normalize_overrides(overrides)
    operation_settings = dict(settings)
    if actions is not None:
        for action in ("move", "rename"):
            operation_settings[action + "Enabled"] = settings[action + "Enabled"] and action in actions
    # These caches live only for this plan. Execution builds a fresh plan and
    # retains its per-operation filesystem/identity checks before moving files.
    normalize = lru_cache(maxsize=None)(_normalized_path)
    @lru_cache(maxsize=None)
    def check_target(root, folder):
        return routes.target_error(root, folder, roots, normalize)

    operations = []
    for scene in scenes:
        scene_values = scene_template_variables(scene, settings["multiValueSeparator"])
        operations.extend(build_operation(scene, file_info, roots, operation_settings, normalize=normalize, scene_values=scene_values,
                                          override=overrides.get(str(file_info.get("id"))), check_target=check_target)
                          for file_info in scene.get("files") or [])

    destinations: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for operation in operations:
        if operation["status"] == "ready":
            destinations[normalize(operation["destination_path"])].append(operation)
    for duplicates in destinations.values():
        if len(duplicates) < 2:
            continue
        blocked_scenes = []
        seen_scene_ids: set[str] = set()
        for duplicate in duplicates:
            scene_id = duplicate["scene_id"]
            if not scene_id or scene_id in seen_scene_ids:
                continue
            seen_scene_ids.add(scene_id)
            blocked_scenes.append({"id": scene_id, "title": duplicate["scene_title"]})
        for operation in duplicates:
            operation["status"] = "blocked"
            operation["warnings"].append("Multiple files in this plan have the same destination.")
            operation["blocked_scenes"] = blocked_scenes

    routes.check_capacity(operations)
    for operation in operations:
        if operation["status"] != "blocked" or operation.get("blocked_scenes"):
            continue
        operation["blocked_scenes"] = [
            {"id": operation["scene_id"], "title": operation["scene_title"]}
        ] if operation["scene_id"] else []

    counts = Counter(operation["status"] for operation in operations)
    action_counts = Counter(action for operation in operations for action in operation.get("actions") or [])
    digest = strategy_hash(settings)
    return {
        "strategy_hash": digest,
        "plan_digest": plan_digest(digest, operations, overrides),
        "roots": roots,
        "overrides": overrides,
        "settings": settings,
        "total": len(operations),
        "summary": {
            "ready": counts.get("ready", 0),
            "cross_source": sum(1 for op in operations if op.get("cross_source") and op["status"] == "ready"),
            "warnings": counts.get("warning", 0),
            "unchanged": counts.get("unchanged", 0),
            "blocked": counts.get("blocked", 0),
            "moves": action_counts.get("move", 0),
            "renames": action_counts.get("rename", 0),
        },
        "operations": operations,
    }


def _matching_files(scene, roots, settings, rules, key):
    candidates = scene[key]
    if not candidates:
        return
    files = scene.get("files") or []
    first = candidates[0]
    if not rules[first - 1].get("requireVariables"):
        for file in files:
            yield first, file
        return
    separator = settings["multiValueSeparator"]
    values = scene_template_variables(scene, separator)
    for file in files:
        # Count from Stash metadata without resolving every path on a network drive.
        root = find_source_root(file.get("path") or "", roots, normalize=os.path.normcase) or ""
        variables = scene_variables(scene, file, root, separator, scene_values=values)
        index = routes.matched_rule(settings, scene, variables, key)
        if index:
            yield index, file


def rule_summary(client, raw_settings, action, seed=None):
    """Count first matches from Stash metadata. Only sample files need filesystem checks."""
    if action not in ("move", "rename"):
        raise PluginError("Choose folder or filename rules.")
    settings = normalize_settings(raw_settings)
    settings[action + "Enabled"] = True  # Let the user try a strategy before enabling it.
    rules = settings[action + "Rules"]
    key = routes.DESTINATION if action == "move" else routes.RENAME
    roots, scenes = client.library_snapshot(settings)
    # A stable random order keeps the example comparable while editing a template.
    random.Random(seed).shuffle(scenes)
    results = [{"count": 0, "example": None} for _ in rules]
    # Limit filesystem work even if an entire source is offline.
    rule_field = "destination_rule" if action == "move" else "rename_rule"
    attempts_left = [5] * len(rules)
    unmatched = 0
    normalize = lru_cache(maxsize=None)(_normalized_path)
    for scene in scenes:
        seen = set()
        for index, file in _matching_files(scene, roots, settings, rules, key):
            row = results[index - 1]
            if index not in seen:
                row["count"] += 1
                seen.add(index)
            if row["example"] or not attempts_left[index - 1]:
                continue
            attempts_left[index - 1] -= 1
            op = build_operation(scene, file, roots, settings, normalize=normalize)
            if op["status"] in ("ready", "unchanged") and op.get(rule_field) == index:
                row["example"] = {field: op[field] for field in ("scene_id", "source_path", "destination_path")}
        if not seen:
            unmatched += 1
    return {"rules": results, "unmatched": unmatched, "total": len(scenes)}


def preview_plan(client: StashClient, raw_settings: dict[str, Any], record_review: bool = False, *, overrides=None) -> dict[str, Any]:
    # The settings panel filters and pages the complete plan locally.
    roots, scenes = client.library_snapshot(normalize_settings(raw_settings))
    plan = build_plan(roots, scenes, raw_settings, overrides=overrides)
    if record_review:
        save_reviewed_plan(plan)
    return plan


def execute_plan(
    client: StashClient,
    raw_settings: dict[str, Any],
    expected_hash: str,
    reporter: Reporter,
    expected_plan_digest: str = "",
    plan: dict[str, Any] | None = None,
    *,
    apply_approved_strategy: bool = False,
) -> dict[str, Any]:
    settings = normalize_settings(raw_settings)
    digest = strategy_hash(settings)
    if not expected_hash or expected_hash != digest:
        raise PluginError("The confirmed preview is stale. Generate and confirm a new preview.")
    overrides = {}
    reviewed = None if apply_approved_strategy else load_reviewed_plan(expected_plan_digest, expected_hash, overrides=overrides)
    if not apply_approved_strategy and reviewed is None:
        raise PluginError("The confirmed preview could not be found. Generate and confirm a new preview before running.")
    if plan is None:
        roots, scenes = client.library_snapshot(settings)
        plan = build_plan(roots, scenes, raw_settings, overrides=overrides)
    if not expected_hash or expected_hash != plan["strategy_hash"]:
        raise PluginError("The confirmed preview is stale. Generate and confirm a new preview.")

    ready = [operation for operation in plan["operations"] if operation["status"] == "ready"]
    unreviewed = 0
    reviewed_missing = 0
    if apply_approved_strategy:
        # Automation approves the rules for future libraries, including newly
        # scanned scenes. It must not be tied to the preview's file list.
        if settings["automationMode"] not in TRIGGERS or settings["approvedStrategyHash"] != plan["strategy_hash"]:
            raise PluginError("The current strategy has not been approved for automation.")
    else:
        # Manual execution only applies the exact operations the user confirmed.
        # A file that was warning/blocked at preview time (or appeared later) must
        # never move unseen.
        assert reviewed is not None
        confirmed = [operation for operation in ready if reviewed.get(operation_key(operation)) == operation["source_fingerprint"]]
        unreviewed = len(ready) - len(confirmed)
        reviewed_missing = len(reviewed) - len(confirmed)
        ready = confirmed

    ready_with_keys = [(operation, operation_key(operation)) for operation in ready]

    approval = "approved strategy" if apply_approved_strategy else "confirmed preview"
    reporter.info(
        f"DirtyTasks organization will apply {len(ready)} operation(s) from the {approval}; "
        f"{unreviewed} operation(s) are not part of the confirmed preview, "
        f"{plan['summary']['warnings']} warning(s), {plan['summary']['blocked']} blocked, "
        f"and {plan['summary']['unchanged']} unchanged."
    )
    completed: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    for index, (operation, confirmed_key) in enumerate(ready_with_keys, start=1):
        reporter.info(f"[{index}/{len(ready)}] {operation['source_path']} -> {operation['destination_path']}")
        entry = {key: operation[key] for key in ("file_id", "source_path", "destination_path")}
        try:
            # A long run must not rely on its initial snapshot. Recheck the file
            # ID's current Stash path and the filesystem immediately before move.
            current_path = client.file_path(operation["file_id"])
            if not current_path or _normalized_path(current_path) != confirmed_key[1] or operation_key(operation) != confirmed_key:
                raise PluginError("The source or destination path changed after the plan was checked.")
            if source_fingerprint(operation["source_path"]) != operation["source_fingerprint"]:
                raise PluginError("The source file changed or became inaccessible after the plan was checked.")
            validation = validate_destination(
                operation["source_path"], operation["destination_root"], operation["source_basename"],
                operation["destination_folder"], operation["destination_basename"], "ready",
            )
            if validation.status != "ready":
                raise PluginError("The destination is no longer safe: " + " ".join(validation.warnings))
            routes.check_capacity([operation])
            if operation["status"] != "ready":
                raise PluginError(operation["warnings"][-1])
            if not client.move_file(operation):
                raise PluginError("Stash did not confirm the move.")
            completed.append(entry)
        except Exception as exc:
            reporter.error(f"Failed {operation['source_path']}: {exc}")
            failed.append({**entry, "error": str(exc)})
        reporter.progress(index / max(len(ready), 1))

    reporter.progress(1.0)
    reporter.info(f"DirtyTasks organization finished: {len(completed)} completed, {len(failed)} failed.")
    return {
        "strategy_hash": plan["strategy_hash"],
        "plan_digest": plan["plan_digest"],
        "confirmed_plan_digest": "" if apply_approved_strategy else expected_plan_digest,
        "completed": len(completed),
        "failed": len(failed),
        "unreviewed": unreviewed,
        "reviewed_missing": reviewed_missing,
        "warnings": plan["summary"]["warnings"],
        "blocked": plan["summary"]["blocked"],
        "unchanged": plan["summary"]["unchanged"],
        "operations": completed,
        "failures": failed,
    }


def organization_actions(settings, trigger, scheduled=None):
    """Enabled actions using trigger; a schedule names the actions whose slot is due."""
    execution = get_section("execution")
    keys = ("move", "rename") if trigger != "schedule" else [key for key in ("move", "rename") if key in (scheduled or ())]
    return {key for key in keys if settings[key + "Enabled"] and execution[key] == trigger}


def queue_automation(client: StashClient, args: dict[str, Any], reporter: Reporter) -> dict[str, Any]:
    """Claim a completed job once before creating a task."""
    trigger = str(args.get("automationTrigger") or "").strip().lower()
    job_id = str(args.get("sourceJobId") or "").strip()
    start_time = str(args.get("sourceStartTime") or "").strip()
    if trigger not in TRIGGERS or not job_id or not start_time:
        raise PluginError("DirtyTasks organization automation requires the completed job's trigger, ID and start time")
    settings = normalize_settings(get_section("organization"))
    actions = organization_actions(settings, trigger, args.get("actions"))
    if not actions:
        return {"skipped": True, "reason": "disabled"}
    if not settings["approvedStrategyHash"] or settings["approvedStrategyHash"] != strategy_hash(settings):
        return {"skipped": True, "reason": "unapproved"}
    if shared_storage.internal_scan_check(job_id, start_time):
        return {"skipped": True, "reason": "internal"}
    if not settings["moveEnabled"] and not settings["renameEnabled"]:
        return {"skipped": True, "reason": "no actions enabled"}

    action = "move and rename scene files" if len(actions) == 2 else (
        "organize scene files into folders" if "move" in actions else "rename scene files"
    )
    return claim_automation_job(client, reporter, trigger, job_id, start_time, AUTOMATION_NAMESPACE,
                                "automation", action, {"actions": sorted(actions)} if trigger == "schedule" else {})


def claim_automation_job(client, reporter, trigger, job_id, start_time, namespace, mode, action, extra=None):
    key = json.dumps([trigger, job_id, start_time], separators=(",", ":"))
    token = uuid.uuid4().hex
    claimed = shared_storage.update_json_metadata(
        namespace, key, lambda current: current or {"token": token}
    )
    if claimed.get("token") != token:
        reporter.info(f"DirtyTasks organization skipped duplicate {trigger} job {job_id} ({start_time}).")
        return {"skipped": True, "reason": "duplicate"}

    description = (f"DirtyTasks: organization: {action} (scheduled {start_time})" if trigger == "schedule"
                   else f"DirtyTasks: organization: {action} (after {trigger.title()} #{job_id})")
    try:
        queued_id = client.call(
            "mutation DirtyTasksAutomation($pluginId:ID!,$description:String,$args:Map){"
            "runPluginTask(plugin_id:$pluginId,description:$description,args_map:$args)}",
            {"pluginId": PLUGIN_ID, "description": description, "args": {
                "task": "organization", "mode": mode, "automationTrigger": trigger,
                "sourceJobId": job_id, "sourceStartTime": start_time, **(extra or {}),
            }},
        ).get("runPluginTask")
        if not queued_id:
            raise PluginError("Stash did not return a DirtyTasks organization task ID")
    except Exception:
        # Only release our own claim; a failed queue remains retryable.
        shared_storage.delete_metadata(namespace, key, expected=json.dumps(claimed))
        raise
    reporter.info(f"DirtyTasks organization queued job {queued_id}: {description}; source started {start_time}.")
    return {"queuedJobId": str(queued_id)}


def queue_tag_update(client, args, reporter):
    settings = normalize_settings(get_section("organization"))
    trigger = str(args.get("automationTrigger") or "").strip().lower()
    if trigger not in TRIGGERS or trigger != get_section("execution")["tags"] or not settings["tagUpdateEnabled"] or not settings["taggerEndpoint"]:
        return {"skipped": True, "reason": "disabled"}
    job_id, start_time = str(args["sourceJobId"]).strip(), str(args["sourceStartTime"]).strip()
    if shared_storage.internal_scan_check(job_id, start_time):
        return {"skipped": True, "reason": "internal"}
    return claim_automation_job(client, reporter, trigger, job_id, start_time, TAG_AUTOMATION_NAMESPACE,
                                "updateTags", "update scene tags from the selected tagger")


def queue_performer_update(client, args, reporter):
    settings = normalize_settings(get_section("organization"))
    trigger = str(args.get("automationTrigger") or "").strip().lower()
    if (trigger not in TRIGGERS or trigger != get_section("execution")["performers"]
            or not settings["performerUpdateEnabled"] or not settings["performerEndpoint"]):
        return {"skipped": True, "reason": "disabled"}
    job_id, start_time = str(args["sourceJobId"]).strip(), str(args["sourceStartTime"]).strip()
    if shared_storage.internal_scan_check(job_id, start_time):
        return {"skipped": True, "reason": "internal"}
    return claim_automation_job(client, reporter, trigger, job_id, start_time, PERFORMER_AUTOMATION_NAMESPACE,
                                "updatePerformers", "update performer details from the selected source")


def run(payload: dict[str, Any], reporter: Reporter | None = None) -> dict[str, Any]:
    reporter = reporter or Reporter()
    server_connection = payload.get("server_connection") or {}
    if not isinstance(server_connection, dict):
        raise PluginError("Missing Stash server connection details")
    args = payload.get("args") or {}
    if not isinstance(args, dict):
        raise PluginError("Plugin arguments must be an object")

    client = StashClient(server_connection)
    mode = str(args.get("mode") or "execute")
    if mode == "queueAutomation":
        # Tag merging is separately enabled and needs no approval to move files.
        files = queue_automation(client, args, reporter)
        tags = queue_tag_update(client, args, reporter)
        performers = queue_performer_update(client, args, reporter)
        jobs = [result["queuedJobId"] for result in (files, tags, performers) if result.get("queuedJobId")]
        return {"queuedJobId": jobs[0], "queuedJobIds": jobs} if jobs else files
    if mode == "updateTags":
        settings = normalize_settings(get_section("organization"))
        if args.get("automationTrigger") and args["automationTrigger"] != get_section("execution")["tags"]:
            return {"skipped": True, "reason": "Running strategy changed before the task started."}
        if not settings["tagUpdateEnabled"] or not settings["taggerEndpoint"]:
            return {"skipped": True, "reason": "Tag updates are disabled or no source is selected."}
        return update_scene_tags(client, settings["taggerEndpoint"], reporter, force=as_bool(args.get("force"), False),
                                 mode=settings["tagUpdateMode"])
    if mode == "updatePerformers":
        from dirty_tasks_performers import update_performers

        settings = normalize_settings(get_section("organization"))
        if args.get("automationTrigger") and args["automationTrigger"] != get_section("execution")["performers"]:
            return {"skipped": True, "reason": "Running strategy changed before the task started."}
        if not settings["performerUpdateEnabled"] or not settings["performerEndpoint"]:
            return {"skipped": True, "reason": "Performer updates are disabled or no source is selected."}
        return update_performers(client, settings["performerEndpoint"], reporter, force=as_bool(args.get("force"), False),
                                 mode=settings["performerUpdateMode"])
    if mode == "ruleSummary":
        return rule_summary(client, args.get("settings"), args.get("action"), args.get("seed"))
    if mode == "preview":
        settings = args.get("settings")
        if not isinstance(settings, dict):
            settings = get_section("organization")
        return preview_plan(client, settings, record_review=True, overrides=args.get("overrides"))
    if mode == "execute":
        return execute_plan(
            client, get_section("organization"), str(args.get("expectedStrategyHash") or ""),
            reporter, str(args.get("expectedPlanDigest") or ""),
        )
    if mode == "automation":
        settings = normalize_settings(get_section("organization"))
        trigger = str(args.get("automationTrigger") or "").strip().lower()
        if trigger not in TRIGGERS:
            raise PluginError("DirtyTasks organization automation requires a Scan, Identify or schedule trigger")

        def skip(message: str) -> dict[str, Any]:
            reporter.info(message)
            return {"skipped": True, "reason": message}

        actions = organization_actions(settings, trigger, args.get("actions"))
        if not actions:
            return skip(f"DirtyTasks organization has no enabled actions for the {trigger} trigger.")
        approved_hash = settings["approvedStrategyHash"]
        if not approved_hash:
            return skip("DirtyTasks organization skipped automation because this strategy has not been approved.")
        roots, scenes = client.library_snapshot(dict(settings, moveEnabled=settings["moveEnabled"] and "move" in actions,
                                                     renameEnabled=settings["renameEnabled"] and "rename" in actions))
        plan = build_plan(roots, scenes, settings, actions=actions)
        if approved_hash != plan["strategy_hash"]:
            return skip("DirtyTasks organization skipped automation because the saved settings no longer match the approved strategy.")
        reporter.info(f"DirtyTasks organization is applying the strategy approved for completed {trigger} jobs.")
        return execute_plan(client, settings, approved_hash, reporter, plan=plan, apply_approved_strategy=True)
    raise PluginError(f"Unsupported DirtyTasks organization operation mode: {mode}")


def exit_code_for(output: Any) -> int:
    """Report an execute run that applied nothing but failed as an error.

    Stash treats a nonzero plugin exit as a failure, so an all-failed run must
    not look green in Tasks. Preview and skipped runs stay successful.
    """
    return 1 if isinstance(output, dict) and output.get("failed") and not output.get("completed") else 0


