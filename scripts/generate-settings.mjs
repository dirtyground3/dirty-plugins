// Generates settings metadata from the authored schemas/<pluginId>.settings.json files:
// TypeScript modules under .build/generated (imported as "@generated/<pluginId>.settings"),
// the staged manifest's settings section, and the Go hub's constants.
// Normalization, migrations and algorithms stay handwritten in each plugin.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import lib from "./build-lib.cjs";

const { root, buildRoot, registry } = lib;
const TYPES = ["BOOLEAN", "NUMBER", "STRING"];
const SETTING_KEYS = [
  "type",
  "displayName",
  "description",
  "default",
  "integer",
  "min",
  "max",
  "step",
  "options",
  "disabledWhen",
  "placeholder",
  "capturePlaceholder",
  "hidden",
];
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function schemaPath(pluginId) {
  return path.join(root, "schemas", pluginId + ".settings.json");
}

function fail(pluginId, message) {
  throw new Error("schemas/" + pluginId + ".settings.json: " + message);
}

export function validateSchema(pluginId, schema) {
  if (!isObject(schema)) fail(pluginId, "must be an object");
  for (const key of Object.keys(schema))
    if (!["settings", "sections", "constants"].includes(key)) fail(pluginId, "unknown key " + key);
  if (!isObject(schema.settings)) fail(pluginId, "settings must be an object");
  if (schema.constants !== undefined && !isObject(schema.constants)) {
    fail(pluginId, "constants must be an object");
  }
  for (const [name, setting] of Object.entries(schema.settings)) {
    const where = message => fail(pluginId, name + " " + message);
    if (!isObject(setting)) where("must be an object");
    for (const key of Object.keys(setting)) if (!SETTING_KEYS.includes(key)) where("has unknown key " + key);
    if (!TYPES.includes(setting.type)) where("needs a type of " + TYPES.join(", "));
    // Only the settings page shows descriptions, and a hidden setting never reaches it.
    for (const key of ["displayName", "description"])
      if (key === "displayName" || !setting.hidden || setting[key] !== undefined)
        if (typeof setting[key] !== "string" || !setting[key].trim()) where("needs " + key);
    const numeric = ["integer", "min", "max", "step"].filter(key => setting[key] !== undefined);
    if (setting.type !== "NUMBER" && numeric.length) where("uses " + numeric.join(", ") + " without type NUMBER");
    if (setting.integer !== undefined && typeof setting.integer !== "boolean") where("integer must be true or false");
    if (setting.hidden !== undefined && setting.hidden !== true) where("hidden must be true or absent");
    for (const key of ["min", "max", "step"]) {
      if (setting[key] !== undefined && !Number.isFinite(setting[key])) where(key + " must be a finite number");
    }
    if (setting.min !== undefined && setting.max !== undefined && setting.min > setting.max) where("min exceeds max");
    if (setting.step !== undefined && setting.step <= 0) where("step must be positive");
    if (setting.options !== undefined) {
      const values = Array.isArray(setting.options) ? setting.options.map(option => option && option.value) : [];
      if (
        !values.length ||
        setting.options.some(
          option =>
            !isObject(option) ||
            typeof option.label !== "string" ||
            !option.label.trim() ||
            !["string", "number"].includes(typeof option.value) ||
            (typeof option.value === "number" && !Number.isFinite(option.value)) ||
            (option.description !== undefined &&
              (typeof option.description !== "string" || !option.description.trim())) ||
            Object.keys(option).some(key => !["value", "label", "description"].includes(key)),
        )
      ) {
        where("options must be a list of { value, label, description? }");
      }
      if (new Set(values).size !== values.length) where("has duplicate option values");
    }
    if (setting.disabledWhen !== undefined) {
      const rule = setting.disabledWhen;
      const target = isObject(rule) ? schema.settings[rule.setting] : undefined;
      if (
        !isObject(rule) ||
        Object.keys(rule).some(key => key !== "setting" && key !== "value") ||
        rule.setting === name ||
        !isObject(target) ||
        !(
          (target.options || []).some(option => option.value === rule.value) ||
          (target.type === "BOOLEAN" && typeof rule.value === "boolean")
        )
      )
        where("disabledWhen must name another setting and one of its option values or a boolean");
    }
    if (setting.placeholder !== undefined) {
      // A number with a placeholder may stay empty; the placeholder says what empty means.
      if (typeof setting.placeholder !== "string" || !setting.placeholder.trim()) where("placeholder must be text");
      if (setting.type === "BOOLEAN" || setting.options) where("placeholder needs a number or text field");
      if (setting.type === "NUMBER" && setting.default !== undefined) where("placeholder replaces a number's default");
    }
    if (
      setting.capturePlaceholder !== undefined &&
      (setting.type !== "STRING" ||
        setting.options !== undefined ||
        typeof setting.capturePlaceholder !== "string" ||
        !setting.capturePlaceholder.trim())
    )
      where("capturePlaceholder must be text for a plain string field");
    if (setting.default === undefined) continue;
    const value = setting.default;
    if (setting.type === "BOOLEAN" && typeof value !== "boolean") where("default must be a boolean");
    if (setting.type === "NUMBER") {
      if (!Number.isFinite(value) || (setting.integer && !Number.isInteger(value)))
        where("default must be a " + (setting.integer ? "whole " : "") + "number");
      if ((setting.min !== undefined && value < setting.min) || (setting.max !== undefined && value > setting.max))
        where("default is outside min/max");
    }
    // STRING settings may hold JSON-encoded structures (for example DirtyRank's cohort lists).
    if (setting.type === "STRING" && (value === null || typeof value === "number" || typeof value === "boolean"))
      where("default must be a string or JSON structure");
    if (setting.options && !setting.options.some(option => option.value === value))
      where("default is not one of its options");
  }
  if (schema.sections !== undefined) {
    // Sections group the authored order; they never reorder it.
    const listed = Array.isArray(schema.sections)
      ? schema.sections.flatMap(section => section && section.settings)
      : [];
    if (
      !Array.isArray(schema.sections) ||
      schema.sections.some(
        section =>
          !isObject(section) ||
          Object.keys(section).some(key => !["title", "settings"].includes(key)) ||
          typeof section.title !== "string" ||
          !section.title.trim() ||
          !Array.isArray(section.settings) ||
          !section.settings.length,
      )
    )
      fail(pluginId, "sections must be a list of { title, settings }");
    if (JSON.stringify(listed) !== JSON.stringify(Object.keys(schema.settings)))
      fail(pluginId, "sections must list every setting once, in schema order");
  }
  return schema;
}

