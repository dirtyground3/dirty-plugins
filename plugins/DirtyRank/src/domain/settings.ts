import { constants, defaults, limits } from "@generated/dirtyRank.settings";
import { COHORTS } from "../constants";
import type { RankBox, RankCategory, RankPerformer, RankSettings, RankSettingsDraft } from "../types";
import { asObject, coerceBoolean, parseMaybeJson } from "../../../DirtyPlugins/src/shared/values";
import { BOX_PRESETS, boxFilterLabel, boxIncludesPerformer, genderFilter, genderList, parseBoxFilter } from "./boxes";
import {
  cohortLabel,
  leaderboardPerformerCount,
  leaderboardPerformerCountError,
  leaderboardTopCount,
} from "./navigation";
import { integer, number } from "./numbers";
type FlagKey =
  | "showBattlesInMenu"
  | "showLeaderboardsInMenu"
  | "showRatingsBeforeVote"
  | "hidePerformerImages"
  | "hideBattleStandings"
  | "autoPlayTopScenes"
  | "includePerformersWithoutImages";
type BoundedKey = Exclude<keyof typeof limits, "leaderboardPerformerCount">;
export const CATEGORY_PREFERENCE_STORAGE_KEY = "dirtyRank:selectedCategoryByCohort";
export const CONFIGURATION_CHANGED_EVENT = "dirty-plugins:configuration-changed";
// Defaults, bounds and presets are generated from schemas/dirtyRank.settings.json.
export const DEFAULT_CATEGORY_DEFINITIONS = constants.defaultCategories.map(category => Object.assign({}, category));
function defaultCategoriesByCohort() {
  const result: Record<string, RankCategory[]> = {};
  COHORTS.forEach(cohort => {
    result[cohort[0]] = DEFAULT_CATEGORY_DEFINITIONS.map(category => Object.assign({}, category));
  });
  return result;
}
// Rating strategies subtract `uncertainty` category RDs before comparing with the category average.
export const OVERALL_SCORE_STRATEGIES = [
  {
    id: "weighted",
    name: "Simple weighted",
    uncertainty: null,
    description:
      "80% category position + 20% matchup strength, averaged using category weights. Scores stay between 0 and 100.",
  },
  {
    id: "power",
    name: "Power mean",
    uncertainty: null,
    description:
      "Combine the current category scores with a weighted power mean. Strong categories compensate more for weaker ones, while every category still contributes. Scores stay between 0 and 100.",
  },
  {
    id: "rating",
    name: "Rating strength",
    uncertainty: 0,
    description:
      "How far each category rating is above that category's average, in standard deviations, averaged using category weights. Large rating gaps at the top count fully. 0 is average; most scores fall between -2 and 3.",
  },
  {
    id: "proven",
    name: "Proven rating strength",
    uncertainty: 1,
    description:
      "Rating strength after subtracting each category's rating deviation (RD), so performers with few battles must earn their place. Unrated categories count as a new rating. 0 is average.",
  },
];
export function ratingStrengthStrategy(value: unknown) {
  return overallScoreStrategy(value).uncertainty !== null;
}
export const OVERALL_SCORE_PARAMETERS = [
  {
    key: "overallPower" as const,
    label: "Power",
    strategy: "power",
    min: limits.overallPower.min,
    max: limits.overallPower.max,
    step: limits.overallPower.step,
    help: "1 matches Simple weighted. 2 mildly emphasizes strengths, 3 is the recommended starting point, and 4 emphasizes them more. Decimals are supported.",
  },
];
export function overallScoreStrategy(value: unknown) {
  return OVERALL_SCORE_STRATEGIES.find(strategy => strategy.id === value) || OVERALL_SCORE_STRATEGIES[0];
}
export function overallScoreParameterError(
  value: unknown,
  definition: {
    min: number;
    max: number;
  },
) {
  return !String(value == null ? "" : value).trim() ||
    !Number.isFinite(Number(value)) ||
    Number(value) < definition.min ||
    Number(value) > definition.max
    ? "Enter a number from " + definition.min + " to " + definition.max + "."
    : "";
}
export const DEFAULT_SETTINGS = Object.assign(
  { categoriesByCohort: defaultCategoriesByCohort() },
  JSON.parse(JSON.stringify(defaults)) as typeof defaults,
);
/** The advanced rating values that "Undo changes" restores. */
export const RATING_PARAMETER_KEYS = [
  "initialRating",
  "initialDeviation",
  "deviationFloor",
  "provisionalDeviation",
  "evidenceWeight",
] as const;
export function ratingParameters(settings: RankSettingsDraft) {
  const parameters: Partial<RankSettingsDraft> = {};
  RATING_PARAMETER_KEYS.forEach(key => {
    Object.assign(parameters, { [key]: settings[key as keyof RankSettingsDraft] });
  });
  return parameters;
}
export function slug(value: unknown) {
  let normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (normalized.normalize) normalized = normalized.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return (
    normalized
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "category"
  );
}
export function uniqueCategoryId(name: string, used: Set<string>) {
  const base = slug(name);
  let id = base;
  let suffix = 1;
  while (used.has(id)) {
    const ending = "-" + suffix;
    id = base.slice(0, 64 - ending.length).replace(/-+$/g, "") + ending;
    suffix += 1;
  }
  used.add(id);
  return id;
}
/**
 * A box saved before filters listed its genders. It becomes the filter for the same performers,
 * read as before: without valid genders, a gender box holds its own gender and others Female.
 * The box keeps its ID, so its ratings stay with it.
 */
