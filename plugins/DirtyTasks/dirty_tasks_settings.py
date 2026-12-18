"""Section settings and the one-time Tidy/Compactor migration in shared storage."""
from __future__ import annotations

import json
from pathlib import Path

import dirty_plugins_storage as storage
from dirty_tasks_metadata import CONSTANTS

PLUGIN_ID = "dirtyTasks"
NAMESPACE = "dirtyTasks.settings"
SECTIONS = ("organization", "encoding", "execution", "backup")
ACTIONS = ("move", "rename", "tags", "performers", "backup")


def schedule_value(value):
    """A valid {time: "HH:MM", days: [0-6, Monday first]}, or None."""
    if not isinstance(value, dict) or not isinstance(value.get("time"), str) or not isinstance(value.get("days"), list):
        return None
    hours, _, minutes = value["time"].partition(":")
    if not (hours.isdigit() and minutes.isdigit() and len(hours) == 2 and len(minutes) == 2
            and int(hours) < 24 and int(minutes) < 60):
        return None
    days = sorted({day for day in value["days"] if isinstance(day, int) and not isinstance(day, bool) and 0 <= day <= 6})
    return {"time": value["time"], "days": days} if days else None


def execution_settings(value):
    value = value if isinstance(value, dict) else {}
    modes = {item["value"] for item in CONSTANTS["execution"]["modes"]}
    def mode(item):
        return item if item in modes else "manual"
    rules = value.get("encoding") if isinstance(value.get("encoding"), dict) else {}
    schedules = value.get("schedules") if isinstance(value.get("schedules"), dict) else {}
    # Keys are the actions and "encoding:<rule id>"; a schedule is kept while its action uses another trigger.
    return {**{key: mode(value.get(key)) for key in ACTIONS},
            **({"listener": "python"} if value.get("listener") == "python" else {}),
            "encoding": {str(key): mode(item) for key, item in rules.items()},
            "schedules": {str(key): schedule for key, schedule in
                          ((key, schedule_value(item)) for key, item in schedules.items()) if schedule}}


def backup_settings(value):
    value = value if isinstance(value, dict) else {}
    defaults = CONSTANTS["backup"]["defaultSettings"]
    folder = value.get("folder") if isinstance(value.get("folder"), str) else ""
    keep = value.get("keep")
    keep = keep if isinstance(keep, int) and not isinstance(keep, bool) else defaults["keep"]
    return {"folder": folder.strip(), "keep": max(0, min(CONSTANTS["backup"]["keepMax"], keep)),
            **{key: value[key] if isinstance(value.get(key), bool) else defaults[key]
               for key in ("blobs", "scrapers", "configuration", "dirtyPlugins")}}


def migrate_triggers():
    """Seed individual actions from the last shared choice without changing content."""
    if storage.get_metadata(NAMESPACE, "actionTriggers"):
        return
    with storage.transaction() as connection:
        if storage.get_metadata(NAMESPACE, "actionTriggers", connection=connection):
            return
        values = storage.get_plugin_settings(PLUGIN_ID, connection=connection)
        organization = dict(values.get("organization") or {})
        encoding = dict(values.get("encoding") or {})
        execution = values.get("execution") or {}
        shared = execution.get("automationMode")
        if shared in {item["value"] for item in CONSTANTS["execution"]["modes"]}:
            defaults = {"move": shared, "rename": shared, "tags": shared,
                        "encoding": {str(r["id"]): shared for r in encoding.get("rules", [])}}
        else:
            mode = organization.get("automationMode", "manual")
            defaults = {"move": mode, "rename": mode,
                        "tags": "scan" if organization.get("tagUpdateEnabled") and organization.get("taggerEndpoint") else "manual",
                        "encoding": {str(r["id"]): "scan" if not encoding.get("automationPaused", True) and r.get("mode") == "automatic" else "manual"
                                     for r in encoding.get("rules", [])}}
        values["execution"] = execution_settings({**defaults, **execution})
        organization.pop("automationMode", None)
        encoding.pop("automationPaused", None)
        encoding["rules"] = [{k: v for k, v in rule.items() if k not in ("mode", "trigger")} for rule in encoding.get("rules", [])]
        values.update(organization=organization, encoding=encoding)
        storage.set_plugin_settings_on_connection(PLUGIN_ID, values, connection)
        for section in SECTIONS:
            revision = int(storage.get_metadata(NAMESPACE, section, connection=connection) or 0)
            storage._put_metadata(connection, NAMESPACE, section, str(revision + 1))
        storage._put_metadata(connection, NAMESPACE, "actionTriggers", "1")


