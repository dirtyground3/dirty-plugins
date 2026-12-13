import { constants } from "@generated/dirtyRank.settings";
import { COHORTS } from "../constants";
import type { PerformerFilter, RankBox, RankBoxFilter, RankPerformer } from "../types";
import { asObject } from "../../../DirtyPlugins/src/shared/values";
import { cohortLabel } from "./navigation";

/** The values Stash's gender criterion uses in its URL query. */
const STASH_GENDER_VALUES: Record<string, string> = {
  FEMALE: "Female",
  MALE: "Male",
  TRANSGENDER_FEMALE: "Transgender Female",
  TRANSGENDER_MALE: "Transgender Male",
  INTERSEX: "Intersex",
  NON_BINARY: "Non-Binary",
};

/** Stash's gender enum values, in DirtyRank's order and without duplicates. */
export function genderList(value: unknown) {
  const requested = new Set(
    Array.isArray(value)
      ? value.map(item =>
          String(item || "")
            .trim()
            .toUpperCase(),
        )
      : [],
  );
  return COHORTS.filter(item => requested.has(item[0])).map(item => item[0]);
}

/** Performers whose gender is one of these, written as Stash's native gender criterion. */
export function genderFilter(genders: string[]): RankBoxFilter {
  const list = genderList(genders);
  // Stash writes a criterion as JSON with parentheses for braces outside strings.
  const criterion =
    '("type":"gender","modifier":"INCLUDES","value":' +
    JSON.stringify(list.map(gender => STASH_GENDER_VALUES[gender])) +
    ")";
  return {
    find: {},
    object: { gender: { value_list: list, modifier: "INCLUDES" } },
    query: boxFilterQuery("c=" + encodeURIComponent(criterion)),
  };
}

/** Ready-made gender filters: the default boxes, and starting points in the filter dialog. */
export const BOX_PRESETS = constants.boxPresets.map(preset => ({
  id: preset.id,
  name: preset.name,
  filter: genderFilter(preset.genders),
}));

/** Only the search term and criteria of a native list query; page, sort and view do not choose performers. */
export function boxFilterQuery(query: unknown) {
  const source = new URLSearchParams(typeof query === "string" ? query.replace(/^\?/, "") : "");
  const kept = new URLSearchParams();
  source.forEach((value, key) => {
    if ((key === "q" && value.trim()) || key === "c") kept.append(key, value);
  });
  return kept.toString();
}

function plainObject(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(asObject(value)));
}

/** A stored filter, or null when the value is not one. */
export function parseBoxFilter(value: unknown): RankBoxFilter | null {
  const raw = asObject(value);
  if (!Object.keys(raw).length) return null;
  const q = String(asObject(raw.find).q || "").trim();
  return { find: q ? { q } : {}, object: plainObject(raw.object), query: boxFilterQuery(raw.query) };
}

/** The filter of Stash's native performer list. */
export function serializeBoxFilter(filter: PerformerFilter): RankBoxFilter {
  return parseBoxFilter({
    find: filter.makeFindFilter(),
    object: filter.makeFilter(),
    query: filter.makeQueryParameters ? filter.makeQueryParameters() : "",
  })!;
}

/**
 * The genders of a filter made only of an "includes" gender criterion, which is checked
 * without asking Stash, as Stash does: the performer's gender is one of them.
 */
function filterGenders(filter: RankBoxFilter): string[] | null {
  if (filter.find.q) return null;
  const keys = Object.keys(filter.object);
  if (keys.length !== 1 || keys[0] !== "gender") return null;
  const criterion = asObject(filter.object.gender);
  if (criterion.modifier !== "INCLUDES" || !Array.isArray(criterion.value_list)) return null;
  const genders = genderList(criterion.value_list);
  return genders.length && genders.length === criterion.value_list.length ? genders : null;
}

// Filters are replaced, never changed, so what they imply is worked out once.
const filterFacts = new WeakMap<RankBoxFilter, { key: string; genders: string[] | null; empty: boolean }>();
function facts(filter: RankBoxFilter) {
  let known = filterFacts.get(filter);
  if (!known) {
    known = {
      key: JSON.stringify([filter.find.q || "", filter.object]),
      genders: filterGenders(filter),
      empty: !filter.find.q && !Object.keys(filter.object).length,
    };
    filterFacts.set(filter, known);
  }
  return known;
}

export function boxFilterEmpty(filter: RankBoxFilter) {
  return facts(filter).empty;
}

/** Identifies the performers a filter chooses; equal filters share their members. */
export function boxFilterKey(filter: RankBoxFilter) {
  return facts(filter).key;
}

export function boxFilterGenders(filter: RankBoxFilter) {
  return facts(filter).genders;
}

/** "Female + Non-binary", "All performers" or "2 filters". */
export function boxFilterLabel(filter: RankBoxFilter) {
  const genders = boxFilterGenders(filter);
  if (genders) return genders.map(cohortLabel).join(" + ");
  if (boxFilterEmpty(filter)) return "All performers";
  const query = new URLSearchParams(filter.query);
  const count = query.getAll("c").length + (filter.find.q ? 1 : 0) || Object.keys(filter.object).length || 1;
  return count === 1 ? "1 filter" : count + " filters";
}

// Performer IDs matching each filter that needs Stash, by filter key. A library reload
// marks them stale; they keep answering until the next resolution replaces them.
const members = new Map<string, { ids: Set<string>; stale: boolean }>();

function needsStash(filter: RankBoxFilter) {
  const known = facts(filter);
  return !known.genders && !known.empty;
}

export function boxIncludesPerformer(box: RankBox | undefined, performer: Pick<RankPerformer, "id" | "gender">) {
  if (!box) return false;
  const known = facts(box.filter);
  if (known.genders) return known.genders.indexOf(String(performer.gender || "").toUpperCase()) !== -1;
  if (known.empty) return true;
  const entry = members.get(known.key);
  return Boolean(entry && entry.ids.has(String(performer.id)));
}

/** Whether every performer of these boxes is known. */
export function boxMembersKnown(boxes: RankBox[]) {
  return boxes.every(box => !needsStash(box.filter) || members.has(boxFilterKey(box.filter)));
}

/** One filter per key among these boxes whose members are missing or stale. */
export function unresolvedBoxFilters(boxes: RankBox[]) {
  const filters = new Map<string, RankBoxFilter>();
  boxes.forEach(box => {
    const key = boxFilterKey(box.filter);
    const entry = members.get(key);
    if (needsStash(box.filter) && (!entry || entry.stale)) filters.set(key, box.filter);
  });
  return filters;
}

/** Store a filter's members; reports whether they changed. */
export function storeBoxMembers(key: string, ids: Set<string>) {
  const previous = members.get(key);
  members.set(key, { ids, stale: false });
  return !previous || previous.ids.size !== ids.size || Array.from(ids).some(id => !previous.ids.has(id));
}

export function markBoxMembersStale() {
  members.forEach(entry => {
    entry.stale = true;
  });
}