export function loadSchema(pluginId) {
  const filename = schemaPath(pluginId);
  if (!fs.existsSync(filename)) return null;
  return validateSchema(pluginId, JSON.parse(fs.readFileSync(filename, "utf8")));
}

/** Language-neutral tables in schema order; every generator output derives from these. */
export function settingsTables(schema) {
  const tables = {
    order: [],
    labels: {},
    defaults: {},
    limits: {},
    options: {},
    integers: [],
    real: [],
    sections: schema.sections || [],
    disabledWhen: {},
    placeholders: {},
    constants: schema.constants || {},
  };
  for (const [name, setting] of Object.entries(schema.settings)) {
    tables.order.push(name);
    tables.labels[name] = setting.displayName;
    if (setting.default !== undefined) tables.defaults[name] = setting.default;
    const limits = {};
    for (const key of ["min", "max", "step"]) if (setting[key] !== undefined) limits[key] = setting[key];
    if (Object.keys(limits).length) tables.limits[name] = limits;
    if (setting.options) tables.options[name] = setting.options;
    if (setting.integer) tables.integers.push(name);
    if (setting.disabledWhen) tables.disabledWhen[name] = setting.disabledWhen;
    if (setting.placeholder) tables.placeholders[name] = setting.placeholder;
    if (setting.type === "NUMBER" && !setting.integer) tables.real.push(name);
  }
  return tables;
}

