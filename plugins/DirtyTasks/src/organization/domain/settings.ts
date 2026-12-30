import { constants as allConstants } from "@generated/dirtyTasks.settings";
const constants = allConstants.organization;
import type { SceneCondition } from "../../../../DirtyPlugins/src/types";
import { copy } from "../../encoding/domain/rules";
import type { RunMode } from "../../execution";
import type { MoveRule, RenameRule, Settings, UpdateMode, Variable } from "../types";

export const NAME_LENGTH = constants.ruleNameLength;

export function hasFilter(condition: SceneCondition) {
  return Boolean(Object.keys(condition.scene || {}).length || String(condition.find?.q || "").trim());
}

// Stash can fill in default values when it decodes a criterion. Compare its native
// criteria, including repeated ones, independently of the scene list's sort and page.
function sceneCriteria(condition: SceneCondition) {
  return (condition.query || "")
    .replace(/^\?/, "")
    .split("&")
    .filter(part => part.startsWith("c="))
    .join("&");
}

export function sameSceneSelection(a: SceneCondition, b: SceneCondition) {
  if ((a.find?.q || "") !== (b.find?.q || "")) return false;
  const criteria = sceneCriteria(a);
  if (criteria && criteria === sceneCriteria(b)) return true;
  return JSON.stringify(a.scene || {}) === JSON.stringify(b.scene || {});
}

/** Only the last rule may leave its filter empty, to take every scene the others left. */
export function filterError(rule: { condition: SceneCondition }, last: boolean) {
  return !last && !hasFilter(rule.condition) ? "Only the last rule can go without a filter." : "";
}

/** Adds a rule at the end, but above one that takes every remaining scene. Only a first rule gets filters. */
export function addRule<T extends { condition: SceneCondition }>(rules: T[], create: (first: boolean) => T): T[] {
  const last = rules[rules.length - 1];
  const index = last && !hasFilter(last.condition) ? rules.length - 1 : rules.length;
  return [...rules.slice(0, index), create(index === 0), ...rules.slice(index)];
}

export function ruleError(rule: MoveRule, last: boolean) {
  return filterError(rule, last) || rule.hierarchyLevels.map(levelError).find(Boolean) || "";
}

export function patternError(rule: RenameRule) {
  return rule.pattern.trim() ? "" : "Enter a filename pattern.";
}

export function renameRuleError(rule: RenameRule, last: boolean) {
  return filterError(rule, last) || patternError(rule);
}

