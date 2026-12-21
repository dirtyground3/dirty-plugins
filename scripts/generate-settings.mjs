// Generates settings metadata from the authored schemas/<pluginId>.settings.json files:
// TypeScript modules under .build/generated (imported as "@generated/<pluginId>.settings"),
// the staged manifest's settings section, and standard-library Python constants.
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
    for (const key of ["displayName", "description"])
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
          Object.keys(section).some(key => !["title", "description", "settings"].includes(key)) ||
          typeof section.title !== "string" ||
          !section.title.trim() ||
          (section.description !== undefined &&
            (typeof section.description !== "string" || !section.description.trim())) ||
          !Array.isArray(section.settings) ||
          !section.settings.length,
      )
    )
      fail(pluginId, "sections must be a list of { title, description?, settings }");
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
    ["order", "defaults", "limits", "options", "integers", "sections", "disabledWhen", "placeholders", "constants"]
      .map(name => "export const " + name + " = " + JSON.stringify(tables[name], null, 2) + ";\n")
      .join("")
  );
}

// Python keeps its own number types: real-valued settings stay floats (1000.0), whole ones ints.
function pythonLiteral(value, real = false) {
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") {
    const text = String(value);
    return real && Number.isInteger(value) && !/e/i.test(text) ? text + ".0" : text;
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(item => pythonLiteral(item, real)).join(", ") + "]";
  return (
    "{" +
    Object.entries(value)
      .map(([key, item]) => JSON.stringify(key) + ": " + pythonLiteral(item, real))
      .join(", ") +
    "}"
  );
}

export function pythonModule(pluginId, schema) {
  const tables = settingsTables(schema);
  const block = (name, table, real = []) =>
    name +
    " = " +
    (Object.keys(table).length
      ? "{\n" +
        Object.entries(table)
          .map(([key, value]) => "    " + JSON.stringify(key) + ": " + pythonLiteral(value, real.includes(key)) + ",\n")
          .join("") +
        "}"
      : "{}") +
    "\n";
  return (
    '"""' +
    header(pluginId, "").trim() +
    '"""\n' +
    block("DEFAULTS", tables.defaults, tables.real) +
    block("LIMITS", tables.limits, tables.real) +
    block("OPTIONS", tables.options) +
    block("CONSTANTS", tables.constants)
  );
}

/** Writes the TypeScript modules every bundle and the type checker resolve; returns the schemas by plugin ID. */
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
  for (const [name, contents] of expected) {
    const filename = path.join(directory, name);
    if (!fs.existsSync(filename) || fs.readFileSync(filename, "utf8") !== contents)
      fs.writeFileSync(filename, contents);
  }
  return schemas;
}

/** A Go raw string literal cannot hold a backquote. */
function goRawString(text) {
  if (text.includes("`")) throw new Error("Constants for Go must not contain a backquote");
  return text;
}