/**
 * The Stash manifest settings section; the source manifest keeps everything else.
 * A hidden setting is edited in its plugin's own interface: Stash never reports it, so the settings page never shows it.
 */
export function manifestSettings(schema) {
  return Object.fromEntries(
    Object.entries(schema.settings)
      .filter(([, setting]) => !setting.hidden)
      .map(([name, setting]) => [
        name,
        { displayName: setting.displayName, description: setting.description, type: setting.type },
      ]),
  );
}

/** Metadata for the shared form, installed alongside the Stash manifest that supplies labels and field types. */
export function settingsDefinition(pluginId, version, schema) {
  const entries = Object.entries(schema.settings).filter(([, setting]) => !setting.hidden);
  const settings = Object.fromEntries(
    entries.map(([name, { displayName, description, hidden, ...definition }]) => [name, definition]),
  );
  const sections = (schema.sections || [])
    .map(section => ({ ...section, settings: section.settings.filter(name => Object.hasOwn(settings, name)) }))
    .filter(section => section.settings.length);
  return JSON.stringify({ formatVersion: 1, pluginId, version, settings, sections }, null, 2) + "\n";
}

function header(pluginId, comment) {
  return (
    comment + " Generated by scripts/generate-settings.mjs from schemas/" + pluginId + ".settings.json; do not edit.\n"
  );
}

export function typescriptModule(pluginId, schema) {
  const tables = settingsTables(schema);
  return (
    header(pluginId, "//") +
    [
      "order",
      "labels",
      "defaults",
      "limits",
      "options",
      "integers",
      "sections",
      "disabledWhen",
      "placeholders",
      "constants",
    ]
      .map(name => "export const " + name + " = " + JSON.stringify(tables[name], null, 2) + ";\n")
      .join("")
  );
}

const NATIVE = "native/dirtyplugins/internal/";

function goModule(name, body) {
  return "// Code generated by scripts/generate-settings.mjs. DO NOT EDIT.\n\npackage " + name + "\n\n" + body;
}

