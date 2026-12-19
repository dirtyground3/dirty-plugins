"""Ordered destination and filename rules. Only configured Stash video sources can receive files."""
from __future__ import annotations

import os
import shutil
from collections import defaultdict
from copy import deepcopy
from functools import lru_cache
from pathlib import Path

from dirty_tasks_metadata import CONSTANTS
from dirty_tasks_templates import INVALID_PATH_CHARS, UNKNOWN_VALUE, TOKEN_PATTERN, find_source_root


def root_value(value):
    if not isinstance(value, str) or "\0" in value or (value and not os.path.isabs(value)):
        raise ValueError("Choose a configured Stash video source.")
    return value


STASH_ID_CONDITION = CONSTANTS["organization"]["stashIdCondition"]
NAME_LENGTH = CONSTANTS["organization"]["ruleNameLength"]


def has_filter(condition):
    return bool(condition.get("scene") or str(condition.get("find", {}).get("q", "")).strip())


def _rule_base(items, index, item, kind):
    """The name and scene filter every ordered rule has; only a lone rule may match every scene."""
    if not isinstance(item, dict):
        raise ValueError(f"Invalid {kind} rule {index}.")
    condition = item.get("condition", {})
    if condition is None:
        condition = {}
    if not isinstance(condition, dict):
        raise ValueError(f"Check the scene filter for {kind} rule {index}.")
    scene, find = condition.get("scene") or {}, condition.get("find") or {}
    if (not isinstance(scene, dict) or not isinstance(find, dict) or not isinstance(find.get("q", ""), str)
            or not isinstance(condition.get("query", ""), str)):
        raise ValueError(f"Check the scene filter for {kind} rule {index}.")
    condition = {"scene": scene, "find": find, "query": condition.get("query", "")}
    if len(items) > 1 and not has_filter(condition):
        raise ValueError(f"Choose a scene filter for {kind} rule {index}.")
    name = item.get("name", "")
    rule = {"name": name.strip()[:NAME_LENGTH] if isinstance(name, str) else "", "condition": condition}
    if not isinstance(item.get("requireVariables", False), bool):
        raise ValueError(f"Check the variable filter for {kind} rule {index}.")
    if item.get("requireVariables"):
        rule["requireVariables"] = True
    return rule


def normalize_rules(items):
    """Ordered move rules. Scenes that match no rule stay where they are."""
    if not isinstance(items, list):
        raise ValueError("Destination rules must be a list.")
    rules = []
    for index, item in enumerate(items, 1):
        rule = _rule_base(items, index, item, "destination")
        levels = item.get("hierarchyLevels")
        if not isinstance(levels, list) or not all(isinstance(level, str) for level in levels):
            raise ValueError(f"Check the folder levels for destination rule {index}.")
        if any(INVALID_PATH_CHARS.search(level) for level in levels):
            raise ValueError(f"Use one valid folder name per level in destination rule {index}.")
        rules.append({**rule, "destinationRoot": root_value(item.get("destinationRoot", "")),
                      "hierarchyLevels": [level.strip() for level in levels if level.strip()]})
    return rules


def normalize_rename_rules(items):
    """Ordered filename rules. Scenes that match no rule keep their filenames."""
    if not isinstance(items, list):
        raise ValueError("Filename rules must be a list.")
    rules = []
    for index, item in enumerate(items, 1):
        rule = _rule_base(items, index, item, "filename")
        pattern = item.get("pattern", "")
        if not isinstance(pattern, str):
            raise ValueError(f"Enter a filename pattern for filename rule {index}.")
        # An empty pattern saves, like the former single pattern, so it never blocks other settings.
        rules.append({**rule, "pattern": pattern.strip()})
    return rules


def legacy_rename_rules(source, default_pattern):
    """Settings saved before filename rules held one pattern and an optional Stash ID requirement."""
    pattern = source.get("renamePattern", default_pattern)
    stash_id = source.get("renameRequireStashId")
    if isinstance(stash_id, str):
        stash_id = stash_id.strip().lower() in {"true", "1", "yes", "on"}
    condition = deepcopy(STASH_ID_CONDITION) if stash_id else {"scene": {}, "find": {}, "query": ""}
    return [{"name": "", "condition": condition, "pattern": str(pattern or "").strip()}]


def legacy_rename_form(rules):
    """The pre-rule settings a lone unnamed filename rule equals, so earlier approvals stay valid; otherwise None."""
    if (len(rules) != 1 or rules[0]["name"] or rules[0].get("requireVariables")
            or str(rules[0]["condition"]["find"].get("q", "")).strip()):
        return None
    scene = rules[0]["condition"]["scene"]
    if scene not in ({}, STASH_ID_CONDITION["scene"]):
        return None
    return {"renameRequireStashId": bool(scene), "renamePattern": rules[0]["pattern"]}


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
    if (len(rules) != 1 or rules[0]["name"] or rules[0].get("requireVariables")
            or str(rules[0]["condition"]["find"].get("q", "")).strip()):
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


DESTINATION, RENAME = "_destination_rule", "_rename_rule"


def match_scenes(client, scenes, rules, key=DESTINATION):
    """Keep ordered candidates until a rule matches unconditionally for every file of a scene."""
    unmatched = {str(scene["id"]): scene for scene in scenes}
    for scene in scenes:
        scene[key] = []
    query = """query DirtyTasksRule($filter:FindFilterType, $scene:SceneFilterType) {
      findScenes(filter:$filter, scene_filter:$scene) { count scenes { id } }
    }"""
    for index, rule in enumerate(rules, 1):
        condition = rule["condition"]
        page = 1
        seen = set()
        while unmatched:
            if not has_filter(condition):
                ids = set(unmatched)
                total = len(ids)
            else:
                find = dict(condition.get("find", {}), page=page, per_page=500, sort="id", direction="ASC")
                result = client.call(query, {"filter": find, "scene": condition.get("scene", {})})["findScenes"]
                ids = {str(row["id"]) for row in result["scenes"]}
                total = result["count"]
            if seen & ids or (not ids and len(seen) < total):
                raise ValueError("Scene filter results changed while planning. Refresh the preview.")
            seen.update(ids)
            for scene_id in ids & unmatched.keys():
                unmatched[scene_id][key].append(index)
                if not rule.get("requireVariables"):
                    del unmatched[scene_id]
            if len(seen) >= total:
                break
            page += 1


@lru_cache(maxsize=512)
def required_names(templates):
    return {match.group(1).lower() for template in templates for match in TOKEN_PATTERN.finditer(template)}


def matched_rule(settings, scene, variables, key=DESTINATION):
    """File-specific variables can make two files in a scene match different rules."""
    rules = settings["moveRules" if key == DESTINATION else "renameRules"]
    candidates = scene.get(key)
    if candidates is None:
        candidates = [1] if len(rules) == 1 and not has_filter(rules[0]["condition"]) else []
    for index in candidates:
        rule = rules[index - 1]
        if not rule.get("requireVariables"):
            return index
        templates = tuple(rule["hierarchyLevels"]) if key == DESTINATION else (rule["pattern"],)
        if all(variables.get(name, UNKNOWN_VALUE) != UNKNOWN_VALUE for name in required_names(templates)):
            return index
    return 0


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