// DirtyRank's slug only keeps ASCII letters and digits after NFKD. Store
// the non-ASCII runes that yield anything other than a separator.
function rankSlugRunes() {
  const first = "\u0334"; // Canonical Combining Class 1
  const last = "\u0345"; // Canonical Combining Class 240
  const combining = rune =>
    (last + rune).normalize("NFD") !== last + rune || (rune + first).normalize("NFD") !== rune + first;
  const groups = new Map();
  for (let code = 128; code <= 0x10ffff; code++) {
    const rune = String.fromCodePoint(code);
    if (rune.toLowerCase() !== rune) continue;
    const decomposed = [...rune.normalize("NFKD")].filter(part => !combining(part)).join("");
    const replacement = decomposed.replace(/[^a-z0-9]+/g, "-");
    if (replacement !== "-") groups.set(replacement, (groups.get(replacement) ?? "") + rune);
  }
  return [...groups]
    .map(([replacement, runes]) => `\t{${JSON.stringify(replacement)}, ${JSON.stringify(runes)}},\n`)
    .join("");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const schemas = writeGenerated();
  if (process.argv.includes("--go")) {
    const ids = schemas.dirtyPlugins.constants.managedPluginIds;
    const file = path.join(root, "native/dirtyplugins/internal/hub/managed_gen.go");
    const source =
      "// Code generated by scripts/generate-settings.mjs --go. DO NOT EDIT.\n\npackage hub\n\n" +
      "var managedIDs = []string{" +
      ids.map(id => JSON.stringify(id)).join(", ") +
      "}\n";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
    const { rows, columns, recentGrids } = schemas.multiscreen.settings;
    fs.writeFileSync(
      path.join(root, "native/dirtyplugins/internal/hub/grid_limits_gen.go"),
      "// Code generated by scripts/generate-settings.mjs --go. DO NOT EDIT.\n\npackage hub\n\n" +
        `const minGridRows = ${rows.min}\nconst maxGridRows = ${rows.max}\n` +
        `const minGridColumns = ${columns.min}\nconst maxGridColumns = ${columns.max}\n` +
        `const maxRecentGrids = ${recentGrids.max}\n`,
    );
    const { execution, backup, organization, encoding } = schemas.dirtyTasks.constants;
    const fields = Object.entries(backup.defaultSettings).map(([key, value]) => [
      key[0].toUpperCase() + key.slice(1) + ":",
      JSON.stringify(value),
    ]);
    const fieldWidth = Math.max(...fields.map(([name]) => name.length));
    const options = fields.map(([name, value]) => "\t" + name.padEnd(fieldWidth + 1) + value + ",\n").join("");
    fs.writeFileSync(
      path.join(root, "native/dirtyplugins/internal/tasks/constants_gen.go"),
      "// Code generated by scripts/generate-settings.mjs --go. DO NOT EDIT.\n\npackage tasks\n\n" +
        "const graceMinutes = " +
        execution.graceMinutes +
        "\n\nvar runModes = []string{" +
        execution.modes.map(mode => JSON.stringify(mode.value)).join(", ") +
        "}\n\n" +
        "const backupKeepMax = " +
        backup.keepMax +
        "\n\nvar defaultBackup = backupOptions{\n" +
        options +
        "}\n\n" +
        `const tagBatchSize = ${organization.tagUpdate.batchSize}\n` +
        `const tagCacheSeconds = ${organization.tagUpdate.cacheSeconds}\n\n` +
        "// organizationJSON is the authored organization constants: defaults, variables and filters.\n" +
        "const organizationJSON = `" +
        goRawString(JSON.stringify(organization)) +
        "`\n\nconst encodingJSON = `" +
        goRawString(JSON.stringify({ ...encoding, fieldOrder: Object.keys(encoding.performance.fields) })) +
        "`\n",
    );
    const extractorDir = path.join(root, "native/dirtyplugins/internal/extractor");
    fs.mkdirSync(extractorDir, { recursive: true });
    const extractorSettings = Object.fromEntries(
      Object.entries(schemas.extractScenes.settings).map(([key, { default: fallback, min, displayName, options }]) => [
        key,
        { default: fallback, min, displayName, options: options?.map(({ value }) => ({ value })) },
      ]),
    );
    fs.writeFileSync(
      path.join(extractorDir, "settings_gen.go"),
      "// Code generated by scripts/generate-settings.mjs --go. DO NOT EDIT.\n\npackage extractor\n\n" +
        "const settingsJSON = " +
        JSON.stringify(JSON.stringify(extractorSettings)) +
        "\n",
    );
    const captionsDir = path.join(root, "native/dirtyplugins/internal/captions");
    fs.mkdirSync(captionsDir, { recursive: true });
    const { indexEnabled, refreshAfterScan } = schemas.dirtyCaptions.settings;
    fs.writeFileSync(
      path.join(captionsDir, "settings_gen.go"),
      "// Code generated by scripts/generate-settings.mjs --go. DO NOT EDIT.\n\npackage captions\n\n" +
        `const defaultIndexEnabled = ${indexEnabled.default}\nconst defaultRefreshAfterScan = ${refreshAfterScan.default}\n`,
    );
    const rank = schemas.dirtyRank;
    const rankDir = path.join(root, "native/dirtyplugins/internal/rank");
    fs.mkdirSync(rankDir, { recursive: true });
    const rankNumbers = {};
    for (const key of ["initialRating", "initialDeviation", "evidenceWeight", "deviationFloor"]) {
      const { default: fallback, min, max } = rank.settings[key];
      rankNumbers[key] = { fallback, min, max };
    }
    const { defaultCategories, boxPresets, verdictThresholds, performerLevels, levelDeviation } = rank.constants;
    fs.writeFileSync(
      path.join(rankDir, "constants_gen.go"),
      "// Code generated by scripts/generate-settings.mjs --go. DO NOT EDIT.\n\npackage rank\n\n" +
        "const settingsJSON = `" +
        goRawString(
          JSON.stringify({
            numbers: rankNumbers,
            defaultCohort: rank.settings.defaultCohort.default,
            defaultCategories,
            boxPresets,
            verdictThresholds,
            levelOffsets: performerLevels.map(level => level.offset),
            levelDeviation,
          }),
        ) +
        "`\n\nvar slugGroups = [...]struct{ replacement, runes string }{\n" +
        rankSlugRunes() +
        "}\n",
    );
  }
  console.log("Generated settings metadata for " + Object.keys(schemas).join(", "));
}