def project(section, values):
    execution = execution_settings(values.get("execution"))
    if section == "execution":
        return execution
    if section == "backup":
        return backup_settings(values.get("backup"))
    current = dict(values.get(section) or {})
    # Approval context for the organization editor; scheduling uses each action.
    if section == "organization":
        # Fresh installations have no strategy yet. Never narrow an existing strategy on upgrade.
        if not any(key not in ("approvedStrategyHash", "approvedPlanDigest", "automationMode") or value
                   for key, value in current.items()):
            defaults = CONSTANTS["organization"]
            for key in ("moveRules", "renameRules"):
                current[key] = [{**defaults["defaultSettings"][key][0], **defaults["defaultFilters"]}]
        current["automationMode"] = next((execution[key] for key in ("move", "rename")
                                          if current.get(key + "Enabled", True) and execution[key] != "manual"), "manual")
    elif section == "encoding":
        current["rules"] = [dict(rule, trigger=execution["encoding"].get(str(rule["id"]), "manual")) for rule in current.get("rules", [])]
        current["automationPaused"] = not any(r.get("enabled") and r["trigger"] != "manual" for r in current["rules"])
    return current


def _migrate_legacy(client=None):
    if storage.get_metadata(NAMESPACE, "migrated"):
        return
    if client is not None:
        state = client.call("{plugins{id enabled} jobQueue{id description status}}")
        if any(p.get("enabled") and p["id"] in ("dirtyTidy", "dirtyCompactor") for p in state.get("plugins") or []):
            raise RuntimeError("Disable DirtyTidy and DirtyCompactor before opening DirtyTasks, then hard-refresh Stash.")
        if any(j.get("status") in ("RUNNING", "READY") and any(name in str(j.get("description", ""))
               for name in ("DirtyTidy:", "DirtyCompactor:")) for j in state.get("jobQueue") or []):
            raise RuntimeError("Wait for the old Tidy and Compactor tasks to stop before migrating.")
    with storage.transaction() as connection:
        if storage.get_metadata(NAMESPACE, "migrated", connection=connection):
            return
        pending = []
        if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dirty_compactor_records'").fetchone():
            for row in connection.execute("SELECT id,value_json FROM dirty_compactor_records WHERE kind='run'"):
                run = json.loads(row["value_json"])
                if run["status"] not in ("completed", "cancelled", "failed", "awaitingReview"):
                    raise RuntimeError("Resolve the interrupted replacement with DirtyCompactor before migrating to DirtyTasks.")
                if run["status"] == "awaitingReview":
                    pending.append((row["id"], run))
        # Review files are disposable, unlike original backups. Never follow a
        # journal path outside the old plugin's private/review directories.
        for record_id, run in pending:
            for op in run.get("operations", []):
                for key in ("output", "published"):
                    if not op.get(key):
                        continue
                    file = Path(op[key])
                    allowed = [Path(__file__).resolve().parent.parent / folder / "runtime" / child
                               for folder in ("dirtyCompactor", "DirtyCompactor") for child in ("private", "previews")]
                    if not any(parent.resolve() in file.resolve().parents for parent in allowed) or op["id"] not in file.name:
                        raise RuntimeError("Discard the pending output in DirtyCompactor before migrating.")
                    file.unlink(missing_ok=True)
            run["status"] = "cancelled"
            run["migrationNote"] = "Pending review discarded when migrating to DirtyTasks."
            connection.execute("UPDATE dirty_compactor_records SET value_json=?,revision=revision+1 WHERE kind='run' AND id=?",
                               (json.dumps(run), record_id))
        organization = storage.get_plugin_settings("dirtyTidy", connection=connection)
        encoding = storage.get_plugin_settings("dirtyCompactor", connection=connection)
        imported = bool(organization or encoding)
        rules = encoding.get("rules", [])
        removed = sum(r.get("action") == "delete" for r in rules)
        encoding = dict(encoding, rules=[r for r in rules if r.get("action") != "delete"], automationPaused=True)
        organization = dict(organization, approvedPlanDigest="", approvedStrategyHash="")
        current = storage.get_plugin_settings(PLUGIN_ID, connection=connection)
        values = {"organization": organization, "encoding": encoding, **current}
        storage.set_plugin_settings_on_connection(PLUGIN_ID, values, connection)
        summary = {"removedDeleteRules": removed, "discardedReviews": len(pending),
                   "imported": imported, "encodingAutomationPaused": True}
        storage._put_metadata(connection, NAMESPACE, "migrated", json.dumps(summary))