/** Folder levels are single names; Stash sources and variables cannot add separators. */
export function levelError(level: string) {
  if (/[\\/]/.test(level)) return "One folder per level. Use + Add folder level instead of “/” or “\\”.";
  if (/[<>:"|?*\x00-\x1f]/.test(level)) return 'Folder names cannot contain < > : " | ? * or control characters.';
  return "";
}

function startingFilters(first: boolean): { condition: SceneCondition; requireVariables: boolean } {
  const filters = copy(constants.defaultFilters);
  return first ? filters : { ...filters, condition: { scene: {}, find: {}, query: "" } };
}

export function newRule(first: boolean): MoveRule {
  return { name: "", ...startingFilters(first), destinationRoot: "", hierarchyLevels: [] };
}

export function newRenameRule(first: boolean): RenameRule {
  return { name: "", ...startingFilters(first), pattern: "{title}" };
}

function parseBase(rule: Record<string, unknown> | null) {
  const condition = (rule?.condition || {}) as SceneCondition;
  return {
    name: typeof rule?.name === "string" ? rule.name.trim().slice(0, NAME_LENGTH) : "",
    condition: { scene: condition.scene || {}, find: condition.find || {}, query: condition.query || "" },
    ...(rule?.requireVariables === true ? { requireVariables: true } : {}),
    ...(rule?.primaryOnly === true ? { primaryOnly: true } : {}),
  };
}

function parseRule(rule: Record<string, unknown> | null): MoveRule {
  return {
    ...parseBase(rule),
    destinationRoot: typeof rule?.destinationRoot === "string" ? rule.destinationRoot : "",
    hierarchyLevels: parseLevels(rule?.hierarchyLevels),
  };
}

function parseRenameRule(rule: Record<string, unknown> | null): RenameRule {
  return { ...parseBase(rule), pattern: typeof rule?.pattern === "string" ? rule.pattern.trim() : "" };
}

/** Settings saved before filename rules held one pattern and an optional Stash ID requirement. */
function parseRenameRules(source: Record<string, unknown>): RenameRule[] {
  if (Object.prototype.hasOwnProperty.call(source, "renameRules"))
    return Array.isArray(source.renameRules) ? source.renameRules.map(parseRenameRule) : [];
  return [
    {
      name: "",
      condition: parseBoolean(source.renameRequireStashId, false)
        ? copy(constants.stashIdCondition)
        : { scene: {}, find: {}, query: "" },
      pattern: parseRenamePattern(source),
    },
  ];
}

export function parseUpdateMode(value: unknown): UpdateMode {
  return value === "replace" ? "replace" : "merge";
}

export function parseSkippedFields(value: unknown): string[] {
  return Array.isArray(value) ? PERFORMER_FIELDS.map(([key]) => key).filter(key => value.includes(key)) : [];
}

/** What an enabled action still needs before it saves, if anything. */
export function missingChoice(enabled: boolean, endpoint: string, skippedFields: string[] = []): string {
  if (!enabled) return "";
  if (!endpoint) return "a source";
  return skippedFields.length === PERFORMER_FIELDS.length ? "at least one detail" : "";
}
export const missingSceneChoice = (settings: Settings) =>
  missingChoice(settings.tagUpdateEnabled, settings.taggerEndpoint);
export const missingPerformerChoice = (settings: Settings) =>
  missingChoice(settings.performerUpdateEnabled, settings.performerEndpoint, settings.performerSkippedFields);

/** Settings saved before move rules held one destination and an optional Stash ID requirement. */
function parseMoveRules(source: Record<string, unknown>): MoveRule[] {
  if (Object.prototype.hasOwnProperty.call(source, "moveRules"))
    return Array.isArray(source.moveRules) ? source.moveRules.map(parseRule) : [];
  const legacy = Object.prototype.hasOwnProperty.call(source, "hierarchyLevels")
    ? parseLevels(source.hierarchyLevels)
    : DEFAULT_SETTINGS.moveRules[0].hierarchyLevels.slice();
  return [
    {
      name: "",
      condition: parseBoolean(source.moveRequireStashId, false)
        ? copy(constants.stashIdCondition)
        : { scene: {}, find: {}, query: "" },
      destinationRoot: typeof source.destinationRoot === "string" ? source.destinationRoot : "",
      hierarchyLevels: legacy,
    },
  ];
}
// Defaults and the variable menu are generated from schemas/dirtyTasks.settings.json,
// which the Go server reads as well.
export const DEFAULT_SETTINGS = constants.defaultSettings;
/** What a performer update can change: [key, label]. */
export const PERFORMER_FIELDS = constants.performerFields as unknown as [string, string][];
// [token, label, menu group]. Order within a group is the menu order.
export const VARIABLES = constants.variables as unknown as Variable[];

// The Go server's settings (internal/tasks/orgsettings.go) are the single source of truth.
// These helpers mirror it exactly so a saved draft always hashes to the same
// strategy the server planned with, and so a stale preview cannot be caused
// by the two sides defaulting differently.
/** @param {*} value @returns {string[]} */
export function parseLevels(value: unknown): string[] {
  if (!Array.isArray(value)) return DEFAULT_SETTINGS.moveRules[0].hierarchyLevels.slice();
  // An explicit all-empty list stays empty rather than reverting to the
  // defaults the server would never plan with.
  return value.map((item: unknown) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

/** 0 follows the limit of the system Stash runs on. */
export function parseMaxFilenameLength(value: unknown): number {
  let number;
  if (typeof value === "number" && Number.isFinite(value)) number = Math.trunc(value);
  else if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) number = parseInt(value.trim(), 10);
  else return DEFAULT_SETTINGS.maxFilenameLength;
  return number && Math.max(16, Math.min(255, number));
}

export function parseSeparator(value: unknown): string {
  let separator = value == null ? DEFAULT_SETTINGS.multiValueSeparator : String(value);
  if (!separator) separator = DEFAULT_SETTINGS.multiValueSeparator;
  return separator.slice(0, 10);
}

function parseRenamePattern(source: Record<string, unknown>): string {
  if (!Object.prototype.hasOwnProperty.call(source, "renamePattern")) {
    return DEFAULT_SETTINGS.renameRules[0].pattern;
  }
  return source.renamePattern ? String(source.renamePattern).trim() : "";
}

/** @param {*} value @param {boolean} fallback @returns {boolean} */
export function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") return true;
    if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") return false;
    return Boolean(value);
  }
  if (value === null || value === undefined) return fallback;
  if (typeof value === "number") return value !== 0;
  return Boolean(value);
}

export function parseAutomationMode(value: unknown): RunMode {
  const mode = String(value == null ? "" : value)
    .trim()
    .toLowerCase();
  return ["manual", "scan", "identify", "schedule"].indexOf(mode) >= 0 ? (mode as RunMode) : "manual";
}

export function parseApprovalHash(value: unknown): string {
  const hash = String(value == null ? "" : value)
    .trim()
    .toLowerCase();
  return /^[0-9a-f]{64}$/.test(hash) ? hash : "";
}

/** @param {*} configuration @returns {Record<string, *>} */
export function settingsFromConfiguration(configuration: unknown): Settings {
  // Narrow the input shape; scalar/array configurations use the same empty fallback.
  const source =
    configuration && typeof configuration === "object" && !Array.isArray(configuration)
      ? (configuration as Record<string, unknown>)
      : {};
  return {
    moveEnabled: parseBoolean(source.moveEnabled, DEFAULT_SETTINGS.moveEnabled),
    moveRules: parseMoveRules(source),
    renameEnabled: parseBoolean(source.renameEnabled, false),
    renameRules: parseRenameRules(source),
    maxFilenameLength: parseMaxFilenameLength(source.maxFilenameLength),
    multiValueSeparator: parseSeparator(source.multiValueSeparator),
    automationMode: parseAutomationMode(source.automationMode),
    tagUpdateEnabled: parseBoolean(source.tagUpdateEnabled, DEFAULT_SETTINGS.tagUpdateEnabled),
    taggerEndpoint: typeof source.taggerEndpoint === "string" ? source.taggerEndpoint.trim() : "",
    tagUpdateMode: parseUpdateMode(source.tagUpdateMode),
    tagCreateMissing: parseBoolean(source.tagCreateMissing, DEFAULT_SETTINGS.tagCreateMissing),
    performerUpdateEnabled: parseBoolean(source.performerUpdateEnabled, false),
    performerEndpoint: typeof source.performerEndpoint === "string" ? source.performerEndpoint.trim() : "",
    performerUpdateMode: parseUpdateMode(source.performerUpdateMode),
    performerSkippedFields: parseSkippedFields(source.performerSkippedFields),
    approvedStrategyHash: parseApprovalHash(source.approvedStrategyHash),
  };
}
