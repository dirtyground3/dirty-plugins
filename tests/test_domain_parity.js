"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { domainAlgorithms } = require("./domain_fixtures");
const { requireSource } = require("./plugin_paths");
const fixture = JSON.parse(fs.readFileSync("tests/fixtures/domain-parity.json", "utf8"));
const { rank, encoding } = domainAlgorithms();
const { extrasProblem } = requireSource("DirtyTasks", "src/encoding/domain/extras.ts");
const plain = value => JSON.parse(JSON.stringify(value));
for (const example of fixture.rank) {
  const normalized = plain(rank.settingsFromConfiguration(example.input));
  // Box filters are the browser's; the backend keeps each box's ID, name and switch.
  for (const box of normalized.genderBoxes) {
    assert(box.filter, example.name + " box filter");
    delete box.filter;
  }
  const actual = Object.fromEntries(Object.keys(example.expected).map(key => [key, normalized[key]]));
  assert.deepEqual(actual, example.expected, example.name);
}
for (const example of fixture.rankVerdicts) {
  example.probabilities.forEach((expected, index) => {
    const actual = rank.verdictProbability(example.difference, index - 3, example.thresholds);
    assert(Math.abs(actual - expected) < 1e-12, "verdict " + (index - 3) + " at " + example.difference);
  });
}
for (const example of fixture.encoding) {
  const size = encoding.outputSize(example.width, example.height, example.rule);
  assert.deepEqual(plain(size), example.expected.size, example.name);
  const bitrate = encoding.targetMbps(example.rule, ...size, example.fps, example.sourceBitrate);
  assert(Math.abs(bitrate - example.expected.mbps) < 0.000001, example.name + " bitrate");
}
for (const example of fixture.encodingExtras) {
  assert.equal(extrasProblem(example), example.error, JSON.stringify(example));
}
for (const example of fixture.presets) {
  assert.equal(encoding.visualPreset(example.vmaf), example.preset);
  assert.equal(encoding.CRF[example.codec][example.preset], example.crf);
}
console.log(
  "Shared Rank defaults/legacy/boundaries/verdicts and Encoding resize/bitrate/preset fixtures passed in JavaScript",
);