def dismiss_migration_notice():
    """Hide the one-time import summary for good; the summary itself stays."""
    return storage.update_json_metadata(NAMESPACE, "migrated", lambda summary: dict(summary, dismissed=True))


def migrate(client=None):
    _migrate_legacy(client)
    migrate_triggers()


def get_section(section):
    if section not in SECTIONS:
        raise ValueError("Unknown task settings section")
    return project(section, storage.get_plugin_settings(PLUGIN_ID))


def snapshot(section):
    if section not in SECTIONS:
        raise ValueError("Unknown task settings section")
    with storage.transaction(immediate=False) as connection:
        values = storage.get_plugin_settings(PLUGIN_ID, connection=connection)
        revision = storage.get_metadata(NAMESPACE, section, connection=connection)
        return {"settings": project(section, values), "revision": int(revision or 0)}


def save_section(section, values, expected):
    if section not in SECTIONS or not isinstance(values, dict):
        raise ValueError("Invalid task settings")
    if section == "organization":
        from dirty_tidy import normalize_settings
        values = normalize_settings(values)
        values.pop("automationMode", None)
    elif section == "encoding":
        from dirty_compactor_rules import validate_settings
        values = validate_settings(values)
        values.pop("automationPaused", None)
        values["rules"] = [{k: v for k, v in rule.items() if k not in ("mode", "trigger")} for rule in values["rules"]]
    elif section == "backup":
        folder = values.get("folder")
        if not isinstance(folder, str) or (folder.strip() and not Path(folder.strip()).is_absolute()):
            raise ValueError("Enter a full backup folder path, or leave it empty for Stash's backup folder")
        keep = values.get("keep")
        if not isinstance(keep, int) or isinstance(keep, bool) or not 0 <= keep <= CONSTANTS["backup"]["keepMax"]:
            raise ValueError("Keep between 0 and " + str(CONSTANTS["backup"]["keepMax"]) + " backups")
        values = backup_settings(values)
    else:
        modes = {item["value"] for item in CONSTANTS["execution"]["modes"]}
        if values.get("listener", "browser") not in ("browser", "python"):
            raise ValueError("Choose Browser or Python for automatic tasks")
        # An action added later is Manual for a tab that does not know it yet.
        if (any(values.get(key, "manual") not in modes for key in ACTIONS)
                or not isinstance(values.get("encoding"), dict)
                or any(item not in modes for item in values["encoding"].values())):
            raise ValueError("Choose Manual, Scan, Generate, or a schedule")
        schedules = values.get("schedules")
        if not isinstance(schedules, dict) or any(schedule_value(item) is None for item in schedules.values()):
            raise ValueError("Choose a time and at least one day for each schedule")
        values = execution_settings(values)
        missing = [key for key in ACTIONS if values[key] == "schedule" and key not in values["schedules"]]
        missing += ["encoding:" + key for key, item in values["encoding"].items()
                    if item == "schedule" and "encoding:" + key not in values["schedules"]]
        if missing:
            raise ValueError("Choose a time and at least one day for each schedule")
    with storage.transaction() as connection:
        revision = int(storage.get_metadata(NAMESPACE, section, connection=connection) or 0)
        if expected is None or isinstance(expected, bool) or expected != revision:
            raise RuntimeError("These task settings changed in another session. Reload saved settings and retry.")
        settings = storage.get_plugin_settings(PLUGIN_ID, connection=connection)
        if section == "execution" and not values.get("listener"):
            # Revoke any in-flight worker before a later switch back to Python.
            storage._put_metadata(connection, NAMESPACE, "listener", "{}")
        settings[section] = values
        storage.set_plugin_settings_on_connection(PLUGIN_ID, settings, connection)
        storage._put_metadata(connection, NAMESPACE, section, str(revision + 1))
        return {"settings": project(section, settings), "revision": revision + 1}
