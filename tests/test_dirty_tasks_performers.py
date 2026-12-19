"""Performer details from a stash-box source; no real library or source is contacted."""
from plugin_paths import runtime_path
import copy
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

for plugin in ("DirtyPlugins", "DirtyTasks"):
    sys.path.insert(0, str(runtime_path(plugin)))
import dirty_tasks_performers as performers
from dirty_tasks_tag_source import TagSource, TaggerError

ENDPOINT = "https://stashdb.org/graphql"
FIELDS = [{"name": name} for name in ("id", "name", "career_start", "career_end", "alias_list", "urls")]


def remote(remote_id="r1", **values):
    value = {"id": remote_id, "name": "Jane Doe", "aliases": ["Jane D", "jane doe", "Jane D"], "gender": "FEMALE",
             "urls": [{"url": "https://example.com/jane"}], "birth_date": "1990-01-02", "death_date": None,
             "ethnicity": "MIDDLE_EASTERN", "country": "US", "eye_color": "BLUE", "hair_color": "AUBURN",
             "height": 170, "cup_size": "C", "band_size": 34, "waist_size": 24, "hip_size": 35, "breast_type": "NA",
             "career_start_year": 2010, "career_end_year": None,
             "tattoos": [{"location": "Arm", "description": "Rose"}, {"location": "Back", "description": None}],
             "piercings": [], "deleted": False, "merged_into_id": None}
    value.update(values)
    return value


def local(performer_id="1", links=("r1",), **values):
    value = {"id": performer_id, "name": "Jane", "disambiguation": "", "gender": None, "birthdate": None,
             "death_date": None, "ethnicity": None, "country": "", "eye_color": None, "hair_color": "Black",
             "height_cm": 0, "measurements": None, "fake_tits": None, "tattoos": None, "piercings": None,
             "career_start": None, "career_end": None, "alias_list": ["Janie"], "urls": [],
             "stash_ids": [{"endpoint": ENDPOINT, "stash_id": link} for link in links]}
    value.update(values)
    return value


class Client:
    def __init__(self, rows, fields=FIELDS):
        self.rows, self.fields, self.updates = rows, fields, []

    def call(self, query, variables=None):
        if "DirtyTasksTagSource" in query:
            return {"configuration": {"general": {"stashBoxes": [{"endpoint": ENDPOINT}]},
                                      "scraping": {"excludeTagPatterns": []}}}
        if "__type" in query:
            return {"__type": {"fields": self.fields}}
        if "DirtyTasksPerformers" in query:
            assert variables["performer"] == {"stash_id_endpoint": {"endpoint": ENDPOINT, "modifier": "NOT_NULL"}}
            page = variables["filter"]
            start = (page["page"] - 1) * page["per_page"]
            return {"findPerformers": {"count": len(self.rows),
                                       "performers": copy.deepcopy(self.rows[start:start + page["per_page"]])}}
        if "DirtyTasksPerformer(" in query:
            values = copy.deepcopy(variables["input"])
            self.updates.append(values)
            row = next(row for row in self.rows if row["id"] == values.pop("id"))
            row.update(values)
            return {"performerUpdate": {"id": row["id"]}}
        raise AssertionError(query)


class PerformerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        environment = mock.patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": str(Path(directory.name) / "shared.sqlite3")})
        environment.start()
        self.addCleanup(environment.stop)
        self.remote = {"r1": remote()}
        self.requests = []

        def call(source, query, variables):
            source.requests += 1
            self.requests.append(variables)
            return {"data": {"p" + name.removeprefix("id"): copy.deepcopy(self.remote.get(remote_id))
                             for name, remote_id in variables.items()}}
        boundary = mock.patch.object(TagSource, "call", autospec=True, side_effect=call)
        boundary.start()
        self.addCleanup(boundary.stop)

    def update(self, client, **kwargs):
        return performers.update_performers(client, ENDPOINT, mock.Mock(), **kwargs)

    def test_merge_fills_empty_details_like_stash_and_keeps_names_and_existing_values(self):
        client = Client([local()])
        result = self.update(client)
        self.assertEqual(result["completed"], 1)
        [update] = client.updates
        self.assertEqual(update, {
            "gender": "FEMALE", "birthdate": "1990-01-02", "ethnicity": "Middle Eastern", "country": "US",
            "eye_color": "Blue", "height_cm": 170, "measurements": "34C-24-35", "tattoos": "Arm, Rose; Back",
            "career_start": "2010", "alias_list": ["Janie", "Jane D", "jane doe"],
            "urls": ["https://example.com/jane"]})
        self.assertNotIn("hair_color", update, "Merge keeps existing details")
        self.assertNotIn("fake_tits", update, "NA is no value")
        self.assertNotIn("name", update)
        self.assertNotIn("disambiguation", update, "names and disambiguations must stay unique, so they stay local")
        self.assertEqual(self.update(client)["cached"], 1)
        self.assertEqual(self.update(client, force=True)["unchanged"], 1)

    def test_replace_lets_the_source_win_but_keeps_what_it_leaves_empty(self):
        client = Client([local(alias_list=["Jane D", "Old alias"], urls=["https://old.example"], piercings="Nose")])
        self.update(client, mode="replace")
        [update] = client.updates
        self.assertEqual(update["hair_color"], "Auburn")
        self.assertEqual(update["alias_list"], ["Jane D", "jane doe"], "aliases become the source's, without duplicates")
        self.assertEqual(update["urls"], ["https://example.com/jane"])
        self.assertNotIn("piercings", update, "the source has none, so the local value stays")
        self.assertNotIn("death_date", update)
        # URLs differing only in case are different pages; incomplete measurements are no value.
        self.remote["r1"] = remote(urls=[{"url": "https://example.com/A"}, {"url": "https://example.com/a"}], cup_size="")
        cased = Client([local("3")])
        self.update(cased, mode="replace")
        self.assertEqual(cased.updates[0]["urls"], ["https://example.com/A", "https://example.com/a"])
        self.assertNotIn("measurements", cased.updates[0])
        self.remote["r1"] = remote()
        # Aliases never repeat the performer's own name.
        renamed = Client([local("2", name="jane doe")])
        self.update(renamed, mode="replace")
        self.assertEqual(renamed.updates[0]["alias_list"], ["Jane D"])

    def test_unlinked_ambiguous_missing_deleted_and_merged_performers_are_skipped(self):
        self.remote.update(r2=None, r3=remote("r3", deleted=True), r4=remote("r4", merged_into_id="r1"))
        client = Client([local("1", ()), local("2", ("r1", "r9")), local("3", ("r2",)), local("4", ("r3",)),
                         local("5", ("r4",))])
        result = self.update(client)
        self.assertEqual((result["skipped"], result["completed"]), (5, 0))
        self.assertEqual(client.updates, [])
        self.assertNotIn("r9", str(self.requests), "an ambiguous performer is never fetched")

    def test_older_stash_uses_career_length_and_failures_are_retried(self):
        self.remote["r1"] = remote(career_start_year=None, career_end_year=2015)
        client = Client([local()], fields=[{"name": "career_length"}])
        self.update(client)
        self.assertEqual(client.updates[0]["career_length"], "- 2015")
        self.assertNotIn("career_start", client.updates[0])
        failing = Client([local("2")])
        with mock.patch.object(performers, "fetch", return_value={"r1": TaggerError("offline")}):
            self.assertEqual(self.update(failing)["failed"], 1)
        self.assertEqual(self.update(failing)["completed"], 1, "a failed check is not cached")

    def test_mode_changes_check_performers_again(self):
        client = Client([local()])
        self.update(client)
        self.assertEqual(self.update(client, mode="replace")["cached"], 0)


if __name__ == "__main__":
    unittest.main()