function savedGenderFilter(value: unknown, id: string) {
  const genders = genderList(parseMaybeJson(value));
  return genderFilter(genders.length ? genders : COHORTS.some(item => item[0] === id) ? [id] : ["FEMALE"]);
}
function parseBoxes(value: unknown, enabledCohorts: string[]) {
  value = parseMaybeJson(value);
  const used = new Set();
  let boxes: RankBox[] = [];
  if (Array.isArray(value))
    value.slice(0, 24).forEach(input => {
      const raw = asObject(input);
      if (!raw || typeof raw !== "object") return;
      const id = String(raw.id || "")
        .trim()
        .toUpperCase();
      if (
        !/^(FEMALE|MALE|TRANSGENDER_FEMALE|TRANSGENDER_MALE|INTERSEX|NON_BINARY|BOX-[A-Z0-9-]{1,60})$/.test(id) ||
        used.has(id)
      )
        return;
      used.add(id);
      boxes.push({
        id,
        name: String(raw.name || cohortLabel(id))
          .trim()
          .slice(0, 80),
        filter: parseBoxFilter(raw.filter) || savedGenderFilter(raw.genders, id),
        enabled: coerceBoolean(raw.enabled, true),
      });
    });
  if (!boxes.length)
    boxes = BOX_PRESETS.map(preset => ({
      id: preset.id,
      name: preset.name,
      filter: preset.filter,
      enabled: enabledCohorts.indexOf(preset.id) !== -1,
    }));
  if (!boxes.some(box => box.enabled)) boxes[0].enabled = true;
  return boxes;
}
// A box ID missing from the settings keeps its own gender, as cohorts did before boxes.
const missingBoxes = new Map<string, RankBox>();
export function boxFor(settings: RankSettingsDraft, cohort: string): RankBox {
  const box = (settings.genderBoxes || []).find(item => item.id === cohort);
  if (box) return box;
  if (!missingBoxes.has(cohort))
    missingBoxes.set(cohort, { id: cohort, name: cohortLabel(cohort), filter: genderFilter([cohort]) });
  return missingBoxes.get(cohort)!;
}
export function boxOptions(settings: RankSettingsDraft, enabledOnly?: boolean) {
  return settings.genderBoxes.filter(box => !enabledOnly || box.enabled).map(box => [box.id, box.name]);
}
/** What chooses a box's performers: "Female + Non-binary", "All performers" or "2 filters". */
export function boxLabel(settings: RankSettingsDraft, cohort: string) {
  return boxFilterLabel(boxFor(settings, cohort).filter);
}
export function categoryIncludes(
  performer: RankPerformer,
  _category: Partial<RankCategory>,
  cohort: string,
  settings: RankSettingsDraft,
) {
  return boxIncludesPerformer(boxFor(settings, cohort), performer);
}
export function categoryById(settings: RankSettingsDraft, categoryId: string, cohort: string) {
  return categoriesFor(settings, cohort).find(category => category.id === categoryId);
}
export function categoriesForPerformer(settings: RankSettingsDraft, cohort: string, performer?: RankPerformer | null) {
  return categoriesFor(settings, cohort).filter(
    category => category.enabled && (!performer || categoryIncludes(performer, category, cohort, settings)),
  );
}
export function battleCohortFor(
  settings: RankSettingsDraft,
  performer: RankPerformer | null | undefined,
  requestedCohort: string,
) {
  const available = settings.enabledCohorts.filter(
    cohort => categoriesForPerformer(settings, cohort, performer).length > 0,
  );
  if (available.indexOf(requestedCohort) !== -1) return requestedCohort;
  return available.indexOf(settings.defaultCohort) !== -1 ? settings.defaultCohort : available[0] || "";
}
function parseCategoryList(value: unknown) {
  const inputs = Array.isArray(value) ? value : DEFAULT_CATEGORY_DEFINITIONS;
  const used = new Set(["overall"]);
  const categories: RankCategory[] = [];
  inputs.slice(0, 24).forEach(input => {
    const raw = asObject(input);
    if (!raw || typeof raw !== "object") return;
    const name = String(raw.name || "")
      .trim()
      .slice(0, 80);
    if (!name) return;
    const id = uniqueCategoryId(name, used);
    categories.push({
      id,
      name,
      description: String(raw.description || "")
        .trim()
        .slice(0, 500),
      enabled: coerceBoolean(raw.enabled, true),
      weight: number(raw.weight, 1, 0.01, 1000),
    });
  });
  return categories.length ? categories : DEFAULT_CATEGORY_DEFINITIONS.map(item => Object.assign({}, item));
}
function parseCategoriesByCohort(value: unknown, boxes?: RankBox[]) {
  value = parseMaybeJson(value);
  const result: Record<string, RankCategory[]> = {};
  const source = asObject(value);
  COHORTS.forEach(cohort => {
    result[cohort[0]] = parseCategoryList(source[cohort[0]]);
  });
  Object.keys(source)
    .concat((boxes || []).map(box => box.id))
    .forEach(id => {
      if (!result[id]) result[id] = parseCategoryList(source[id]);
    });
  return result;
}
export function categoriesFor(settings: RankSettingsDraft, cohort: string) {
  return (settings.categoriesByCohort && settings.categoriesByCohort[cohort]) || [];
}
function categoryPreferences(): Record<string, string> {
  try {
    const stored = JSON.parse(window.localStorage.getItem(CATEGORY_PREFERENCE_STORAGE_KEY) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch (_error) {
    return {};
  }
}
export function rememberCategory(cohort: string, categoryId: string) {
  if (!cohort || !categoryId) return;
  try {
    const stored = categoryPreferences();
    stored[String(cohort).toUpperCase()] = String(categoryId);
    window.localStorage.setItem(CATEGORY_PREFERENCE_STORAGE_KEY, JSON.stringify(stored));
  } catch (_error) {
    // The in-memory selection still remains stable if browser storage is unavailable.
  }
}
export function preferredCategoryId(settings: RankSettingsDraft, cohort: string, fallback?: string) {
  const enabled = categoriesFor(settings, cohort).filter(category => category.enabled);
  const remembered = categoryPreferences()[String(cohort).toUpperCase()];
  if (enabled.some(category => category.id === remembered)) return remembered;
  if (enabled.some(category => category.id === fallback)) return fallback!;
  return enabled[0] ? enabled[0].id : "";
}
export const CONFIDENCE_GROUP_KEYS = [
  "groupTopCount",
  "groupTopDeviation",
  "groupNextCount",
  "groupNextDeviation",
  "groupRestDeviation",
] as const;
export type ConfidenceGroupKey = (typeof CONFIDENCE_GROUP_KEYS)[number];
/** Ready-made group sizes and deviations; choosing one fills all five group values. */
export const CONFIDENCE_PRESETS = constants.confidencePresets.map(preset => Object.assign({}, preset));
/** The preset whose five values the settings hold exactly, if any. */
export function confidencePresetFor(settings: Pick<RankSettingsDraft, ConfidenceGroupKey>) {
  return (
    CONFIDENCE_PRESETS.find(preset => CONFIDENCE_GROUP_KEYS.every(key => Number(settings[key]) === preset[key])) || null
  );
}
export function confidencePresetName(settings: Pick<RankSettingsDraft, ConfidenceGroupKey>) {
  const preset = confidencePresetFor(settings);
  return preset ? preset.name : "Custom groups";
}
/**
 * The top group, the next group (counting the top one) and everyone else, each with the
 * rating deviation battles bring them to.
 */
export function confidenceGroups(settings: Pick<RankSettings, ConfidenceGroupKey>) {
  const top = settings.groupTopCount;
  const next = Math.max(top, settings.groupNextCount);
  return [
    { label: "Top " + top, count: top, deviation: settings.groupTopDeviation },
    { label: next > top ? "Top " + next : "Next group", count: next, deviation: settings.groupNextDeviation },
    { label: "Everyone else", count: Infinity, deviation: settings.groupRestDeviation },
  ];
}
const GROUP_LABELS: Record<ConfidenceGroupKey, string> = {
  groupTopCount: "Top group size",
  groupTopDeviation: "Top group RD",
  groupNextCount: "Next group size",
  groupNextDeviation: "Next group RD",
  groupRestDeviation: "Everyone else RD",
};
/**
 * The first invalid group value. Saved deviations are also kept between the deviation
 * floor and the initial deviation, as the provisional threshold is.
 */
export function confidenceGroupError(settings: Pick<RankSettingsDraft, ConfidenceGroupKey>) {
  for (const key of CONFIDENCE_GROUP_KEYS) {
    const value = settings[key],
      limit = limits[key];
    const whole = key === "groupTopCount" || key === "groupNextCount";
    if (
      !String(value).trim() ||
      !Number.isFinite(Number(value)) ||
      (whole && !Number.isInteger(Number(value))) ||
      Number(value) < limit.min ||
      Number(value) > limit.max
    ) {
      const kind = whole ? "a whole number" : "a number";
      return { key, message: GROUP_LABELS[key] + " must be " + kind + " from " + limit.min + " to " + limit.max + "." };
    }
  }
  if (Number(settings.groupNextCount) < Number(settings.groupTopCount))
    return { key: "groupNextCount" as const, message: "Next group size must be at least the top group size." };
  return null;
}
export function settingsFromConfiguration(configuration: unknown) {
  const source = asObject(configuration);
  // Mirrors the backend's _bounded/_bounded_integer helpers and their schema limits.
  const flag = (key: FlagKey) => coerceBoolean(source[key], defaults[key]);
  const bounded = (key: BoundedKey, minimum: number = limits[key].min, maximum: number = limits[key].max) =>
    number(source[key], defaults[key], minimum, maximum);
  const boundedInteger = (key: BoundedKey) => integer(source[key], defaults[key], limits[key].min, limits[key].max);
  const initialDeviation = bounded("initialDeviation");
  // Floor and provisional threshold are bounded by the other deviations, not only their static limits.
  const deviationFloor = bounded("deviationFloor", limits.deviationFloor.min, initialDeviation);
  let cohort = String(source.defaultCohort || defaults.defaultCohort).toUpperCase();
  const genderBoxes = parseBoxes(source.genderBoxes, [cohort]);
  const enabledCohorts = genderBoxes.filter(box => box.enabled).map(box => box.id);
  if (enabledCohorts.indexOf(cohort) === -1) cohort = enabledCohorts[0];
  const groupTopCount = boundedInteger("groupTopCount");
  const groupDeviation = (key: "groupTopDeviation" | "groupNextDeviation" | "groupRestDeviation") =>
    Math.min(initialDeviation, Math.max(deviationFloor, bounded(key, deviationFloor, initialDeviation)));
  return {
    categoriesByCohort: parseCategoriesByCohort(source.categories, genderBoxes),
    genderBoxes,
    defaultCohort: cohort,
    enabledCohorts,
    showBattlesInMenu: flag("showBattlesInMenu"),
    showLeaderboardsInMenu: flag("showLeaderboardsInMenu"),
    leaderboardTopCount: leaderboardTopCount(source.leaderboardTopCount),
    leaderboardPerformerCount: leaderboardPerformerCount(source.leaderboardPerformerCount, source.leaderboardTopCount),
    leaderboardView: source.leaderboardView === "table" ? "table" : defaults.leaderboardView,
    overallScoreStrategy: overallScoreStrategy(source.overallScoreStrategy).id,
    overallPower: bounded("overallPower"),
    showRatingsBeforeVote: flag("showRatingsBeforeVote"),
    hidePerformerImages: flag("hidePerformerImages"),
    hideBattleStandings: flag("hideBattleStandings"),
    autoPlayTopScenes: flag("autoPlayTopScenes"),
    includePerformersWithoutImages: flag("includePerformersWithoutImages"),
    groupTopCount,
    groupTopDeviation: groupDeviation("groupTopDeviation"),
    groupNextCount: Math.max(groupTopCount, boundedInteger("groupNextCount")),
    groupNextDeviation: groupDeviation("groupNextDeviation"),
    groupRestDeviation: groupDeviation("groupRestDeviation"),
    initialRating: bounded("initialRating"),
    initialDeviation,
    evidenceWeight: bounded("evidenceWeight"),
    deviationFloor,
    provisionalDeviation: bounded("provisionalDeviation", deviationFloor, initialDeviation),
  };
}
export function serializedSettings(settings: RankSettingsDraft) {
  return {
    categories: JSON.stringify(
      Object.keys(settings.categoriesByCohort).reduce(
        (result, cohort) => {
          result[cohort] = settings.categoriesByCohort[cohort].map(category => {
            return {
              id: category.id,
              name: String(category.name || "").trim(),
              description: String(category.description || "").trim(),
              enabled: Boolean(category.enabled),
              weight: number(category.weight, 1, 0.01, 1000),
            };
          });
          return result;
        },
        {} as Record<string, RankCategory[]>,
      ),
    ),
    defaultCohort: settings.defaultCohort,
    genderBoxes: JSON.stringify(settings.genderBoxes),
    enabledCohorts: JSON.stringify(settings.enabledCohorts),
    showBattlesInMenu: Boolean(settings.showBattlesInMenu),
    showLeaderboardsInMenu: Boolean(settings.showLeaderboardsInMenu),
    leaderboardTopCount: leaderboardTopCount(settings.leaderboardTopCount),
    leaderboardPerformerCount: Number(settings.leaderboardPerformerCount),
    leaderboardView: settings.leaderboardView === "table" ? "table" : "gallery",
    overallScoreStrategy: overallScoreStrategy(settings.overallScoreStrategy).id,
    overallPower: number(settings.overallPower, 3, 1, 4),
    showRatingsBeforeVote: Boolean(settings.showRatingsBeforeVote),
    hidePerformerImages: Boolean(settings.hidePerformerImages),
    hideBattleStandings: Boolean(settings.hideBattleStandings),
    autoPlayTopScenes: Boolean(settings.autoPlayTopScenes),
    includePerformersWithoutImages: Boolean(settings.includePerformersWithoutImages),
    groupTopCount: Number(settings.groupTopCount),
    groupTopDeviation: Number(settings.groupTopDeviation),
    groupNextCount: Number(settings.groupNextCount),
    groupNextDeviation: Number(settings.groupNextDeviation),
    groupRestDeviation: Number(settings.groupRestDeviation),
    initialRating: settings.initialRating,
    initialDeviation: settings.initialDeviation,
    evidenceWeight: settings.evidenceWeight,
    deviationFloor: settings.deviationFloor,
    provisionalDeviation: settings.provisionalDeviation,
  };
}
export function validateSettings(settings: RankSettingsDraft) {
  if (!settings.enabledCohorts.length) return "Enable at least one box.";
  const boxNames = new Set();
  for (const box of settings.genderBoxes) {
    const boxName = String(box.name || "")
      .trim()
      .toLowerCase();
    if (!boxName) return "Every box needs a name.";
    if (boxNames.has(boxName)) return "Box names must be unique.";
    boxNames.add(boxName);
  }
  for (const definition of OVERALL_SCORE_PARAMETERS) {
    const error = overallScoreParameterError(settings[definition.key], definition);
    if (error) return definition.label + ": " + error;
  }
  const performerCountError = leaderboardPerformerCountError(settings);
  if (performerCountError) return performerCountError;
  const groupError = confidenceGroupError(settings);
  if (groupError) return groupError.message;
  for (const box of settings.genderBoxes) {
    const names = new Set();
    const cohortCategories = categoriesFor(settings, box.id);
    if (settings.enabledCohorts.indexOf(box.id) !== -1 && !cohortCategories.some(category => category.enabled)) {
      return boxFor(settings, box.id).name + " needs at least one enabled category.";
    }
    for (const category of cohortCategories) {
      const name = String(category.name || "").trim(),
        weight = Number(category.weight);
      if (!name) return "Every category needs a name.";
      if (names.has(name.toLowerCase())) return "Category names must be unique within each box.";
      if (!String(category.weight).trim() || !Number.isFinite(weight) || weight < 0.01 || weight > 1000) {
        return "Every category needs a weight between 0.01 and 1000.";
      }
      names.add(name.toLowerCase());
    }
  }
  return "";
}
export function comparableSettings(settings: RankSettingsDraft) {
  return JSON.stringify(serializedSettings(settings));
}
