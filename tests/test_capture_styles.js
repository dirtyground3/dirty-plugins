"use strict";

// Documentation captures (?docsCapture=1) must keep private media and paths out of screenshots.
// These styles are the last safeguard for public captures, so each one is checked for the
// declaration it relies on. Behavior suites check that the capture classes are applied.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { sourcePath } = require("./plugin_paths");

// [plugin directory, stylesheet, selector, required declaration]
const CAPTURE_RULES = [
  [
    "DirtyPlugins",
    "dirtyPlugins.css",
    '.dirty-plugins-docs-capture #dirty-plugins-panel-extractScenes input[type="text"]',
    "filter: blur(",
  ],
  ["DirtyCaptions", "dirtyCaptions.css", ".dirty-captions-capture video", "visibility: hidden"],
  ["DirtyCaptions", "dirtyCaptions.css", ".dirty-captions-capture img", "visibility: hidden"],
  ["DirtyCaptions", "dirtyCaptions.css", ".dirty-captions-capture .scrubber-wrapper", "visibility: hidden"],
  ["DirtyCaptions", "dirtyCaptions.css", ".dirty-captions-capture .vjs-text-track-display", "visibility: hidden"],
  ["DirtyMultiscreen", "multiscreen.css", ".ms-docs-capture .ms-native-tile video", "filter: blur("],
  ["DirtyMultiscreen", "multiscreen.css", ".ms-docs-capture .ms-native-tile img", "filter: blur("],
  ["DirtyMultiscreen", "multiscreen.css", ".ms-docs-capture .ms-native-tile canvas", "filter: blur("],
  ["DirtyMultiscreen", "multiscreen.css", ".ms-docs-capture .ms-native-tile .vjs-poster", "filter: blur("],
  [
    "DirtyMultiscreen",
    "multiscreen.css",
    ".ms-docs-capture .ms-native-tile .vjs-text-track-display",
    "visibility: hidden",
  ],
  ["DirtyRank", "dirtyRank.css", ".dirty-rank-censored-media img", "visibility: hidden"],
  ["DirtyRank", "dirtyRank.css", ".dirty-rank-censored-media video", "visibility: hidden"],
  ["DirtyRank", "dirtyRank.css", ".dirty-rank-censored-media canvas", "visibility: hidden"],
  ["DirtyRank", "dirtyRank.css", ".dirty-rank-censored-media .dirty-rank-image", "filter: blur("],
  ["DirtyRank", "dirtyRank.css", ".dirty-rank-censored-media .dirty-rank-podium-image", "filter: blur("],
  ["DirtyRank", "dirtyRank.css", ".dirty-rank-censored-media .dirty-rank-table-performer img", "filter: blur("],
];

/** Bodies of every rule, also inside @media, whose selector list names the selector. */
function ruleBodies(styles, selector) {
  const rules = styles.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}@;]+)\{([^{}]*)\}/g);
  return Array.from(rules)
    .filter(([, selectors]) => selectors.split(",").some(part => part.trim() === selector))
    .map(([, , body]) => body);
}

for (const [plugin, stylesheet, selector, declaration] of CAPTURE_RULES) {
  const bodies = ruleBodies(fs.readFileSync(sourcePath(plugin, stylesheet), "utf8"), selector);
  assert(
    bodies.some(body => body.includes(declaration)),
    plugin + ": " + selector + " must use " + declaration,
  );
}
