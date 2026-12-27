// Rewrites Stash's own colours as DirtyUI tokens: node plugins/DirtyUI/generate-colors.mjs [stash-url]
//
// Stash loads a plugin's CSS after its own, so repeating Stash's rules with other colours recolours it
// without stronger selectors. Every paint declaration is repeated, also the ones without a mapped colour:
// a rule left out would lose to an earlier one that is repeated here.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUTPUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "stash-colors.css");

/** Rules that keep Stash's colours: the player, calendar, flags, image filter sliders and unused Bootstrap parts.
 * A colour for selected text would be worked out for every element of a page, which shows when it is large. */
const SKIPPED =
  /\.(vjs|video-js|fi-|fi\b|flag-icon|react-datepicker|slick|fa-|svg-inline|carousel|jumbotron|list-group|navbar-light|alert-|table-(primary|secondary|success|info|warning|danger|light)|(contrast|saturation|brightness|hue-rotate|white-balance|red|green|blue|gamma|warmth|rotate|scale|blur|aspect-ratio)-slider|rating-(banner|\d))|@page|::selection/;
/** Text drawn on pictures stays white. */
const ON_PICTURES = /wall-item|GalleryWallCard|scrubber|text-white|Lightbox|scene-specs|studio-overlay/;
/** Bootstrap's white fields and menus, which Stash darkens only in some places. */
const FIELDS = /form-control|custom-select|custom-file|input-group-text|custom-control-label/;

// Stash's colour -> token, per role. Anything missing keeps its value and is listed after a run.
const SURFACES = {
  "#202b33": "bg",
  "#192127": "sunken",
  "#10161a4d": "field",
  "#30404d": "panel",
  "#334350": "panel",
  "#2a3844": "sunken",
  "#2a3843": "sunken",
  "#26333d": "sunken",
  "#28343c": "raised",
  "#2c3b47": "stripe",
  "#5c708026": "stripe",
  "#2d3942": "hover",
  "#8a9ba81a": "hover",
  "#8a9ba826": "hover",
  "#8a9ba84d": "pressed",
  "#394b59": "raised",
  "#495b68": "raised",
  "#414c53": "raised",
  "#3d505c4d": "stripe",
  "#3d505c": "raised-hover",
  "#2a3742": "raised-hover",
  "#25313a": "raised-hover",
  "#137cbd": "accent",
  "#007bff": "accent",
  "#10659a": "accent-hover",
  "#0e5e8f": "accent-hover",
  "#8fcdf4": "accent-hover",
  "#137cbd80": "accent-soft",
  "#73859f80": "pressed",
  "#bfccd6": "chip",
  "#0000001a": "stripe",
  "#00000040": "pressed",
  "#80878bcc": "faint",
};
const TEXTS = {
  "#f5f8fa": "text",
  "#d7d9db": "text",
  "#1b242a": "text",
  "#bfccd6": "muted",
  "#868791": "muted",
  "#d3d0d0": "muted",
  "#394b59": "muted",
  "#fff9": "muted",
  "#ffffffbf": "muted",
  "#6c757d": "faint",
  "#888": "faint",
  "#bfccd680": "faint",
  "#ffffff40": "faint",
  "#48aff0": "link",
  "#137cbd": "link",
  "#0c4e77": "link-hover",
  "#202b33": "on-chip",
  "#182026": "on-chip",
  "#db3737": "danger",
  "#a71e1e": "danger",
  "#0f9960": "success",
  "#085334": "success",
  "#d9822b": "warning",
  "#9c5c1c": "warning",
};
const LINES = {
  "#394b59": "line",
  "#dee2e6": "line",
  "#e9ecef": "line",
  "#ced4da": "line",
  "#adb5bd": "line",
  "#414c53": "line",
  "#181513": "line",
  "#000101": "line",
  "rgba(0,0,0,.1)": "line",
  "rgba(0,0,0,.125)": "line",
  "rgba(0,0,0,.13)": "line",
  "rgba(0,0,0,.15)": "line",
  "rgba(0,0,0,.2)": "line",
  "rgba(16,22,26,.3)": "line",
  "rgba(16,22,26,.4)": "line",
  "#10161a4d": "line",
  "#202b33": "bg",
  "#192127": "sunken",
  "#25313a": "raised-hover",
  "#202a32": "raised-hover",
  "#137cbd": "accent",
  "#007bff": "accent",
  "#60b9ef": "accent",
  "#48aff0": "link",
  "#0e5e8f": "accent-hover",
  "#0d5683": "accent-hover",
  "#f5f8fa": "muted",
};
const SHADOWS = {
  "#10161a66": "line",
  "#10161a4d": "line",
  "#137cbd": "accent",
  "#007bff": "accent",
  "#137cbd40": "accent-soft",
  "#137cbd4d": "accent-soft",
  "#137cbd80": "accent-soft",
  "#3690c780": "accent-soft",
  "#57667280": "accent-soft",
  "#394b5980": "accent-soft",
};
const COLOR = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi;
const token = name => "var(--dui-" + name + ")";

/** Splits at `separator` outside parentheses and strings. */
function split(text, separator) {
  const parts = [];
  let depth = 0,
    quote = "",
    start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === separator && !depth) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  return [...parts, text.slice(start)].map(part => part.trim()).filter(Boolean);
}

/** The top-level blocks of a minified stylesheet as [prelude, body]. */
function* blocks(css) {
  let index = 0;
  for (;;) {
    const open = css.indexOf("{", index);
    if (open < 0) return;
    let depth = 1,
      end = open + 1;
    while (end < css.length && depth) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}") depth--;
      end++;
    }
    yield [split(css.slice(index, open), ";").pop() ?? "", css.slice(open + 1, end - 1)];
    index = end;
  }
}

