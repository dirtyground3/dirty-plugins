"""Update performer details from a stash-box source, for performers linked to it by a stash ID.

Values are converted the way Stash converts stash-box performers when scraping. Merge only fills
empty details and adds missing aliases and URLs; Replace lets the source's values win but keeps
details the source leaves empty. Names and images never change.
"""
from __future__ import annotations

import hashlib
import json
import time

from dirty_tasks_tag_source import BATCH_SIZE, TaggerError, load_source
from dirty_tasks_tag_store import TagCheckCache

PAGE_SIZE = 100
REMOTE_FIELDS = ("id name aliases gender urls { url } birth_date death_date ethnicity country "
                 "eye_color hair_color height cup_size band_size waist_size hip_size breast_type career_start_year "
                 "career_end_year tattoos { location description } piercings { location description } deleted "
                 "merged_into_id")
# Names and disambiguations stay local: together they must be unique in Stash.
TEXT_FIELDS = ("gender", "birthdate", "death_date", "ethnicity", "country", "eye_color",
               "hair_color", "height_cm", "measurements", "fake_tits", "tattoos", "piercings")
LIST_FIELDS = ("alias_list", "urls")


def _title(value):
    """Stash's enumToStringPtr(value, true): underscores become spaces, then title case. NA is no value."""
    if not value or value == "NA":
        return None
    return " ".join(word.capitalize() for word in str(value).replace("_", " ").lower().split())


def _modifications(items):
    parts = [item["location"] + (", " + item["description"] if item.get("description") else "")
             for item in items or [] if item.get("location")]
    return "; ".join(parts) or None


def _unique_fold(values, name="", fold=True):
    """Values without repeats or the name; aliases compare without case, URLs exactly."""
    key_of = (lambda value: value.strip().casefold()) if fold else (lambda value: value.strip())
    seen, result = {key_of(name)} if name else set(), []
    for value in values:
        key = key_of(value)
        if value.strip() and key not in seen:
            seen.add(key)
            result.append(value.strip())
    return result


def convert(remote, careers):
    """Stash performer fields from a stash-box performer; None means the source has no value."""
    measurements = None
    if all(remote.get(key) not in (None, "", 0) for key in ("band_size", "cup_size", "waist_size", "hip_size")):
        measurements = f'{remote["band_size"]}{remote["cup_size"]}-{remote["waist_size"]}-{remote["hip_size"]}'
    start, end = remote.get("career_start_year"), remote.get("career_end_year")
    values = {
        "gender": remote.get("gender") or None,
        "birthdate": remote.get("birth_date") or None,
        "death_date": remote.get("death_date") or None,
        "ethnicity": _title(remote.get("ethnicity")),
        "country": remote.get("country") or None,
        "eye_color": _title(remote.get("eye_color")),
        "hair_color": _title(remote.get("hair_color")),
        "height_cm": remote["height"] if isinstance(remote.get("height"), int) and remote["height"] > 0 else None,
        "measurements": measurements,
        "fake_tits": _title(remote.get("breast_type")),
        "tattoos": _modifications(remote.get("tattoos")),
        "piercings": _modifications(remote.get("piercings")),
        "alias_list": remote.get("aliases") or [],
        "urls": [item["url"] for item in remote.get("urls") or [] if item.get("url")],
    }
    if careers:
        values["career_start"] = str(start) if start is not None else None
        values["career_end"] = str(end) if end is not None else None
    elif start is not None or end is not None:
        values["career_length"] = f"{start} -" if end is None else f"- {end}" if start is None else f"{start} - {end}"
    else:
        values["career_length"] = None
    return values


def changes(local, remote, mode):
    """The PerformerUpdateInput fields that differ; empty when nothing changes. Lists are never sent empty."""
    update = {}
    for key, value in remote.items():
        current = local.get(key)
        if key in LIST_FIELDS:
            current = list(current or [])
            if not value:
                continue
            # Aliases never repeat the local name, which this update keeps.
            name = local.get("name") or "" if key == "alias_list" else ""
            wanted = _unique_fold(value if mode == "replace" else [*current, *value], name, fold=key == "alias_list")
            if not wanted:
                continue
            if wanted != current:
                update[key] = wanted
        elif value is not None and current != value and (mode == "replace" or current in (None, "", 0)):
            update[key] = value
    return update


def check_identity(link, mode):
    return hashlib.sha256(json.dumps([link, mode], separators=(",", ":")).encode()).hexdigest()