/** The hub's constants, by repository path. They are committed, so Go tools work without Node. */
export function goModules(schemas) {
  const { rows, columns, recentGrids } = schemas.multiscreen.settings;
  const { execution, backup, organization, encoding } = schemas.dirtyTasks.constants;
  const fields = Object.entries(backup.defaultSettings).map(([key, value]) => [
    key[0].toUpperCase() + key.slice(1) + ":",
    JSON.stringify(value),
  ]);
  const fieldWidth = Math.max(...fields.map(([name]) => name.length));
  const extractor = Object.fromEntries(
    Object.entries(schemas.extractScenes.settings).map(([key, { default: fallback, min, displayName, options }]) => [
      key,
      { default: fallback, min, displayName, options: options?.map(({ value }) => ({ value })) },
    ]),
  );
  const { indexEnabled, refreshAfterScan } = schemas.dirtyCaptions.settings;
  const rank = schemas.dirtyRank;
  const numbers = {};
  for (const key of ["initialRating", "initialDeviation", "evidenceWeight", "deviationFloor"]) {
    const { default: fallback, min, max } = rank.settings[key];
    numbers[key] = { fallback, min, max };
  }
  const { defaultCategories, boxPresets, verdictThresholds, performerLevels, levelDeviation } = rank.constants;
  return {
    [NATIVE + "hub/managed_gen.go"]: goModule(
      "hub",
      "var managedIDs = []string{" +
        schemas.dirtyPlugins.constants.managedPluginIds.map(id => JSON.stringify(id)).join(", ") +
        "}\n",
    ),
    [NATIVE + "hub/grid_limits_gen.go"]: goModule(
      "hub",
      `const minGridRows = ${rows.min}\nconst maxGridRows = ${rows.max}\n` +
        `const minGridColumns = ${columns.min}\nconst maxGridColumns = ${columns.max}\n` +
        `const maxRecentGrids = ${recentGrids.max}\n`,
    ),
    [NATIVE + "tasks/constants_gen.go"]: goModule(
      "tasks",
      "const graceMinutes = " +
        execution.graceMinutes +
        "\n\nvar runModes = []string{" +
        execution.modes.map(mode => JSON.stringify(mode.value)).join(", ") +
        "}\n\n// repairChecks are what a repair can look for.\nvar repairChecks = []string{" +
        encoding.repairChecks.map(check => JSON.stringify(check.value)).join(", ") +
        "}\n\nconst backupKeepMax = " +
        backup.keepMax +
        "\n\nvar defaultBackup = backupOptions{\n" +
        fields.map(([name, value]) => "\t" + name.padEnd(fieldWidth + 1) + value + ",\n").join("") +
        "}\n\n" +
        `const tagBatchSize = ${organization.tagUpdate.batchSize}\n` +
        `const tagCacheSeconds = ${organization.tagUpdate.cacheSeconds}\n\n` +
        "// defaultExecutionJSON is what runs by itself until someone saves a trigger.\n" +
        "const defaultExecutionJSON = " +
        goRawString(execution.defaultSettings) +
        "\n\n// organizationJSON is the authored organization constants: defaults, variables and filters.\n" +
        "const organizationJSON = " +
        goRawString(organization) +
        "\n\nconst encodingJSON = " +
        goRawString({ ...encoding, fieldOrder: Object.keys(encoding.performance.fields) }) +
        "\n",
    ),
    [NATIVE + "extractor/settings_gen.go"]: goModule(
      "extractor",
      "const settingsJSON = " + JSON.stringify(JSON.stringify(extractor)) + "\n",
    ),
    [NATIVE + "captions/settings_gen.go"]: goModule(
      "captions",
      `const defaultIndexEnabled = ${indexEnabled.default}\nconst defaultRefreshAfterScan = ${refreshAfterScan.default}\n`,
    ),
    [NATIVE + "rank/constants_gen.go"]: goModule(
      "rank",
      "const settingsJSON = " +
        goRawString({
          numbers,
          defaultCohort: rank.settings.defaultCohort.default,
          defaultCategories,
          boxPresets,
          verdictThresholds,
          levelOffsets: performerLevels.map(level => level.offset),
          levelDeviation,
        }) +
        "\n",
    ),
  };
}

/** A value's JSON as a Go raw string literal, which cannot hold a backquote. */
function goRawString(value) {
  const text = JSON.stringify(value);
  if (text.includes("`")) throw new Error("Constants for Go must not contain a backquote");
  return "`" + text + "`";
}

function writeChanged(filename, contents) {
  if (fs.existsSync(filename) && fs.readFileSync(filename, "utf8") === contents) return;
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, contents);
}

/** Writes the TypeScript modules every bundle and the type checker resolve and the hub's Go constants; returns the schemas by plugin ID. */
export function writeGenerated() {
  const schemas = {};
  const expected = new Map();
  for (const plugin of registry) {
    const schema = loadSchema(plugin.id);
    if (!schema) continue;
    schemas[plugin.id] = schema;
    expected.set(plugin.id + ".settings.ts", typescriptModule(plugin.id, schema));
  }
  const directory = path.join(buildRoot, "generated");
  fs.mkdirSync(directory, { recursive: true });
  for (const name of fs.readdirSync(directory)) {
    if (!expected.has(name)) fs.rmSync(path.join(directory, name), { force: true });
  }
  for (const [name, contents] of expected) writeChanged(path.join(directory, name), contents);
  for (const [name, contents] of Object.entries(goModules(schemas))) writeChanged(path.join(root, name), contents);
  return schemas;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const schemas = writeGenerated();
  console.log("Generated settings metadata for " + Object.keys(schemas).join(", "));
}
