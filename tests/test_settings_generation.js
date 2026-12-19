"use strict";
// Phase 5: schemas/<pluginId>.settings.json is the one authored definition of selected settings
// metadata; manifests, TypeScript tables and Python constants are generated from it.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const lib = require("../scripts/build-lib.cjs");
const { runtimePath, sourcePath } = require("./plugin_paths");

async function main() {
  const generator = await import("../scripts/generate-settings.mjs");
  const schemas = {};
  for (const plugin of lib.registry) {
    const schema = generator.loadSchema(plugin.id);
    if (schema) schemas[plugin.id] = { plugin, schema };
  }
  assert.deepEqual(Object.keys(schemas).sort(), [
    "dirtyCaptions",
    "dirtyPlugins",
    "dirtyRank",
    "dirtyStats",
    "dirtyTasks",
    "extractScenes",
    "multiscreen",
  ]);

  for (const [id, { plugin, schema }] of Object.entries(schemas)) {
    // Repeated generation is identical and matches what the build wrote.
    const typescript = generator.typescriptModule(id, schema);
    assert.equal(
      generator.typescriptModule(id, generator.loadSchema(id)),
      typescript,
      id + " TypeScript output is deterministic",
    );
    assert.equal(
      fs.readFileSync(path.join(lib.buildRoot, "generated", id + ".settings.ts"), "utf8"),
      typescript,
      id + " generated module is current",
    );
    for (const [file, source] of Object.entries(plugin.generatedFiles || {})) {
      assert.equal(
        fs.readFileSync(runtimePath(plugin.directory, file), "utf8"),
        generator.pythonModule(source, schemas[source].schema),
        id + " staged " + file,
      );
      assert(!fs.existsSync(sourcePath(plugin.directory, file)), file + " is generated, never authored");
    }
    // The source manifest keeps host metadata only; staging carries the generated settings section
    // (none for schemas that only hold constants, such as DirtyTasks' and Stats' tables).
    assert.equal(lib.readManifest(plugin).settings, undefined, id + " source manifest must not repeat its schema");
    const staged = lib.readManifest(plugin, runtimePath(plugin.directory));
    assert.deepEqual(staged.settings || {}, generator.manifestSettings(schema), id + " staged manifest settings");
    const installedDefinition = path.join(runtimePath(plugin.directory), lib.SETTINGS_DEFINITION_FILE);
    if (staged.settings) {
      assert.equal(
        fs.readFileSync(installedDefinition, "utf8"),
        generator.settingsDefinition(id, staged.version, schema),
      );
      const definition = JSON.parse(fs.readFileSync(installedDefinition, "utf8"));
      assert.deepEqual(
        Object.keys(definition.settings),
        Object.keys(staged.settings),
        id + " visible definition fields",
      );
      for (const group of definition.sections)
        assert(
          group.settings.every(name => Object.hasOwn(staged.settings, name)),
          id + " visible section fields",
        );
    } else assert(!fs.existsSync(installedDefinition), id + " has no standard fields");
    assert.deepEqual(
      Object.keys(staged.settings || {}),
      Object.keys(schema.settings).filter(name => !schema.settings[name].hidden),
      id + " setting order",
    );
    // Prose defaults in descriptions cannot drift from the schema.
    for (const [name, setting] of Object.entries(schema.settings)) {
      const text = setting.description;
      const label = id + "." + name;
      const stated = text.match(/Defaults to (-?[0-9.]*[0-9]|true|false)\b/);
      if (stated) assert.equal(String(setting.default), stated[1], label + " description states its default");
      const named = text.match(/(\w+) \(default\)|(-?[0-9.]*[0-9]) is the default/);
      if (named) assert.equal(String(setting.default), named[1] || named[2], label + " description names its default");
      // A toggle already shows whether it is on.
      assert.doesNotMatch(
        text,
        /\b(Enabled|Disabled|On|Off) by default\b/i,
        label + " description restates its toggle",
      );
    }
  }
  for (const plugin of lib.registry) {
    for (const imported of plugin.generatedImports || [])
      assert(schemas[imported], plugin.id + " imports a missing schema " + imported);
  }

  // Validation rejects ambiguous or inconsistent definitions before anything is generated.
  const valid = {
    settings: {
      count: { type: "NUMBER", displayName: "Count", description: "Count.", default: 2, integer: true, min: 1, max: 4 },
    },
  };
  assert.equal(generator.validateSchema("example", valid), valid);
  assert.deepEqual(
    generator.settingsTables(valid).integers,
    ["count"],
    "authored integer requirements reach TypeScript validation",
  );
  // A hidden setting keeps its tables but never reaches the manifest, so the settings page never shows it.
  const hidden = {
    settings: {
      count: { ...valid.settings.count, hidden: true },
      flag: { type: "BOOLEAN", displayName: "Flag", description: "Flag.", default: true },
    },
  };
  assert.equal(generator.validateSchema("example", hidden), hidden);
  assert.deepEqual(Object.keys(generator.manifestSettings(hidden)), ["flag"]);
  assert.deepEqual(generator.settingsTables(hidden).order, ["count", "flag"]);
  assert.deepEqual(generator.settingsTables(hidden).limits, { count: { min: 1, max: 4 } });
  const { default: _default, ...optionalCount } = valid.settings.count;
  const optional = { settings: { count: { ...optionalCount, placeholder: "Automatic" } } };
  assert.equal(generator.validateSchema("example", optional), optional);
  assert.deepEqual(generator.settingsTables(optional).placeholders, { count: "Automatic" });
  assert.deepEqual(generator.settingsTables(optional).defaults, {}, "an empty number has no default");
  assert.match(
    generator.typescriptModule("example", optional),
    /export const placeholders = \{\n {2}"count": "Automatic"/,
  );
  const grouped = {
    settings: {
      mode: {
        type: "STRING",
        displayName: "Mode",
        description: "Mode.",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
      },
      extra: {
        type: "BOOLEAN",
        displayName: "Extra",
        description: "Extra.",
        disabledWhen: { setting: "mode", value: "b" },
      },
    },
    sections: [
      { title: "Mode", description: "Choose.", settings: ["mode"] },
      { title: "More", settings: ["extra"] },
    ],
  };
  assert.equal(generator.validateSchema("example", grouped), grouped);
  const described = {
    settings: {
      mode: {
        type: "STRING",
        displayName: "Mode",
        description: "Mode.",
        default: "a",
        options: [
          { value: "a", label: "A", description: "What A does." },
          { value: "b", label: "B" },
        ],
      },
    },
  };
  assert.equal(generator.validateSchema("example", described), described, "an option may describe itself");
  assert.deepEqual(generator.settingsTables(grouped).disabledWhen, { extra: { setting: "mode", value: "b" } });
  assert.match(generator.typescriptModule("example", grouped), /export const sections = \[/);
  assert.throws(
    () =>
      generator.validateSchema("example", {
        ...grouped,
        settings: {
          ...grouped.settings,
          extra: { ...grouped.settings.extra, disabledWhen: { setting: "mode", value: "c" } },
        },
      }),
    /disabledWhen must name another setting and one of its option values/,
  );
  assert.throws(
    () => generator.validateSchema("example", { ...grouped, sections: [...grouped.sections].reverse() }),
    /in schema order/,
  );
  const invalid = [
    [{ settings: {}, constants: null }, /example\.settings\.json: constants must be an object/],
    [{ settings: { broken: null } }, /example\.settings\.json: broken must be an object/],
    [{ settings: { broken: [] } }, /broken must be an object/],
    [{ settings: { broken: 3 } }, /broken must be an object/],
    ...[
      null,
      [],
      "bad",
      { value: "a", label: "" },
      { value: Infinity, label: "Bad" },
      { value: "a", label: "A", description: " " },
      { value: "a", label: "A", hint: "Unknown key." },
    ].map(option => [
      { settings: { mode: { type: "STRING", displayName: "Mode", description: "Mode.", options: [option] } } },
      /example\.settings\.json: mode options must be a list/,
    ]),
    [{ settings: {}, extra: true }, /unknown key extra/],
    [{ ...valid, sections: [{ title: "Size", settings: [] }] }, /sections must be a list/],
    [{ ...valid, sections: [{ title: "", settings: ["count"] }] }, /sections must be a list/],
    [{ ...valid, sections: [{ title: "Size", settings: ["count", "count"] }] }, /every setting once, in schema order/],
    [{ ...valid, sections: [{ title: "Size", settings: ["other"] }] }, /every setting once, in schema order/],
    [
      { settings: { count: { ...valid.settings.count, disabledWhen: { setting: "count", value: 2 } } } },
      /disabledWhen must name another setting/,
    ],
    [
      {
        settings: {
          flag: { type: "BOOLEAN", displayName: "Flag", description: "Flag." },
          count: { ...valid.settings.count, disabledWhen: { setting: "flag", value: "yes" } },
        },
      },
      /or a boolean/,
    ],
    [{ settings: { count: { ...valid.settings.count, default: 5 } } }, /outside min\/max/],
    [{ settings: { count: { ...valid.settings.count, placeholder: "Automatic" } } }, /replaces a number's default/],
    [{ settings: { count: { ...valid.settings.count, placeholder: " " } } }, /placeholder must be text/],
    [
      { settings: { flag: { type: "BOOLEAN", displayName: "Flag", description: "Flag.", placeholder: "Off" } } },
      /placeholder needs a number or text field/,
    ],
    [{ settings: { count: { ...valid.settings.count, default: 1.5 } } }, /whole number/],
    [{ settings: { count: { ...valid.settings.count, hidden: false } } }, /hidden must be true or absent/],
    [{ settings: { count: { ...valid.settings.count, min: 5 } } }, /min exceeds max/],
    [
      { settings: { flag: { type: "BOOLEAN", displayName: "Flag", description: "Flag.", default: true, max: 1 } } },
      /without type NUMBER/,
    ],
    [
      { settings: { flag: { type: "BOOLEAN", displayName: "Flag", description: "Flag.", default: "yes" } } },
      /must be a boolean/,
    ],
    [
      {
        settings: {
          mode: {
            type: "STRING",
            displayName: "Mode",
            description: "Mode.",
            default: "c",
            options: [{ value: "a", label: "A" }],
          },
        },
      },
      /not one of its options/,
    ],
    [
      {
        settings: {
          mode: {
            type: "STRING",
            displayName: "Mode",
            description: "Mode.",
            options: [
              { value: "a", label: "A" },
              { value: "a", label: "B" },
            ],
          },
        },
      },
      /duplicate option/,
    ],
    [{ settings: { mode: { type: "STRING", displayName: "", description: "Mode." } } }, /needs displayName/],
    [{ settings: { mode: { type: "TEXT", displayName: "Mode", description: "Mode." } } }, /needs a type/],
  ];
  for (const [schema, message] of invalid) assert.throws(() => generator.validateSchema("example", schema), message);

  // Python keeps its representations: real-valued settings stay floats, whole ones ints.
  const python = generator.pythonModule("example", {
    settings: {
      rating: { type: "NUMBER", displayName: "Rating", description: "Rating.", default: 1000, min: -5, max: 100000 },
      count: valid.settings.count,
      flag: { type: "BOOLEAN", displayName: "Flag", description: "Flag.", default: false },
      list: { type: "STRING", displayName: "List", description: "List.", default: ["A"] },
    },
    constants: { table: { a: 1, b: 1.8, c: null } },
  });
  assert.match(python, /"rating": 1000\.0,/);
  assert.match(python, /"rating": \{"min": -5\.0, "max": 100000\.0\},/);
  assert.match(python, /"count": 2,/);
  assert.match(python, /"flag": False,/);
  assert.match(python, /"list": \["A"\],/);
  assert.match(python, /"table": \{"a": 1, "b": 1\.8, "c": None\},/);
  console.log(
    "Settings schemas: deterministic TS/Python/manifest generation, staged parity, validation and stated defaults passed",
  );
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