const unmapped = new Map();

/** Replaces a value's colours through a role's table; `context` picks between colours Stash uses twice. */
function recolor(value, table, selector, fill) {
  return value.replace(COLOR, match => {
    const color = match.toLowerCase().replace(/\s+/g, "");
    if (table === TEXTS && /^#(fff|f5f8fa)$/.test(color) && ON_PICTURES.test(selector)) return match;
    if (table === TEXTS && color === "#fff") {
      if (fill === "accent" || fill === "accent-hover") return token("on-accent");
      if (!fill || /^(raised|panel|bg|hover|sunken|pressed)/.test(fill)) return token("text");
      return match;
    }
    // A switch's knob and a checkbox's tick sit on the accent.
    if (table === SURFACES && color === "#fff" && /custom-control-label:after/.test(selector))
      return token("on-accent");
    if (FIELDS.test(selector)) {
      if (table === SURFACES && (color === "#fff" || color === "#e9ecef")) return token("field");
      if (table === TEXTS && (color === "#495057" || color === "#212529")) return token("text");
    }
    // A button's border is its own fill, not a line around it.
    if (table === LINES && fill && SURFACES[color] === fill) return token(fill);
    if (table[color]) return token(table[color]);
    if (table === LINES && color === "#000" && !/tooltip|popover/.test(selector)) return token("line");
    const role = { surface: SURFACES, text: TEXTS, line: LINES, shadow: SHADOWS };
    const name = Object.keys(role).find(key => role[key] === table) + " " + color;
    unmapped.set(name, [...(unmapped.get(name) ?? []), selector.slice(0, 60)]);
    return match;
  });
}

/** One paint declaration without the parts that are not colours, such as a border's width. */
function paint(name, value, selector, fill) {
  const important = /!\s*important$/i.test(value) ? "!important" : "";
  const plain = value.replace(/\s*!\s*important$/i, "");
  const set = (property, table) => [[property, recolor(plain, table, selector, fill) + important]];
  if (/^(color|fill|caret-color)$/.test(name)) return set(name, TEXTS);
  if (name === "background-color") return set(name, SURFACES);
  if (name === "background-image") return /url\(/.test(plain) ? [] : set(name, SURFACES);
  if (name === "background") {
    if (/gradient\(/.test(plain)) return set("background-image", SURFACES);
    const color = plain.match(COLOR)?.[0] ?? (/\b(inherit|unset)\b/.exec(plain)?.[0] || "transparent");
    return [["background-color", recolor(color, SURFACES, selector, fill) + important]];
  }
  if (name === "box-shadow") return set(name, SHADOWS);
  const border = /^(border(?:-(?:top|right|bottom|left))?|outline)(-color)?$/.exec(name);
  if (!border) return [];
  if (border[2]) return set(name, LINES);
  const color = plain.match(COLOR)?.[0] ?? /\b(transparent|currentcolor|inherit|unset)\b/i.exec(plain)?.[0];
  // Without a colour the shorthand resets it to the text's; "none" and 0 draw nothing.
  if (!color && /\b(none|0|0px)\b/.test(plain)) return [];
  return [[border[1] + "-color", recolor(color ?? "currentcolor", LINES, selector, fill) + important]];
}

function layer(css) {
  let output = "";
  for (const [prelude, body] of blocks(css)) {
    if (/^@(media|supports)/.test(prelude)) {
      const inner = layer(body);
      if (inner) output += prelude + "{\n" + inner + "}\n";
      continue;
    }
    if (prelude.startsWith("@")) continue;
    // A list keeps its other selectors when only some of them are skipped.
    const selector = split(prelude, ",").filter(item => !SKIPPED.test(item));
    if (!selector.length) continue;
    const declarations = split(body, ";").map(item => {
      const colon = item.indexOf(":");
      return [item.slice(0, colon).trim().toLowerCase(), item.slice(colon + 1).trim()];
    });
    const background = declarations.find(([name]) => name === "background-color" || name === "background")?.[1];
    const fill = SURFACES[background?.match(COLOR)?.[0].toLowerCase()] ?? (background?.match(COLOR) ? "other" : "");
    const painted = declarations.flatMap(([name, value]) => paint(name, value, prelude, fill));
    if (painted.length)
      output += selector.join(",") + "{" + painted.map(([name, value]) => name + ":" + value).join(";") + "}\n";
  }
  return output;
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(url + " answered " + response.status);
  return response.text();
}

const base = (process.argv[2] ?? "http://localhost:9999").replace(/\/$/, "");
const page = await download(base + "/");
const asset = /assets\/index-[\w-]+\.css/.exec(page)?.[0];
if (!asset) throw new Error("No Stash stylesheet at " + base);
const [stylesheet, version] = await Promise.all([
  download(base + "/" + asset),
  fetch(base + "/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: "{ version { version } }" }),
  })
    .then(response => response.json())
    .then(result => result.data.version.version),
]);
const rules = layer(stylesheet.replace(/\/\*[\s\S]*?\*\//g, ""));
fs.writeFileSync(
  OUTPUT,
  `/* Generated from Stash ${version} by generate-colors.mjs; do not edit. Stash is licensed under AGPL-3.0. */\n` +
    // The gate weighs nothing, so each rule keeps the weight it has in Stash's own stylesheet.
    ':where(:root:not([data-dui~="pageColors:stash"])) {\n' +
    rules +
    "}\n",
);
console.log(`${rules.split("\n").length - 1} rules, ${rules.length} bytes from Stash ${version}`);
for (const [name, selectors] of [...unmapped].sort((a, b) => b[1].length - a[1].length))
  console.log(name.padEnd(34), String(selectors.length).padStart(3), selectors.slice(0, 2).join(" | "));
