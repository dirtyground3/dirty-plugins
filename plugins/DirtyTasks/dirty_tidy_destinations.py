"""Ordered file destinations. Only configured Stash video sources can receive files."""
from __future__ import annotations

import os
import shutil
from collections import defaultdict
from copy import deepcopy
from functools import lru_cache
from pathlib import Path

from dirty_tasks_metadata import CONSTANTS
from dirty_tidy_templates import INVALID_PATH_CHARS, find_source_root


def root_value(value):
    if not isinstance(value, str) or "\0" in value or (value and not os.path.isabs(value)):
        raise ValueError("Choose a configured Stash video source.")
    return value


STASH_ID_CONDITION = CONSTANTS["organization"]["stashIdCondition"]
NAME_LENGTH = CONSTANTS["organization"]["ruleNameLength"]


def has_filter(condition):
    return bool(condition.get("scene") or str(condition.get("find", {}).get("q", "")).strip())


def normalize_rules(items):
    """Ordered move rules. Scenes that match no rule stay where they are; only a lone rule may match every scene."""
    if not isinstance(items, list):
        raise ValueError("Destination rules must be a list.")
    rules = []
    for index, item in enumerate(items, 1):
        if not isinstance(item, dict):
            raise ValueError(f"Invalid destination rule {index}.")
        condition = item.get("condition", {})
        if condition is None:
            condition = {}
        if not isinstance(condition, dict):
            raise ValueError(f"Check the scene filter for destination rule {index}.")
        scene, find = condition.get("scene") or {}, condition.get("find") or {}
        if (not isinstance(scene, dict) or not isinstance(find, dict) or not isinstance(find.get("q", ""), str)
                or not isinstance(condition.get("query", ""), str)):
            raise ValueError(f"Check the scene filter for destination rule {index}.")
        condition = {"scene": scene, "find": find, "query": condition.get("query", "")}
        if len(items) > 1 and not has_filter(condition):
            raise ValueError(f"Choose a scene filter for destination rule {index}.")
        levels = item.get("hierarchyLevels")
        if not isinstance(levels, list) or not all(isinstance(level, str) for level in levels):
            raise ValueError(f"Check the folder levels for destination rule {index}.")
        if any(INVALID_PATH_CHARS.search(level) for level in levels):
            raise ValueError(f"Use one valid folder name per level in destination rule {index}.")
        name = item.get("name", "")
        rules.append({"name": name.strip()[:NAME_LENGTH] if isinstance(name, str) else "", "condition": condition,
                      "destinationRoot": root_value(item.get("destinationRoot", "")),
                      "hierarchyLevels": [level.strip() for level in levels if level.strip()]})
    return rules


def legacy_rules(source, default_levels):
    """Settings saved before move rules held one destination and an optional Stash ID requirement."""
    levels = source.get("hierarchyLevels", default_levels)
    levels = [item.strip() for item in levels if isinstance(item, str) and item.strip()] if isinstance(levels, list) \
        else list(default_levels)
    stash_id = source.get("moveRequireStashId")
    if isinstance(stash_id, str):
        stash_id = stash_id.strip().lower() in {"true", "1", "yes", "on"}
    condition = deepcopy(STASH_ID_CONDITION) if stash_id else {"scene": {}, "find": {}, "query": ""}
    return [{"name": "", "condition": condition, "destinationRoot": root_value(source.get("destinationRoot", "")),
             "hierarchyLevels": levels}]


def legacy_form(rules):
    """The pre-rule settings a lone unnamed rule equals, so earlier approvals stay valid; otherwise None."""
    if len(rules) != 1 or rules[0]["name"] or str(rules[0]["condition"]["find"].get("q", "")).strip():
        return None
    scene = rules[0]["condition"]["scene"]
    if scene not in ({}, STASH_ID_CONDITION["scene"]):
        return None
    return {"moveRequireStashId": bool(scene), "hierarchyLevels": rules[0]["hierarchyLevels"],
            "destinationRoot": rules[0]["destinationRoot"]}


def normalize_overrides(raw):
    if raw is None:
        return {}
    if not isinstance(raw, dict) or any(not isinstance(key, str) or not key or not root_value(root)
                                       for key, root in raw.items()):
        raise ValueError("Choose a Stash video source for each file override.")
    return raw.copy()


def match_scenes(client, scenes, rules):
    """Ask Stash to evaluate its native filters, fetching only IDs and keeping the first match."""
    unmatched = {str(scene["id"]): scene for scene in scenes}
    for scene in scenes:
        scene["_destination_rule"] = 1 if len(rules) == 1 and not has_filter(rules[0]["condition"]) else 0
    if any(scene["_destination_rule"] for scene in scenes):
        return
    query = """query DirtyTidyRule($filter:FindFilterType, $scene:SceneFilterType) {
      findScenes(filter:$filter, scene_filter:$scene) { count scenes { id } }
    }"""
    for index, rule in enumerate(rules, 1):
        condition = rule["condition"]
        page = 1
        seen = set()
        while unmatched:
            find = dict(condition.get("find", {}), page=page, per_page=500, sort="id", direction="ASC")
            result = client.call(query, {"filter": find, "scene": condition.get("scene", {})})["findScenes"]
            ids = {str(row["id"]) for row in result["scenes"]}
            if seen & ids or (not ids and len(seen) < result["count"]):
                raise ValueError("Scene filter results changed while planning. Refresh the preview.")
            seen.update(ids)
            for scene_id in ids:
                scene = unmatched.pop(scene_id, None)
                if scene is not None:
                    scene["_destination_rule"] = index
            if len(seen) >= result["count"]:
                break
            page += 1


def matched_rule(settings, scene):
    """The 1-based rule a scene matched; 0 leaves it in place. A lone rule without a filter takes every scene."""
    if "_destination_rule" in scene:
        return scene["_destination_rule"]
    rules = settings["moveRules"]
    return 1 if len(rules) == 1 and not has_filter(rules[0]["condition"]) else 0


def destination(settings, scene, source, override):
    index = matched_rule(settings, scene)
    rule = settings["moveRules"][index - 1]
    return override or rule["destinationRoot"] or source, rule["hierarchyLevels"], index


def check_capacity(operations):
    """Count all incoming bytes per destination volume. Never assume another move will free space."""
    @lru_cache(maxsize=None)
    def receiving_volume(folder):
        path = Path(folder)
        while not path.exists() and path.parent != path:
            path = path.parent
        if not path.is_dir() or not os.access(path, os.W_OK):
            raise OSError
        return path, path.stat().st_dev

    volumes = defaultdict(list)
    for operation in operations:
        if not operation.get("cross_source") or operation["status"] != "ready":
            continue
        try:
            path, volume = receiving_volume(operation["destination_folder"])
            if volume != operation["source_fingerprint"][0]:
                volumes[volume].append((path, operation))
        except OSError:
            operation["status"] = "blocked"
            operation["warnings"].append("The destination folder is unavailable or not writable.")
    for entries in volumes.values():
        required = sum(op["source_fingerprint"][2] for _, op in entries)
        try:
            if shutil.disk_usage(entries[0][0]).free >= required:
                continue
            reason = "Not enough free space for the incoming files on this volume."
        except OSError:
            reason = "Could not check free space on the destination volume."
        for _, op in entries:
            op["status"] = "blocked"
            op["warnings"].append(reason)


def target_error(root, folder, roots, normalize=None):
    if root not in roots or not os.path.isdir(root):
        return "The selected Stash video source is unavailable. Choose another destination."
    if find_source_root(folder, roots, normalize=normalize) != root:
        return "The folder would leave the selected Stash source or enter a nested source."
    return ""