def performer_pages(client, endpoint, fields):
    page, seen = 1, 0
    while True:
        data = client.call(
            "query DirtyTasksPerformers($filter:FindFilterType!,$performer:PerformerFilterType) { "
            "findPerformers(filter:$filter, performer_filter:$performer) { count performers { id name "
            + " ".join(fields) + " stash_ids { endpoint stash_id } } } }",
            {"filter": {"page": page, "per_page": PAGE_SIZE, "sort": "id", "direction": "ASC"},
             "performer": {"stash_id_endpoint": {"endpoint": endpoint, "modifier": "NOT_NULL"}}},
        ).get("findPerformers") or {}
        performers = data.get("performers") or []
        if not performers:
            return
        yield performers, int(data.get("count") or 0)
        seen += len(performers)
        if seen >= int(data.get("count") or 0):
            return
        page += 1


def fetch(source, ids):
    """{stash-box ID: performer, None when missing, or an error}, in bounded aliased batches."""
    results = {}
    for start in range(0, len(ids), BATCH_SIZE):
        batch = ids[start:start + BATCH_SIZE]
        definitions = ",".join(f"$id{i}:ID!" for i in range(len(batch)))
        fields = " ".join(f"p{i}:findPerformer(id:$id{i}) {{ {REMOTE_FIELDS} }}" for i in range(len(batch)))
        try:
            result = source.call(f"query DirtyTasksRemotePerformers({definitions}) {{ {fields} }}",
                                 {f"id{i}": remote_id for i, remote_id in enumerate(batch)})
            errors = result.get("errors") or []
            global_error = any(not error.get("path") for error in errors)
            failed = {error["path"][0] for error in errors if error.get("path")}
            for index, remote_id in enumerate(batch):
                key = f"p{index}"
                value = result["data"].get(key)
                if global_error or key in failed or key not in result["data"]:
                    results[remote_id] = TaggerError("The source could not fetch this performer.")
                elif value is not None and (not isinstance(value, dict) or str(value.get("id")) != remote_id):
                    results[remote_id] = TaggerError("The source returned an unexpected performer identity.")
                else:
                    results[remote_id] = value
        except TaggerError as exc:
            results.update((remote_id, exc) for remote_id in batch)
    return results


def update_performers(client, endpoint, reporter, *, force=False, mode="merge"):
    source, _patterns = load_source(client, endpoint)
    available = {field["name"] for field in
                 (client.call('{ __type(name:"Performer") { fields { name } } }').get("__type") or {}).get("fields") or []}
    careers = {"career_start", "career_end"} <= available
    fields = [*TEXT_FIELDS, *LIST_FIELDS, *(("career_start", "career_end") if careers else ("career_length",))]
    checks = TagCheckCache(endpoint, kind="performer")
    result = {"completed": 0, "failed": 0, "skipped": 0, "unchanged": 0, "cached": 0, "fields_changed": 0}
    processed = 0
    for performers, total in performer_pages(client, endpoint, fields):
        links = {str(p["id"]): sorted({str(link["stash_id"]) for link in p.get("stash_ids") or []
                                       if link.get("endpoint") == endpoint and link.get("stash_id")})
                 for p in performers}
        identities = {performer_id: check_identity(link, mode) for performer_id, link in links.items()}
        fresh = set() if force else checks.fresh(identities)
        wanted = sorted({link[0] for performer_id, link in links.items() if len(link) == 1 and performer_id not in fresh})
        remote = fetch(source, wanted)
        successful = []
        for performer in performers:
            performer_id = str(performer["id"])
            processed += 1
            reporter.progress(processed / max(total, processed))
            if performer_id in fresh:
                result["cached"] += 1
                continue
            try:
                if len(links[performer_id]) != 1:
                    result["skipped"] += 1  # Several links to one source are ambiguous.
                    continue
                value = remote[links[performer_id][0]]
                if isinstance(value, Exception):
                    raise value
                if value is None or value.get("deleted") or value.get("merged_into_id"):
                    result["skipped"] += 1  # Missing, deleted or merged on the source: relink in Stash first.
                else:
                    update = changes(performer, convert(value, careers), mode)
                    if update:
                        updated = client.call(
                            "mutation DirtyTasksPerformer($input:PerformerUpdateInput!) { performerUpdate(input:$input) { id } }",
                            {"input": {"id": performer_id, **update}},
                        ).get("performerUpdate") or {}
                        if str(updated.get("id")) != performer_id:
                            raise TaggerError("Stash did not confirm the performer update.")
                        result["completed"] += 1
                        result["fields_changed"] += len(update)
                    else:
                        result["unchanged"] += 1
                successful.append((performer_id, identities[performer_id], time.time()))
            except Exception as exc:
                result["failed"] += 1
                reporter.error(f"DirtyTasks could not update performer {performer_id}: {exc}")
        checks.save(successful)
    result["requests"] = source.requests
    reporter.progress(1)
    reporter.info(f"DirtyTasks performer {mode} finished: " + ", ".join(f"{key}={value}" for key, value in result.items()))
    return result
