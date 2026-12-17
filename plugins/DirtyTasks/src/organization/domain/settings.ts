import { constants as allConstants } from "@generated/dirtyTasks.settings";
const constants = allConstants.organization;
import type { SceneCondition } from "../../../../DirtyPlugins/src/types";
import type { AutomationMode, MoveRule, Settings, Variable } from "../types";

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

/** Only a lone rule may leave its filter empty to take every scene. */
export function ruleError(rule: MoveRule, count: number) {
  if (count > 1 && !hasFilter(rule.condition)) return "With several rules, each needs a scene filter.";
  return rule.hierarchyLevels.map(levelError).find(Boolean) || "";
}

/** Folder levels are single names; Stash sources and variables cannot add separators. */
export function levelError(level: string) {
  if (/[\\/]/.test(level)) return "One folder per level. Use + Add folder level instead of “/” or “\\”.";
  if (/[<>:"|?*\x00-\x1f]/.test(level)) return 'Folder names cannot contain < > : " | ? * or control characters.';
  return "";
}

export function newRule(): MoveRule {
  return { name: "", condition: { scene: {}, find: {}, query: "" }, destinationRoot: "", hierarchyLevels: [] };
}

function parseRule(rule: Record<string, unknown> | null): MoveRule {
  const condition = (rule?.condition || {}) as SceneCondition;
  return {
    name: typeof rule?.name === "string" ? rule.name.trim().slice(0, NAME_LENGTH) : "",
    condition: { scene: condition.scene || {}, find: condition.find || {}, query: condition.query || "" },
    destinationRoot: typeof rule?.destinationRoot === "string" ? rule.destinationRoot : "",
    hierarchyLevels: parseLevels(rule?.hierarchyLevels),
  };
}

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
        ? JSON.parse(JSON.stringify(constants.stashIdCondition))
        : { scene: {}, find: {}, query: "" },
      destinationRoot: typeof source.destinationRoot === "string" ? source.destinationRoot : "",
      hierarchyLevels: legacy,
    },
  ];
}
// Defaults and the variable menu are generated from schemas/dirtyTasks.settings.json,
// which the Python backend reads as well.
export const DEFAULT_SETTINGS = constants.defaultSettings as Settings;
// [token, label, menu group]. Order within a group is the menu order.
export const VARIABLES = constants.variables as unknown as Variable[];

// The Python backend's normalize_settings() is the single source of truth.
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

/** @param {*} value @returns {number} */
export function parseMaxFilenameLength(value: unknown): number {
  let number;
  if (typeof value === "number" && Number.isFinite(value)) number = Math.trunc(value);
  else if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) number = parseInt(value.trim(), 10);
  else return DEFAULT_SETTINGS.maxFilenameLength;
  return Math.max(16, Math.min(255, number));
}

export function parseSeparator(value: unknown): string {
  let separator = value == null ? DEFAULT_SETTINGS.multiValueSeparator : String(value);
  if (!separator) separator = DEFAULT_SETTINGS.multiValueSeparator;
  return separator.slice(0, 10);
}

export function parseRenamePattern(source: Record<string, unknown>): string {
  if (!Object.prototype.hasOwnProperty.call(source, "renamePattern")) {
    return DEFAULT_SETTINGS.renamePattern;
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

export function parseAutomationMode(value: unknown): AutomationMode {
  const mode = String(value == null ? "" : value)
    .trim()
    .toLowerCase();
  return ["manual", "scan", "generate", "schedule"].indexOf(mode) >= 0 ? (mode as AutomationMode) : "manual";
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
    moveEnabled: parseBoolean(source.moveEnabled, true),
    moveRules: parseMoveRules(source),
    renameEnabled: parseBoolean(source.renameEnabled, false),
    renameRequireStashId: parseBoolean(source.renameRequireStashId, false),
    renamePattern: parseRenamePattern(source),
    maxFilenameLength: parseMaxFilenameLength(source.maxFilenameLength),
    multiValueSeparator: parseSeparator(source.multiValueSeparator),
    automationMode: parseAutomationMode(source.automationMode),
    tagUpdateEnabled: parseBoolean(source.tagUpdateEnabled, DEFAULT_SETTINGS.tagUpdateEnabled),
    taggerEndpoint: typeof source.taggerEndpoint === "string" ? source.taggerEndpoint.trim() : "",
    approvedStrategyHash: parseApprovalHash(source.approvedStrategyHash),
    approvedPlanDigest: parseApprovalHash(source.approvedPlanDigest),
  };
}
