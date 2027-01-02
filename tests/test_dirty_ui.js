"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const paths = require("./plugin_paths");
const { sourcePath } = paths;
const schema = require("../schemas/dirtyUI.settings.json");
const stashLook = require("./fixtures/dirty-ui-stash-look.json");
const suite = require("../schemas/dirtyPlugins.settings.json");

const React = {
  Fragment: "fragment",
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
  isValidElement: node => Boolean(node?.type),
  cloneElement: (node, props) => ({ ...node, props: { ...node.props, ...props } }),
  useState: initial => [initial, () => {}],
  useEffect: run => void run(),
  useRef: current => ({ current }),
};
/** The tests start from Stash's own look, whatever look a new user gets. */
const shipped = Object.fromEntries(Object.entries(schema.settings).map(([name, setting]) => [name, setting.default]));
const GENERATED = "@generated/dirtyUI.settings";
const runSource = (plugin, entry, globals, { external = [], modules, defaults = { ...shipped, ...stashLook } } = {}) =>
  paths.runSource(plugin, entry, globals, {
    external: [GENERATED, ...external],
    modules: { [GENERATED]: { defaults }, ...modules },
  });
const settled = () => new Promise(resolve => setImmediate(resolve));

/** Runs DirtyUI's setup in a page that has `kept` in its local storage; `ready` is the hub's theme answer. */
function start({
  kept = {},
  ready = new Promise(() => {}),
  storage,
  settings = new Promise(() => {}),
  rows = [],
  theme = "classic",
  location = { pathname: "/", search: "" },
} = {}) {
  const classes = new Set();
  const styles = [];
  const added = [];
  const numbers = {};
  const values = new Map(Object.entries(kept));
  const patches = {};
  const panels = {};
  const listeners = [];
  const events = {};
  const patch = kind => (component, change) => {
    assert.equal(patches[component], undefined);
    patches[component] = { kind, change };
  };
  const PluginApi = {
    React,
    libraries: {
      ReactRouterDOM: { Link: "link", useLocation: () => location },
      Intl: { useIntl: () => ({ locale: "en-GB", formatMessage: ({ id }) => id }) },
      Bootstrap: { Overlay: { defaultProps: { placement: "top" } }, OverlayTrigger: {} },
    },
    GQL: { useConfigurationQuery: () => ({}), usePerformerUpdateMutation: () => [async () => {}] },
    patch: { before: patch("before"), after: patch("after") },
  };
  const DirtyPlugins = {
    ui: {},
    react: { NavIcon: "suite-icon" },
    registerPlugin: (id, setup) => setup(),
    registerSettingsPanel: (id, component) => (panels[id] = component),
    getPluginSettings: async () => settings,
    theme: {
      currentKey: theme,
      normalizeKey: key => (key === "paper" || key === "candy" ? key : "classic"),
      ready,
      subscribe: listener => listeners.push(listener),
    },
  };
  const localStorage = storage || {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const document = {
    querySelectorAll: () => rows.map(offsetWidth => ({ offsetWidth })),
    addEventListener: (name, listener) => (events[name] = listener),
    removeEventListener: name => delete events[name],
    createElement: () => ({ textContent: "", isConnected: false }),
    head: {
      append(style) {
        style.isConnected = true;
        styles.push(style);
      },
    },
    body: { append: part => added.push(part) },
    documentElement: {
      dataset: {},
      style: { setProperty: (name, value) => (numbers[name] = value) },
      classList: {
        add: name => classes.add(name),
        get value() {
          return [...classes].join(" ");
        },
      },
    },
  };
  const timers = [];
  const setTimeout = run => timers.push(run);
  const clearTimeout = id => delete timers[id - 1];
  const addEventListener = () => {};
  const window = { PluginApi, DirtyPlugins, document, localStorage, setTimeout, clearTimeout, addEventListener };
  runSource("DirtyUI", "src/index.tsx", { window, document, localStorage });
  /** The settings the page shows, as its styles read them. */
  const shown = () => Object.fromEntries(document.documentElement.dataset.dui.split(" ").map(pair => pair.split(":")));
  const { Bootstrap } = PluginApi.libraries;
  return { classes, values, patches, panels, listeners, shown, styles, added, numbers, events, timers, Bootstrap };
}

test("labels and small windows open where the window has room for them", () => {
  const { Overlay, OverlayTrigger } = start().Bootstrap;
  assert.deepEqual({ ...Overlay.defaultProps }, { placement: "top", flip: true });
  assert.deepEqual({ ...OverlayTrigger.defaultProps }, { flip: true });
});

/** The text a small component tree would show. */
function text(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node !== "object") return String(node);
  return text(typeof node.type === "function" ? node.type(node.props) : node.props.children);
}

test("DirtyUI adds to Stash's parts and keeps what they show", () => {
  // The fake API has no patch.instead, so replacing a part of Stash fails here.
  const { patches } = start();
  const stashItems = "Stash's own buttons";
  const [header] = patches["MainNavBar.UtilityItems"].change({ children: stashItems, other: 1 });
  assert.equal(header.other, 1);
  assert.equal(header.children.props.children.at(-1), stashItems);
  for (const part of ["SceneCard.Details", "PerformerCard.Details", "SettingsInterfacePanel"]) {
    const own = { type: "div", props: { children: "Stash's own " + part } };
    assert.equal(patches[part].kind, "after");
    assert(patches[part].change({}, {}, own).props.children.includes(own), part + " keeps Stash's result");
  }
});

test("cards name the performers and add only the chosen texts", () => {
  const scene = {
    performers: [
      { id: "1", name: "Ada" },
      { id: "2", name: "Bruno" },
    ],
    studio: { name: "North" },
    date: "2026-02-13",
    play_count: 1,
    files: [{ frame_rate: 29.97002997, bit_rate: 6900000, video_codec: "h264" }],
  };
  const performer = {
    country: "IT",
    birthdate: "1990-05-04",
    height_cm: 170,
    career_start: "2016-01-01",
    alias_list: [],
  };
  const card = (page, part, props) => text(page.patches[part].change(props, {}, null));
  assert.equal(card(start(), "SceneCard.Details", { scene }), "Ada, Bruno");
  assert.equal(card(start(), "PerformerCard.Details", { performer }), "");

  const chosen = {
    scenePerformers: false,
    sceneStudioName: true,
    scenePlays: true,
    sceneCodec: true,
    sceneFrameRate: true,
    sceneBitRate: true,
    sceneDirector: true,
    performerCountry: true,
    performerHeight: true,
    performerCareer: true,
    performerAliases: true,
    performerBirthdate: "year",
    sceneDate: "year",
  };
  const page = start({ kept: { dirtyUIDisplay: JSON.stringify(chosen) } });
  assert.equal(card(page, "SceneCard.Details", { scene }), "North · 1 play · H264 · 29.97 fps · 6.9 Mbps2026");
  assert.equal(card(page, "PerformerCard.Details", { performer }), "Italy · 1990 · 170 cm · 2016–");
  // A whole date is Stash's own text on a scene card, and DirtyUI's on a performer card.
  const whole = { ...chosen, performerBirthdate: "full", sceneDate: "full" };
  const other = start({ kept: { dirtyUIDisplay: JSON.stringify(whole) } });
  assert.equal(card(other, "SceneCard.Details", { scene }), "North · 1 play · H264 · 29.97 fps · 6.9 Mbps");
  assert.match(card(other, "PerformerCard.Details", { performer }), /1990-05-04/);
  // Some pages hand a card fewer fields.
  assert.equal(card(page, "SceneCard.Details", { scene: { id: "3" } }), "");
  assert.equal(card(page, "PerformerCard.Details", {}), "");
});

test("a page shows this browser's last settings, then the stored ones", async () => {
  const kept = { dirtyUIDisplay: JSON.stringify({ sceneTags: false, menuStyle: "icons" }) };
  // A value of the wrong type counts as missing.
  const settings = {
    menuStyle: "names",
    sceneTitleLines: "3",
    sceneTitle: "no",
    sceneDate: false,
    cardGap: 24,
    cardRowGap: 6,
  };
  const page = start({ kept, settings: Promise.resolve(settings) });
  assert.deepEqual([page.shown().sceneTags, page.shown().menuStyle], ["false", "icons"]);
  await settled();
  const { sceneTags, menuStyle, sceneTitle, sceneDate } = page.shown();
  assert.deepEqual([sceneTags, menuStyle, sceneTitle, sceneDate], ["true", "names", "true", "full"]);
  assert.deepEqual(
    [page.numbers["--dui-sceneTitleLines"], page.numbers["--dui-cardGap"], page.numbers["--dui-cardRowGap"]],
    ["2", "24", "6"],
  );
  assert.equal(JSON.parse(page.values.get("dirtyUIDisplay")).menuStyle, "names");
  // Every setting is there for the styles but free text, which other code reads.
  assert.deepEqual(
    [...Object.keys(page.shown()), ...Object.keys(page.numbers).map(name => name.slice(6))].sort(),
    [
      ...["sceneRatingBy", "performerRatingBy", "filterTools"],
      ...Object.keys(schema.settings).filter(name => !/(Hidden|Order|Layout|RatingField|OwnLook)$/.test(name)),
    ].sort(),
  );
});

test("a card's width makes room for the chosen space, and a card without one keeps its own", () => {
  const width = (cardGap, props) => {
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify({ cardGap }) } });
    return { ...page.patches.GridCard.change(props)[0] };
  };
  assert.deepEqual(width(10, { width: 300, title: "A" }), { width: 300, title: "A" });
  assert.equal(width(30, { width: 300 }).width, 280);
  assert.equal(width(0, { width: 300 }).width, 310);
  assert.deepEqual(width(30, { title: "A" }), { title: "A" });
});

test("a card in the user's own arrangement keeps Stash's picture and labels and moves only the texts", () => {
  const chosen = {
    sceneText: "own",
    sceneLayout: "bottom-left sceneTitle\nbelow sceneDate sceneCounts",
    sceneStudio: false,
    performerText: "below",
  };
  const page = start({ kept: { dirtyUIDisplay: JSON.stringify(chosen) } });
  const scene = { date: "2026-02-13", rating100: 80, studio: { id: "4", name: "North" }, files: [{ duration: 3725 }] };
  const props = {
    className: "scene-card zoom-1",
    title: "Echo",
    url: "/scenes/1",
    image: { type: "image", props: { scene } },
    overlays: { type: "div", props: { children: "Stash's labels" } },
    popovers: "7 tags",
    details: "Stash's details",
  };
  const [card] = page.patches.GridCard.change(props);
  assert.equal(card.image, props.image);
  assert(card.overlays.props.children.includes(props.overlays));
  assert.match(card.className, /^scene-card zoom-1 dui-own$/);
  assert.deepEqual([card.popovers, card.title], [undefined, ""]);
  // The rating and the duration were given no place, so they are where Stash has them.
  assert.equal(text(card.overlays), "Stash's labelsrating: 41:02:05Echo");
  // What other plugins put beside Stash's details is in those, so they stay on the card.
  assert.equal(text(card.details), "2026-02-137 tagsStash's details");
  // Other cards, and a scene card outside this choice, stay as they were.
  const performer = { className: "performer-card", image: { props: { performer: {} } }, title: "Ada" };
  assert.equal(page.patches.GridCard.change(performer)[0], performer);
  assert.equal(start().patches.GridCard.change(props)[0], props);
});

/** The width of a card for which Stash gives 290 pixels: five of them fill a row of 1500. */
const cardWidthOf = (settings, className, rows, given = 290) => {
  const page = start({ kept: { dirtyUIDisplay: JSON.stringify(settings) }, rows });
  return page.patches.GridCard.change({ width: given, className })[0].width;
};
// The first row on the page is not theirs.
const CARD_ROWS = [777, 1530];

test("scenes and performers fill their row with the chosen number of columns", () => {
  const width = (settings, className, rows = CARD_ROWS, given) => cardWidthOf(settings, className, rows, given);
  assert.equal(width({ sceneColumns: "3", cardGap: 0 }, "scene-card zoom-1"), 500);
  assert.equal(width({ sceneColumns: "10", cardGap: 10 }, "scene-card zoom-3"), 140);
  assert.equal(width({ performerColumns: "4", cardGap: 0 }, "performer-card"), 375);
  // Each kind has its own number, and Stash's cards are 10 pixels apart.
  assert.equal(width({ sceneColumns: "3", cardGap: 10 }, "performer-card"), 290);
  assert.equal(width({ sceneColumns: "3", performerColumns: "3", cardGap: 10 }, "tag-card"), 290);
  assert.equal(width({ sceneColumns: "stash", cardGap: 10 }, "scene-card"), 290);
  // A narrow window shows fewer, but at least one.
  assert.equal(width({ sceneColumns: "12", cardGap: 0 }, "scene-card", [930], 290), 900 / 7);
  assert.equal(width({ sceneColumns: "12", cardGap: 0 }, "scene-card", [130], 90), 100);
  // Stash does not notice small changes of a row; the cards that are drawn again then stay like the others.
  assert.equal(width({ sceneColumns: "3", cardGap: 0 }, "scene-card", [777, 1515]), 500);
  // Without a row that fits, the cards are as Stash made them.
  assert.equal(width({ sceneColumns: "3", cardGap: 10 }, "scene-card", [777]), 290);
});

test("each scale tells ratings apart and counts that show nothing take no room", () => {
  const { ratingColour } = runSource("DirtyUI", "src/rating.ts", {});
  for (const { value } of schema.settings.cardRatingColor.options.filter(option => option.value !== "theme")) {
    const seen = [0, 30, 65, 78, 85, 90, 95, 100].map(rating => ratingColour(rating, value).join());
    assert.equal(new Set(seen).size, seen.length, value);
    assert(ratingColour(130, value).every(channel => channel >= 0 && channel <= 255));
  }
  const areas = (settings, scene) => {
    const stored = { sceneText: "own", sceneLayout: "below sceneCounts", sceneTitle: false, ...settings };
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify(stored) } });
    const image = { props: { scene: { tags: [{}], ...scene } } };
    const found = [];
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      if (typeof node.type === "function") return visit(node.type(node.props));
      if (node.props["data-area"] === "below") found.push(node.props.className);
      visit(node.props.children);
    };
    visit(page.patches.GridCard.change({ className: "scene-card", image, popovers: "counts" })[0].details);
    return found[0].includes("dui-area-filled");
  };
  assert.equal(areas({}), true);
  assert.equal(areas({ sceneTags: false }), false);
  assert.equal(areas({ sceneTags: false }, { o_counter: 2 }), true);
  assert.equal(areas({ sceneTags: false }, { o_counter: 0 }), false);
});

test("a favourite's icon can be left out, and its card is still marked", () => {
  const card = (settings, performer) => {
    const stored = { performerText: "own", performerLayout: "below performerFavorite", ...settings };
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify(stored) } });
    const parts = [];
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      if (node.props["data-part"]) return parts.push(node.props["data-part"]);
      visit(typeof node.type === "function" ? node.type(node.props) : node.props.children);
    };
    const props = { className: "performer-card", image: { props: { performer } } };
    const { className, details } = page.patches.GridCard.change(props)[0];
    visit(details);
    return [parts.includes("performerFavorite"), className.includes("dui-favorite-card")];
  };
  assert.deepEqual(card({}, { favorite: true }), [true, true]);
  assert.deepEqual(card({}, { favorite: false }), [true, false]);
  assert.deepEqual(card({ cardFavoriteIcon: "none" }, { favorite: true }), [false, true]);
});

test("a tag without a picture of its own is told from one that has one", () => {
  const { patches } = start();
  const classOf = (className, image_path) =>
    patches.GridCard.change({ className, image: { props: { tag: { image_path } } } })[0].className;
  assert.match(classOf("tag-card zoom-1", "http://stash/tag/1/image?t=1&default=true"), /\bdui-bare-tag\b/);
  assert.doesNotMatch(classOf("tag-card zoom-1", "http://stash/tag/1/image?t=1"), /dui-bare-tag/);
  assert.doesNotMatch(classOf("studio-card", "http://stash/studio/1/image?default=true"), /dui-bare-tag/);
});

/** The ready looks with the defaults a new user gets. */
function looks() {
  const { displayFrom } = runSource("DirtyUI", "src/settings.ts", {}, { defaults: shipped });
  return { displayFrom, ...runSource("DirtyUI", "src/looks.ts", {}, { defaults: shipped }) };
}

test("each ready look is one the cards can have, and is known again", () => {
  const { LOOKS, LOOK_NAMES, lookOf, pickLook, displayFrom } = looks();
  const { readLayout, writeLayout } = runSource("DirtyUI", "src/layout.ts", {});
  const { cardStates, writeHover } = runSource("DirtyUI", "src/states.ts", {}, { defaults: shipped });
  const plain = displayFrom(null);
  assert.equal(lookOf(plain).id, "clean");
  for (const look of LOOKS) {
    for (const name of Object.keys(look.values)) assert(LOOK_NAMES.includes(name), look.id + " sets " + name);
    const picked = pickLook(plain, look);
    // Read as stored settings nothing is corrected, so every value is one its setting can have.
    assert.deepEqual({ ...displayFrom(picked) }, { ...picked }, look.id);
    assert.equal(lookOf(picked).id, look.id);
    for (const kind of ["scene", "performer"]) {
      const places = picked[kind + "Layout"];
      if (picked[kind + "Text"] !== "own") continue;
      // Every part is where the look has it; those it does not name follow in the places they have in Stash.
      const written = writeLayout(readLayout(kind, places)).split("\n");
      for (const line of places.split("\n"))
        assert(
          written.some(place => (place + " ").startsWith(line + " ")),
          look.id + ": " + line,
        );
      const { normal, hover } = cardStates(kind, picked);
      if (picked[kind + "HoverLayout"])
        assert.equal(writeHover(kind, hover, normal.layout), picked[kind + "HoverLayout"], look.id);
    }
  }
  const stash = pickLook(plain, LOOKS.at(-1));
  // Stash's cards stay where they are when pointed at. The others are only read with choices this look does not make.
  const apart = ["cardHover", "cardTitleCustom", "performerShapeHeight", "performerShapeCorners"];
  for (const [name, value] of Object.entries(stashLook))
    if (LOOK_NAMES.includes(name) && !apart.includes(name)) assert.equal(stash[name], value, name);
});

test("whatever text is stored as a card's arrangement, every part has one place and saving keeps it", () => {
  const { AREAS, isSide, readLayout, startLayout, writeLayout } = runSource("DirtyUI", "src/layout.ts", {});
  // Node has no fuzzing of its own. FUZZ_SEED=<number> tries other texts than the ones every run checks.
  let state = Number(process.env.FUZZ_SEED) || 1;
  const random = below => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
  const one = values => values[random(values.length)];
  const numbers = ["", ":", ":0", ":100", ":150", ":45", ":95", ":-7", ":0.4", ":1e999", ":0x64", ":NaN", ":33:9"];
  for (let run = 0; run < 3000; run++) {
    const kind = one(["scene", "performer"]);
    const start = startLayout(kind);
    const parts = AREAS.flatMap(area => [...start[area]]);
    const words = [...parts, ...AREAS, "", "constructor", "__proto__", "widths", "sizes", "\r", "\u2028", "👩"];
    const line = () => one([...AREAS, one(words)]) + one(numbers) + " ".repeat(random(3));
    const entries = () => Array.from({ length: random(8) }, () => one(words) + one(numbers)).join(" ");
    const stored = Array.from({ length: random(10) }, () => line() + entries()).join("\n");
    const layout = readLayout(kind, stored);
    const placed = AREAS.flatMap(area => [...layout[area]]);
    const about = JSON.stringify(stored);
    assert.equal([...placed].sort().join(" "), [...parts].sort().join(" "), about);
    for (const [part, size] of Object.entries(layout.sizes))
      assert.ok(parts.includes(part) && size >= 50 && size <= 300 && size !== 100, about);
    for (const [area, width] of Object.entries(layout.widths))
      assert.ok(isSide(area) && width >= 10 && width <= 90, about);
    for (const row of ["top", "bottom"])
      assert.ok((layout.widths[row + "-left"] || 0) + (layout.widths[row + "-right"] || 0) <= 100, about);
    const saved = writeLayout(layout);
    assert.equal(writeLayout(readLayout(kind, saved)), saved, about);
  }
});

test("a ready look changes only the cards, and the user's own look comes back as it was", () => {
  const { LOOKS, lookOf, pickLook, ownLook, hasOwnLook, displayFrom } = looks();
  const own = displayFrom({
    cardGap: 14,
    sceneTitle: false,
    menuStyle: "names",
    sceneColumns: "6",
    filterAlign: "left",
  });
  assert.equal(lookOf(own), undefined);
  assert.equal(hasOwnLook(displayFrom(null)), false);
  const [, pictures, detailed, stash] = LOOKS;
  // From one ready look to the next the own one stays kept.
  let shown = own;
  for (const look of [pictures, detailed, stash]) {
    shown = pickLook(shown, look);
    assert.equal(lookOf(shown), look);
    assert.deepEqual([shown.menuStyle, shown.sceneColumns, shown.filterAlign], ["names", "6", own.filterAlign]);
    assert.equal(hasOwnLook(shown), true);
  }
  const back = ownLook(shown);
  assert.deepEqual({ ...back, cardOwnLook: "" }, { ...own });
  // A look that was changed is the user's own from then on.
  const changed = { ...pickLook(back, detailed), cardGap: 20 };
  assert.equal(lookOf(changed), undefined);
  assert.equal(ownLook(pickLook(changed, stash)).cardGap, 20);
  // What cannot be read changes nothing.
  const broken = { ...shown, cardOwnLook: "{" };
  assert.deepEqual({ ...ownLook(broken) }, broken);
});

/** What an arranged card holds in each of its places, by the class of the state it belongs to. */
function layersOf(settings, { kind = "performer", item = {}, ...more } = {}) {
  const page = start({ kept: { dirtyUIDisplay: JSON.stringify({ [kind + "Text"]: "own", ...settings }) } });
  const props = { className: kind + "-card", image: { props: { [kind]: item } }, title: "A", url: "/", ...more };
  const found = {};
  const visit = (node, state) => {
    if (Array.isArray(node)) return node.forEach(child => visit(child, state));
    if (!node || typeof node !== "object") return;
    if (typeof node.type === "function") return visit(node.type(node.props), state);
    const { className = "", children } = node.props;
    const [look] = /dui-(rest|pointed|idle)/.exec(className) || [state];
    const [, area] = /dui-area-((?:top|bottom)(?:-left|-right)?|below)/.exec(className) || [];
    if (!area) return visit(children, look);
    const parts = [children].flat().filter(Boolean);
    const names = parts.map(({ key, props }) => {
      const name = props["data-part"] || "?" + (key || props.key);
      return name + (props["data-counts"] === undefined ? "" : "=" + props["data-counts"]);
    });
    if (names.length) (found[look] ||= {})[area] = names.join(" ");
  };
  const card = page.patches.GridCard.change(props)[0];
  visit(card.overlays, "both");
  visit(card.details, "both");
  return JSON.parse(JSON.stringify(found));
}

test("a card shows other things in other places while it is pointed at", () => {
  const layout = "top-left performerRating\nbottom performerName\nbelow performerAge performerCounts";
  const known = { performerRating: false, performerFlag: false, performerFavorite: false, performerGender: false };
  const performer = { item: { scene_count: 3 }, details: "31", popovers: "counts" };
  const counts = "performerCounts=performerScenes performerGroups performerImages performerGalleries";
  const all = counts + " performerTags performerOCount";
  // One card for both, until something differs.
  assert.deepEqual(layersOf({ performerLayout: layout, ...known }, { ...performer, details: undefined }), {
    both: { bottom: "performerName", below: all },
  });
  const chosen = "top:40 performerName\nbottom performerHeight\nbelow performerCounts\ncounts performerScenes";
  const item = { scene_count: 3, height_cm: 170 };
  assert.deepEqual(
    layersOf(
      { performerLayout: layout, performerHoverLayout: chosen, ...known, performerAge: false },
      { ...performer, item },
    ),
    {
      "dui-rest": { bottom: "performerName", below: all },
      "dui-pointed": { top: "performerName", bottom: "performerHeight", below: "performerCounts=performerScenes" },
    },
  );
  // Without a hover state of its own a card shows the same while it is pointed at.
  const alone = { performerLayout: "top performerCounts\nbottom performerName", ...known };
  const plain = { ...performer, details: undefined };
  assert.deepEqual(layersOf(alone, plain), { both: { top: all, bottom: "performerName" } });
  // A card that shows nothing while pointing is not one without that state.
  assert.deepEqual(layersOf({ ...alone, performerHoverLayout: "counts" }, plain), {
    "dui-rest": { top: all, bottom: "performerName" },
  });
});

test("a part keeps its size while it is pointed at, and a place that was given a width grows with it", () => {
  const settings = {
    performerText: "own",
    performerLayout: "top-left:20 performerRating:250 performerName:50\ntop-right:60 performerHeight:200",
    performerHoverLayout: "bottom performerName\nbelow performerAge\ncounts",
    performerHeight: true,
  };
  const { displayFrom } = runSource("DirtyUI", "src/settings.ts", {});
  const { cardStates, withHover, writeHover } = runSource("DirtyUI", "src/states.ts", {});
  const { normal, hover, both } = cardStates("performer", displayFrom(settings));
  const sizes = { performerRating: 250, performerName: 50, performerHeight: 200 };
  for (const state of [normal, hover, both]) assert.deepEqual({ ...state.layout.sizes }, sizes);
  // They are kept once, with the places at rest.
  assert.equal(writeHover("performer", hover, normal.layout), settings.performerHoverLayout);
  assert.equal(withHover("performer", displayFrom(settings), state => state).performerLayout, settings.performerLayout);

  const stylesOf = more => {
    const styles = {};
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify({ ...settings, ...more }) } });
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      if (typeof node.type === "function") return visit(node.type(node.props));
      const { style, children } = node.props;
      const name = node.props["data-part"] || node.props["data-area"];
      if (name && style) styles[name] ||= { ...style };
      visit(children);
    };
    const item = { rating100: 80, height_cm: 170, birthdate: "2000-01-01" };
    const props = { className: "performer-card", image: { props: { performer: item } }, title: "A", details: "26" };
    visit(page.patches.GridCard.change(props)[0].overlays);
    return styles;
  };
  const styles = stylesOf({});
  assert.deepEqual(styles["top-left"], { flexBasis: "auto", minWidth: "50%" });
  assert.deepEqual(styles["top-right"], { flexBasis: "90%" }, "never more than leaves room for the other side");
  assert.deepEqual([styles.performerRating, styles.performerName], [{ zoom: "250%" }, { zoom: "50%" }]);
  // An empty place keeps its room, but not beside something that was made larger.
  const beside = size =>
    stylesOf({ performerLayout: `top-left:20\ntop performerName${size}\ntop-right:30 performerRating` });
  const sides = styles => [styles["top-left"], styles["top-right"]];
  const empty = more => sides(stylesOf({ performerLayout: "top-left:20\ntop-right performerRating" + more }));
  assert.deepEqual([empty("")[0], empty(":150")[0]], [{ flexBasis: "20%" }, undefined]);
  // Around something in the middle both sides have the same, so it is in the middle of the picture.
  for (const size of ["", ":150"]) assert.deepEqual(sides(beside(size)), Array(2).fill({ flexBasis: "30%" }));
  const wide = stylesOf({ performerLayout: "top-left:70 performerRating\ntop performerName" });
  assert.deepEqual(sides(wide), Array(2).fill({ flexBasis: "40%" }), "the middle keeps some room");
  // A title takes what is free beside it, but nothing from what stands in the middle.
  const titled = more => stylesOf({ performerLayout: "top-left:20 performerName" + more })["top-left"];
  assert.deepEqual(titled("\ntop-right performerRating"), { flexBasis: "auto", minWidth: "20%" });
  assert.deepEqual(titled("\ntop performerRating"), { flexBasis: "20%" });
  // Without a width a label gets more of the card, and text as much as it needs.
  const free = stylesOf({ performerLayout: "top-left performerRating:150\ntop-right performerName:150" });
  assert.deepEqual([free["top-left"], free["top-right"]], [{ maxWidth: "75%" }, { flexBasis: "auto" }]);
  const middle = stylesOf({ performerLayout: "top performerRating:150\nbottom performerName:150" });
  assert.deepEqual([middle.top, middle.bottom], [{ maxWidth: "75%" }, undefined]);
});

test("a part can have another size while it is pointed at", () => {
  const { displayFrom } = runSource("DirtyUI", "src/settings.ts", {});
  const { cardStates, withHover } = runSource("DirtyUI", "src/states.ts", {});
  const { setSize } = runSource("DirtyUI", "src/layout.ts", {});
  const resize = (settings, part, size) =>
    withHover("performer", settings, hover => ({ ...hover, layout: setSize(hover.layout, part, size) }));
  const sizesOf = settings =>
    Object.values(cardStates("performer", settings)).map(({ layout }) => layout.sizes.performerName || 100);
  const layout = "bottom performerName:150\nbelow performerHeight";
  const plain = displayFrom({ performerText: "own", performerLayout: layout, performerHeight: true });
  assert.deepEqual(sizesOf(plain), [150, 150, 150]);
  const larger = resize(plain, "performerName", 200);
  assert.match(larger.performerHoverLayout, /^bottom performerName:200$/m);
  assert.deepEqual([larger.performerLayout, sizesOf(larger)], [layout, [150, 200, 150]]);
  // The usual size is one of its own too, and the size at rest is not written down twice.
  const usual = resize(larger, "performerName", 100);
  assert.match(usual.performerHoverLayout, /^bottom performerName:100$/m);
  assert.deepEqual(sizesOf(usual), [150, 100, 150]);
  const same = resize(usual, "performerName", 150);
  assert.match(same.performerHoverLayout, /^bottom performerName$/m);
  assert.deepEqual(sizesOf({ ...same, performerLayout: layout.replace(150, 80) }), [80, 80, 80]);
  // Where nothing can be pointed at, a part that only this state shows has its size from there.
  const only = { ...plain, performerHeight: false, performerHoverLayout: "top performerHeight:70\ncounts" };
  assert.equal(cardStates("performer", only).both.layout.sizes.performerHeight, 70);

  const partsOf = settings => {
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify(settings) } });
    const parts = [];
    const visit = node => {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node || typeof node !== "object") return;
      if (typeof node.type === "function") return visit(node.type(node.props));
      const { className, style } = node.props;
      if (node.props["data-part"] === "performerName") parts.push([/dui-part-\w+$/.exec(className)?.[0], { ...style }]);
      visit(node.props.children);
    };
    const props = { className: "performer-card", image: { props: { performer: {} } }, title: "A" };
    visit(page.patches.GridCard.change(props)[0].overlays);
    return parts;
  };
  assert.deepEqual(partsOf(plain), [[undefined, { zoom: "150%" }]], "one card for both states");
  // Each state starts from the size of the other one, and grows out of the place it is in.
  const from = ratio => ({ transformOrigin: "bottom", "--dui-from": ratio });
  assert.deepEqual(partsOf(larger), [
    ["dui-part-grows", { zoom: "150%", ...from(200 / 150) }],
    ["dui-part-grows", { zoom: "200%", ...from(150 / 200) }],
  ]);
});

test("a part without enough room for it is told", () => {
  const { isTight } = runSource("DirtyUI", "src/components/fits.ts", {});
  /** A part on a picture of 300 by 200, by its box and the width it would like to have. */
  const tight = (
    part,
    { left = 10, top = 10, width = 50, height = 20, wants = width, cut, images, label },
    enlarged,
  ) => {
    const style = { maxWidth: "", width: "" };
    const element = {
      dataset: label ? { label } : {},
      style,
      children: cut ? [{ clientHeight: 20, scrollHeight: 20 * cut }] : [],
      closest: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200 }) }),
      querySelector: () => images || null,
      getBoundingClientRect: () => {
        const now = style.width ? wants : width;
        return { left, top, width: now, right: left + now, bottom: top + height };
      },
    };
    const answer = isTight({ querySelector: () => element }, part, Boolean(enlarged));
    assert.deepEqual(style, { maxWidth: "", width: "" }, "the part is left as it was");
    return answer;
  };
  assert.equal(tight("performerName", {}), false);
  assert.equal(tight("performerName", { wants: 90 }), true);
  assert.equal(tight("performerRating", { left: 280 }), true, "beyond the picture");
  assert.equal(tight("performerRating", { top: 190 }), true);
  // A title ends after its lines at any size, and long texts take as many lines as they like.
  assert.deepEqual([tight("sceneTitle", { cut: 2 }), tight("sceneTitle", { cut: 2 }, true)], [false, true]);
  assert.equal(tight("sceneTitle", { cut: 1 }, true), false);
  assert.equal(tight("sceneTagNames", { wants: 900 }), false);
  assert.deepEqual(
    [tight("scenePerformers", { wants: 90 }), tight("scenePerformers", { wants: 90, images: {} })],
    [false, true],
  );
  assert.equal(tight("performerRating", { left: 280, label: "Rating" }), false, "nothing to show on this card");
});

test("a new user's cards are arranged, and every part and entry the defaults name exists", () => {
  const { displayFrom } = runSource("DirtyUI", "src/settings.ts", {}, { defaults: shipped });
  const { cardStates, writeHover } = runSource("DirtyUI", "src/states.ts", {});
  const { readLayout, writeLayout } = runSource("DirtyUI", "src/layout.ts", {});
  const display = displayFrom(null);
  assert.deepEqual({ ...display }, shipped);
  for (const kind of ["scene", "performer"]) {
    assert.equal(display[kind + "Text"], "own");
    // Written again they are the same: no part is unknown, missing or there twice.
    assert.equal(writeLayout(readLayout(kind, display[kind + "Layout"])), display[kind + "Layout"]);
    const { normal, hover } = cardStates(kind, display);
    assert.equal(writeHover(kind, hover, normal.layout), display[kind + "HoverLayout"]);
    // Each card has its name and a way to select it at rest.
    const { shown } = normal;
    assert(shown.has(kind + "Title") || shown.has(kind + "Name"));
    assert(shown.has(kind + "Select"));
  }
  // Who does not know the settings yet would not find a missing page.
  assert.deepEqual([display.menuHidden, display.menuPhoneHidden], ["", ""]);
});

test("what is in the middle of both states has the same room in both", () => {
  const settings = {
    performerText: "own",
    performerLayout: "top performerName:150\nbottom-left performerRating",
    ...{ performerSelect: false, performerFavorite: false, performerFlag: false },
    performerHoverLayout:
      "top-left performerFlag\ntop performerName\ntop-right performerHeight\nbottom performerAge\ncounts",
  };
  /** How many parts each place of each state holds: those it shows, and those it only keeps the room of. */
  const partsOf = more => {
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify({ ...settings, ...more }) } });
    const found = {};
    const visit = (node, look) => {
      if (Array.isArray(node)) return node.forEach(child => visit(child, look));
      if (!node || typeof node !== "object") return;
      if (typeof node.type === "function") return visit(node.type(node.props), look);
      const { className = "", children } = node.props;
      if (/^dui-areas/.test(className)) look = className.includes("rest") ? "rest" : "hover";
      const area = node.props["data-area"];
      if (area) {
        const ghosts = children.flat().filter(child => child.props.className.includes("dui-part-ghost"));
        assert(ghosts.every(child => !child.props["data-part"]));
        found[look + " " + area] = [children.flat().length - ghosts.length, ghosts.length];
      }
      visit(children, look);
    };
    const item = { rating100: 80, height_cm: 170, country: "IT", birthdate: "2000-01-01" };
    const props = { className: "performer-card", image: { props: { performer: item } }, title: "A", details: "26" };
    visit(page.patches.GridCard.change(props)[0].overlays);
    return name => [found["rest " + name], found["hover " + name]];
  };
  const parts = partsOf({});
  assert.deepEqual(
    [parts("top-left"), parts("top"), parts("top-right")],
    [
      [
        [0, 1],
        [1, 0],
      ],
      [
        [1, 0],
        [1, 0],
      ],
      [
        [0, 1],
        [1, 0],
      ],
    ],
  );
  // The other row has something in its middle in one state only, so nothing there has to stay in place.
  assert.deepEqual(parts("bottom-left"), [
    [1, 0],
    [0, 0],
  ]);
});

test("the counts are one part of the card, and there only while one of them is", () => {
  const { displayFrom } = runSource("DirtyUI", "src/settings.ts", {});
  const { cardStates, isOnCard, partOf, withoutPart } = runSource("DirtyUI", "src/states.ts", {});
  const off = Object.fromEntries(
    ["Scenes", "Groups", "Images", "Galleries", "OCount"].map(n => ["performer" + n, false]),
  );
  const stateOf = more => cardStates("performer", displayFrom({ performerText: "own", ...off, ...more })).normal;
  assert.deepEqual(
    [partOf("performer", "performerTags"), partOf("performer", "performerAge")],
    ["performerCounts", "performerAge"],
  );
  const shown = stateOf({ performerTags: true });
  assert.equal(isOnCard("performer", shown, "performerCounts"), true);
  assert.equal(isOnCard("performer", stateOf({ performerTags: false }), "performerCounts"), false);
  const without = withoutPart("performer", shown, "performerCounts");
  assert.deepEqual([without.shown.has("performerTags"), without.shown.has("performerName")], [false, true]);
  assert.equal(withoutPart("performer", shown, "performerName").shown.has("performerTags"), true);
});

test("nothing is written over a scene's video until the hover state says so", () => {
  const settings = {
    sceneLayout: "top-left sceneSelect sceneStudioName\nbottom sceneTitle\nbelow sceneDate sceneCounts",
    sceneStudioName: true,
    ...{ scenePerformers: false, sceneRating: false, sceneStudio: false },
  };
  const scene = { kind: "scene", item: { studio: { name: "S" }, date: "2026-02-13" }, onSelectedChanged() {} };
  const below = { below: "sceneDate" };
  const rest = { "top-left": "sceneSelect sceneStudioName", bottom: "sceneTitle" };
  assert.deepEqual(layersOf(settings, scene), {
    "dui-rest": rest,
    "dui-pointed": { "top-left": "sceneSelect" },
    both: below,
  });
  for (const other of [{ scenePreview: "text" }, { sceneVideo: false }])
    assert.deepEqual(layersOf({ ...settings, ...other }, scene), { both: { ...rest, ...below } });
  // Selected, a card is marked in both states, also where the box is switched off.
  const hover = { ...settings, sceneSelect: false, sceneDate: "none", sceneHoverLayout: "top sceneDate\ncounts" };
  assert.deepEqual(layersOf(hover, { ...scene, selected: true }), {
    "dui-rest": rest,
    "dui-pointed": { "top-left": "sceneSelect", top: "sceneDate" },
  });
});

test("performers show in the state that has them, and under Stash's text only there", () => {
  const shownBy = (settings, patch) => {
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify({ sceneText: "own", ...settings }) } });
    const scene = { performers: [{ id: "4", name: "Ada" }] };
    const looks = [];
    const visit = (node, look) => {
      if (Array.isArray(node)) return node.forEach(child => visit(child, look));
      if (!node || typeof node !== "object") return;
      if (typeof node.type === "function") return visit(node.type(node.props), look);
      const { className = "", children } = node.props;
      if (className === "dui-card-performers") looks.push(look);
      visit(children, /dui-(rest|pointed)/.exec(className)?.[0] || look);
    };
    if (patch === "SceneCard.Details") visit(page.patches[patch].change({ scene }, null), "text");
    else {
      const props = { className: "scene-card", image: { props: { scene } }, title: "A", url: "/" };
      const card = page.patches.GridCard.change(props)[0];
      visit([card.overlays, card.details], "both");
    }
    return looks;
  };
  const hover = { scenePerformers: false, sceneLayout: "top sceneTitle", sceneHoverLayout: "bottom scenePerformers" };
  assert.deepEqual(shownBy(hover), ["dui-pointed"], "switched on for the hover state alone");
  const both = { scenePerformers: true, sceneLayout: "bottom scenePerformers", sceneHoverLayout: "" };
  assert.equal(shownBy(both).length > 0, true);
  const text = settings => shownBy(settings, "SceneCard.Details");
  assert.deepEqual(text({ sceneText: "below", scenePerformers: true }), ["text"]);
  assert.deepEqual(text({ sceneText: "below", scenePerformers: false }), []);
  assert.deepEqual(text(both), [], "an arranged card has them in their own place");
});

test("the settings' preview shows one state and keeps the room of the other", () => {
  const settings = {
    performerLayout: "bottom performerName",
    performerHoverLayout: "top performerName\nbelow performerAge\ncounts",
  };
  const preview = duiPreview =>
    layersOf({ ...settings, performerAge: false }, { item: { duiPreview, birthdate: "2000-01-01" }, details: "26" });
  const { both, "dui-idle": idle } = preview("hover");
  assert.deepEqual([both.top, both.below, both.bottom], ["performerName", "performerAge", undefined]);
  // Nothing can be taken hold of there.
  assert.match(idle.below, /^\?performerGender/);
  assert.deepEqual(
    [preview("normal").both.bottom, preview("normal")["dui-idle"].below],
    ["performerName", "?performerAge"],
  );
});

test("parts and counts are switched for one state alone", () => {
  const { cardStates, isSeen, switchPart, withHover, writeHover } = runSource("DirtyUI", "src/states.ts", {
    window: {},
  });
  const { displayFrom } = runSource("DirtyUI", "src/settings.ts", {});
  const display = displayFrom({
    performerText: "own",
    performerLayout: "top performerName performerAge performerFlag",
    performerCountry: false,
  });
  const seen = (display, state) =>
    ["performerName", "performerAge", "performerCountry", "performerScenes"]
      .filter(name => isSeen("performer", cardStates("performer", display)[state], name))
      .map(name => name.slice(9))
      .join();
  assert.deepEqual([seen(display, "normal"), seen(display, "hover")], ["Name,Age,Scenes", "Name,Age,Scenes"]);
  const { normal } = cardStates("performer", display);
  const change = (display, ...names) =>
    withHover("performer", display, hover =>
      names.reduce((state, name) => switchPart("performer", state, name, normal.layout), hover),
    );
  const own = change(display, "performerAge", "performerCountry");
  assert.deepEqual([seen(own, "normal"), seen(own, "hover")], ["Name,Age,Scenes", "Name,Country,Scenes"]);
  // Back on, a part is again before the one it stands before at rest.
  assert.match(change(own, "performerAge").performerHoverLayout, /^top performerName performerAge performerFlag$/m);
  // The counts leave with the last of them, and one that comes back is alone.
  const last = change(own, ...["Scenes", "Groups", "Images", "Galleries", "Tags"].map(name => "performer" + name));
  assert.match(last.performerHoverLayout, /performerCounts\ncounts performerOCount$/);
  const none = change(last, "performerOCount");
  assert.match(none.performerHoverLayout, /\ncounts$/);
  assert.equal(none.performerHoverLayout.includes("performerCounts"), false);
  assert.match(change(none, "performerScenes").performerHoverLayout, /performerCounts\ncounts performerScenes$/);
  // What is stored is read as it was, and without it pointing changes nothing again.
  const { hover } = cardStates("performer", own);
  assert.equal(writeHover("performer", hover, normal.layout), own.performerHoverLayout);
  assert.equal(seen({ ...own, performerHoverLayout: "" }, "hover"), "Name,Age,Scenes");
});

test("a selected card says so, whatever kind it is", () => {
  const change = props => start().patches.GridCard.change(props)[0];
  assert.equal(change({ className: "tag-card", selected: true }).className, "tag-card dui-selected");
  const other = { className: "tag-card", selected: false };
  assert.equal(change(other), other);
});

test("the select box is a part of the arrangement that selects like Stash's", () => {
  const box = (settings, more) => {
    const stored = { sceneText: "own", sceneLayout: "bottom-right sceneSelect", ...settings };
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify(stored) } });
    const props = { className: "scene-card", title: "Echo", image: { props: { scene: {} } }, ...more };
    let found = null;
    const visit = (node, area) => {
      if (Array.isArray(node)) return node.forEach(child => visit(child, area));
      if (!node || typeof node !== "object") return;
      if (typeof node.type === "function") return visit(node.type(node.props), area);
      if (node.type === "input") found = { area, ...node.props };
      visit(node.props.children, node.props["data-area"] || area);
    };
    visit(page.patches.GridCard.change(props)[0].overlays);
    return found;
  };
  const calls = [];
  const onSelectedChanged = (...args) => calls.push(args);
  const shown = box({}, { onSelectedChanged, selected: false });
  assert.deepEqual([shown.area, shown.checked, shown["aria-label"]], ["bottom-right", false, "Select Echo"]);
  shown.onChange();
  let stopped = 0;
  // Stash would take a click that goes on to the card for a second one.
  shown.onClick({ shiftKey: true, stopPropagation: () => stopped++ });
  shown.onChange();
  assert.deepEqual(
    [calls, stopped],
    [
      [
        [true, false],
        [true, true],
      ],
      1,
    ],
  );
  // A list without selecting has none, and one switched off still marks what is selected.
  assert.equal(box({}, {}), null);
  assert.equal(box({ sceneSelect: false }, { onSelectedChanged, selected: false }), null);
  assert.equal(box({ sceneSelect: false }, { onSelectedChanged, selected: true }).checked, true);
  // The looks that need no box have none, selected or not.
  for (const cardSelected of ["border", "shade"])
    for (const selected of [false, true]) assert.equal(box({ cardSelected }, { onSelectedChanged, selected }), null);
});

test("the keyboard brings up a card's hover state, unless it is on something only the other one has", () => {
  const on = {};
  const { startKeys } = runSource("DirtyUI", "src/keys.ts", {
    document: { addEventListener: (type, listener) => (on[type] = listener) },
  });
  const makeCard = () => {
    const names = new Set();
    return { names, setAttribute: name => names.add(name), removeAttribute: name => names.delete(name) };
  };
  const [card, other] = [makeCard(), makeCard()];
  const element = (card, { rest = false, keyboard = true } = {}) => ({
    matches: () => keyboard,
    closest: selector => (selector === ".dui-rest" ? (rest ? {} : null) : card),
  });
  startKeys();
  const seen = () => [card, other].map(({ names }) => names.size).join();
  const picture = element(card);
  const title = element(card);
  on.focusin({ target: picture });
  assert.equal(seen(), "1,0");
  // Hidden between the two, the title could not take the focus.
  on.focusout({ target: picture, relatedTarget: title });
  assert.equal(seen(), "1,0");
  on.focusin({ target: title });
  on.focusin({ target: element(other) });
  assert.equal(seen(), "0,1");
  on.focusin({ target: element(other, { rest: true }) });
  assert.equal(seen(), "0,0");
  on.focusin({ target: element(card, { keyboard: false }) });
  assert.equal(seen(), "0,0", "a click leaves the card as it was");
  on.focusin({ target: picture });
  on.focusout({ target: picture, relatedTarget: null });
  assert.equal(seen(), "0,0");
});

test("without a box, holding a card selects it and does not open it", () => {
  const press = (cardSelected, { checked = false, inside = [], act = () => {} } = {}) => {
    const { events, timers } = start({ kept: { dirtyUIDisplay: JSON.stringify({ cardSelected }) } });
    let selected = 0;
    const box = { checked, click: () => selected++ };
    const card = { querySelector: name => (name === ".card-check" ? box : null) };
    const target = {
      closest: names => (names === ".grid-card" ? card : names.split(", ").find(n => inside.includes(n))),
    };
    events.pointerdown({ button: 0, isPrimary: true, clientX: 5, clientY: 5, target });
    act(events);
    timers.forEach(run => run());
    let opened = true;
    const click = { type: "click", detail: 1, preventDefault: () => (opened = false), stopPropagation: () => {} };
    events.click(click);
    return [selected, opened];
  };
  assert.deepEqual(press("border"), [1, false]);
  assert.deepEqual(press("shade"), [1, false]);
  for (const look of ["box", "both"]) assert.deepEqual(press(look), [0, true]);
  assert.deepEqual(press("border", { inside: ["button"] }), [1, false]);
  // A click, a drag and a scroll stay what they are, and so do the settings' preview and cards selected already.
  assert.deepEqual(press("border", { act: events => events.pointerup() }), [0, true]);
  assert.deepEqual(press("border", { act: events => events.pointermove({ clientX: 25, clientY: 5 }) }), [0, true]);
  assert.deepEqual(press("border", { act: events => events.scroll() }), [0, true]);
  assert.deepEqual(press("border", { inside: [".dui-preview"] }), [0, true]);
  assert.deepEqual(press("border", { checked: true }), [0, true]);
});

test("parts of a card move between its places and none is ever lost", () => {
  const { AREAS, movePart, readLayout, setSize, setWidth, startLayout, stepPart, writeLayout } = runSource(
    "DirtyUI",
    "src/layout.ts",
    {},
  );
  const start = readLayout("performer", ["bottom", ...startLayout("performer").below].join(" "));
  const parts = layout => AREAS.flatMap(area => Array.from(layout[area]));
  const count = parts(start).length;
  assert.equal(start.below.length, 0);
  assert.equal(writeLayout(readLayout("performer", writeLayout(start))), writeLayout(start));
  const moved = movePart(start, "performerAge", "top-left", "performerRating");
  assert.deepEqual(Array.from(moved["top-left"]), ["performerAge", "performerRating", "performerSelect"]);
  assert.equal(parts(moved).length, count);
  // Names it does not know, or knows twice, and parts it lacks do no harm.
  const odd = readLayout(
    "performer",
    "nowhere performerAge\ntop gone performerName performerName\nbottom performerName",
  );
  assert.deepEqual([Array.from(odd.top), parts(odd).length], [["performerName"], count]);
  assert(odd.below.includes("performerAge"));
  // A place keeps its width when parts move and in the stored text, and both sides together fit the card.
  const sized = setWidth(setWidth(start, "top-left", 70), "top-right", 45);
  assert.deepEqual({ ...sized.widths }, { "top-left": 55, "top-right": 45 });
  const kept = readLayout("performer", writeLayout(movePart(sized, "performerRating", "below")));
  assert.deepEqual({ ...kept.widths }, { "top-left": 55, "top-right": 45 });
  assert.deepEqual({ ...setWidth(kept, "top-left").widths }, { "top-right": 45 });
  assert.deepEqual({ ...setWidth(start, "bottom-left", 400).widths }, { "bottom-left": 90 });
  const wrong = readLayout("performer", "top:40 performerAge\nwidths:3 performerName\ntop-left:x\nbottom-right:-5");
  assert.deepEqual([{ ...wrong.widths }, parts(wrong).length], [{ "bottom-right": 10 }, count]);
  // So does a part keep its size, wherever it goes; the usual one is not written down.
  const large = movePart(setSize(sized, "performerName", 150), "performerName", "top");
  assert.match(writeLayout(large), /^top performerName:150$/m);
  assert.deepEqual({ ...readLayout("performer", writeLayout(large)).sizes }, { performerName: 150 });
  assert.equal(writeLayout(setSize(large, "performerName", 100)).includes("performerName:"), false);
  assert.deepEqual(
    { ...setSize(setSize(start, "performerName", 900), "performerAge", 1).sizes },
    {
      performerName: 300,
      performerAge: 50,
    },
  );
  const strange = readLayout("performer", "top performerAge:x performerName: gone:200 performerAge:200");
  assert.deepEqual([{ ...strange.sizes }, parts(strange).length], [{}, count]);
  // The arrow keys pass only what the card shows, and go through every place and back.
  const shown = ["performerRating", "performerName", "performerAge"];
  const place = layout => AREAS.find(area => layout[area].includes("performerRating"));
  let layout = start;
  const forward = [place(layout)];
  for (let step = 0; step < 8; step++) {
    layout = stepPart(layout, "performerRating", 1, shown);
    forward.push(place(layout));
  }
  assert.deepEqual([...new Set(forward)], Array.from(AREAS));
  assert.equal(place(stepPart(startLayout("performer"), "performerRating", -1, shown)), "top-left");
});

test("a rating shows the chosen field on the chosen scale", () => {
  const { ratingOf, ratingText } = runSource("DirtyUI", "src/rating.ts", {});
  const item = {
    rating100: 73,
    o_counter: 12,
    play_count: 0,
    tags: [{ name: "Face Paint ★: 1" }, { name: "Face ★: 4.5" }, { name: "Odd ★: high" }],
  };
  const value = field => ({ ...ratingOf(item, field) });
  assert.deepEqual(value("rating"), { name: "", value: 73 });
  assert.deepEqual(value("o"), { name: "O", value: 12, count: true });
  assert.deepEqual(value("criterion:Face"), { name: "Face", value: 90 });
  for (const field of ["plays", "scenes", "criterion:Odd", "criterion:Gone"]) assert.equal(ratingOf(item, field), null);
  assert.equal(ratingOf({}, "rating"), null);
  assert.equal(ratingOf(undefined, "rating"), null);
  const read = (scale, system) => ratingText({ name: "", value: 73 }, scale, system);
  assert.deepEqual(
    ["five", "ten", "hundred"].map(scale => read(scale)),
    ["3.7", "7.3", "73"],
  );
  // Stash's own scale follows its rating settings: whole stars unless told otherwise.
  assert.equal(read("stash"), "4");
  assert.equal(read("stash", { type: "stars", starPrecision: "half" }), "3.5");
  assert.equal(read("stash", { type: "decimal" }), "7.3");
  assert.equal(ratingText({ name: "O", value: 12, count: true }, "five"), "12");
});

test("DirtyUI shows a rating only where Stash's cannot show the choice", () => {
  const show = settings => {
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify(settings) } });
    const by = page.shown().sceneRatingBy;
    return [by, text(page.patches["SceneCard.Overlays"].change({ scene: { rating100: 80, o_counter: 3 } }, {}, null))];
  };
  assert.deepEqual(show({}), ["stash", ""]);
  assert.deepEqual(show({ cardRating: "badge" }), ["stash", ""]);
  assert.deepEqual(show({ cardRating: "number" }), ["own", "4"]);
  assert.deepEqual(show({ cardRatingScale: "ten" }), ["own", "rating: 8"]);
  assert.deepEqual(show({ cardRating: "ring", sceneRatingField: "o" }), ["own", "3"]);
  assert.deepEqual(show({ cardRating: "number", sceneRating: false }), ["own", ""]);
});

test("tools and filters of a list are hidden and ordered, but not those of a dialog", () => {
  const chosen = {
    filterToolHidden: ".zoom-slider-container",
    filterToolOrder: ".filter-button",
    filterSectionHidden: '[data-dui-filter="tags"]',
    filterSectionOrder: '[data-dui-filter="rating"]',
  };
  const page = start({ kept: { dirtyUIDisplay: JSON.stringify(chosen) } });
  const rules = page.styles[0].textContent.split("\n");
  assert.equal(rules.length, 5);
  for (const rule of rules) assert(rule.includes(':not([role="dialog"] *)'), rule);
  assert.match(rules[0], /filter-button.*display: contents/);
  assert.match(rules[1], /zoom-slider-container { display: none/);
  assert.match(rules[2], /filter-button { order: -1/);
  assert.match(rules[3], /sidebar.*tags.*display: none/);
  assert.match(rules[4], /sidebar.*rating.*order: -1/);
  assert.equal(start().styles[0].textContent, "");
  for (const list of ["Scene", "Performer", "Tag"])
    assert.equal(page.patches[`Filtered${list}List.SidebarSections`].kind, "before");
});

test("menu entries are hidden and ordered through one style that follows the stored choice", async () => {
  const kept = { dirtyUIDisplay: JSON.stringify({ menuHidden: '[href="/tags"]' }) };
  const settings = { menuHidden: '[href="/images"]\n[data-action="new"]', menuOrder: '[href="/tags"]\n#binge' };
  const page = start({ kept, settings: Promise.resolve(settings) });
  assert.match(page.styles[0].textContent, /\/tags/);
  await settled();
  assert.equal(page.styles.length, 1);
  const rules = page.styles[0].textContent.split("\n");
  assert.equal(rules.length, 4);
  assert(rules[0].includes('[href="/images"]') && rules[1].includes('[data-action="new"]'));
  // Entries without a place of their own have order 0 and come after these.
  assert(rules[2].includes('[href="/tags"]') && rules[2].includes("order: -2;"));
  assert(rules[3].includes("#binge") && rules[3].includes("order: -1;"));
});

test("Stash's menu pages have an icon from each theme, and nothing else in the menu changes", () => {
  const themes = suite.settings.visualTheme.options.map(option => option.value);
  const pages = ["/scenes", "/images", "/groups", "/scenes/markers", "/galleries", "/performers", "/studios", "/tags"];
  const icon = { type: "stash-icon", props: { icon: {}, className: "nav-menu-icon d-block" } };
  const entry = eventKey => {
    const button = { type: "button", props: { className: "minimal", children: [icon, "Its name"] } };
    return { type: "nav-link", props: { eventKey, children: { type: "a", props: { children: button } } } };
  };
  const foreign = entry("/plugin/other");
  /** The menu's pages and the other plugin's entry, as another plugin may already have wrapped them. */
  function menu(options) {
    const children = [{ type: "fragment", props: { children: pages.map(entry) } }, foreign];
    const [{ children: shown }] = start(options).patches["MainNavBar.MenuItems"].change({ children });
    const [fragment, other] = shown.props.children;
    assert.equal(other, foreign);
    return fragment.props.children.map(item => {
      const [first, name] = item.props.children.props.children.props.children;
      assert.equal(name, "Its name");
      let drawn = first.type(first.props);
      while (typeof drawn.type === "function") drawn = drawn.type(drawn.props);
      return drawn;
    });
  }
  const drawings = new Set();
  for (const theme of themes) {
    for (const drawn of menu({ theme })) {
      if (theme === "stockstash") {
        assert.equal(drawn, icon, "StockStash has Stash's look and its icons");
        continue;
      }
      assert.equal(drawn.type, "svg");
      assert.equal(drawn.props["aria-hidden"], true);
      assert(drawn.props.className.endsWith(icon.props.className), "the icon keeps the place Stash gave it");
      const drawing = JSON.stringify(drawn);
      assert(!/NaN|undefined/.test(drawing), theme);
      assert.equal(theme === "arcade", drawing.includes("crispEdges"));
      drawings.add(drawing);
    }
  }
  // Only Performers is the same in both De Stijl themes: it has neither a line nor a grey block.
  assert.equal(drawings.size, (themes.length - 1) * pages.length - 1, "every theme draws every page its own way");
  for (const chosen of [{ menuIcons: "stash" }, { pageColors: "stash" }])
    assert.deepEqual(new Set(menu({ kept: { dirtyUIDisplay: JSON.stringify(chosen) } })), new Set([icon]));
});

test("Statistics and Settings have the theme's icons, and the gear still turns while a task runs", () => {
  const icon = spin => ({ type: "stash-icon", props: { icon: {}, spin } });
  const button = children => ({ type: "button", props: { title: "Its name", children } });
  const link = (to, children) => ({ type: "nav-link", props: { to, children } });
  const donate = { type: "nav-link", props: { href: "https://example.org", children: icon() } };
  /** What the two buttons draw, with `spin` as Stash's own component for the settings would set it. */
  function buttons(options, spin) {
    const SettingsButton = () => button(icon(spin));
    const children = [donate, link("/stats", button(icon())), link("/settings", { type: SettingsButton, props: {} })];
    const [{ children: shown }] = start(options).patches["MainNavBar.UtilityItems"].change({ children });
    const [first, stats, settings] = shown.props.children.slice(-3);
    assert.equal(first, donate);
    const [own] = [settings.props.children].map(part => part.type(part.props).props.children[0]);
    assert.equal(own.props.title, "Its name");
    return [stats.props.children.props.children, own.props.children].map(part => part.type(part.props));
  }
  const [stats, settings] = buttons({ theme: "candy" }, false);
  assert.equal(stats.type, "suite-icon");
  assert.equal(stats.props.name, "stats");
  assert.equal(settings.props.className, "dirty-ui-nav-icon");
  assert.equal(buttons({ theme: "arcade" }, true)[1].props.className, "dirty-ui-nav-icon dui-turning");
  // One drawing for both, so that the styles can move De Stijl's half gear up and down.
  const drawn = (theme, spin) => JSON.stringify(buttons({ theme }, spin)[1].props.children);
  for (const theme of ["candy", "destijl"]) {
    assert.equal(drawn(theme, true), drawn(theme, false));
    assert(drawn(theme, true).includes("dui-gear"));
  }
  assert(drawn("destijl", false).includes("dui-half-gear"));
  for (const own of buttons({ theme: "stockstash" }, true)) assert.equal(own.type, "stash-icon");
});

test("phones can have a menu of their own", () => {
  const rules = values => start({ kept: { dirtyUIDisplay: JSON.stringify(values) } }).styles[0].textContent;
  const values = { menuHidden: '[href="/tags"]', menuPhoneHidden: '[href="/images"]', menuPhoneOrder: "#binge" };
  assert.doesNotMatch(rules(values), /@media|images|binge/);
  const [computer, phone] = rules({ ...values, menuPhone: true }).split("@media (max-width: 1199.98px) {");
  assert(computer.startsWith("@media (min-width: 1200px) {") && computer.includes("/tags"));
  assert(phone.includes("/images") && phone.includes("#binge") && !phone.includes("/tags"));
  assert.equal(rules({ menuPhone: true }), "");
});

test("cards name their tags when asked to, without those that hold a rating", () => {
  const tags = [...Array(30).keys()].map(id => ({ id: String(id), name: "T" + id }));
  const scene = { tags: [{ id: "x", name: "Face ★: 4" }, ...tags] };
  const names = settings => {
    const page = start({ kept: { dirtyUIDisplay: JSON.stringify(settings) } });
    return text(page.patches["SceneCard.Details"].change({ scene }, {}, null));
  };
  assert.equal(names({}), "");
  assert.equal(names({ sceneTagNames: true }), "T0T1T2T3T4T5T6T7");
  assert.equal(names({ sceneTagNames: true, cardTagLines: 0 }), tags.map(tag => tag.name).join(""));
  assert.equal(names({ sceneTagNames: true, sceneText: "own" }), "");
});

/**
 * Stash's data client with one open list of `total` items, three to a page. It stores an answer under the name and
 * variables of its field, with references in place of the items.
 */
function listClient(total, from = 1) {
  const pageOf = page => ({
    findScenes: {
      count: total,
      scenes: [1, 2, 3]
        .map(n => ({ __typename: "Scene", id: String((page - 1) * 3 + n) }))
        .filter(({ id }) => Number(id) <= total),
    },
  });
  const asked = [];
  const query = {
    queryName: "FindScenes",
    query: { definitions: [{ selectionSet: { selections: [{ name: { value: "findScenes" } }] } }] },
    variables: { filter: { page: from, per_page: 3, sort: "date" }, scene_filter: { organized: true } },
    data: pageOf(from),
    getCurrentResult: () => ({ data: query.data, loading: false }),
  };
  const other = { queryName: "FindScenes", variables: { scene_ids: [1] }, getCurrentResult: () => ({ data: {} }) };
  const client = {
    getObservableQueries: () => new Map([query, other].map((entry, id) => [id, entry])),
    query: async ({ variables }) => {
      asked.push(variables);
      return { data: pageOf(variables.filter.page) };
    },
    cache: {
      identify: ({ __typename, id }) => __typename + ":" + id,
      policies: {
        getStoreFieldName: ({ fieldName, field, variables }) =>
          field.name.value + (fieldName === "findScenes") + JSON.stringify(variables),
      },
      modify: ({ fields: { findScenes: change } }) => {
        const { count, scenes } = query.data.findScenes;
        const answer = { count, scenes: scenes.map(({ id }) => ({ __ref: "Scene:" + id })) };
        // Another list with the same scenes stays as it is.
        assert.equal(change(answer, { storeFieldName: "findScenestrue{}" }), answer);
        const next = change(answer, { storeFieldName: "findScenestrue" + JSON.stringify(query.variables) });
        const items = next.scenes.map(({ __ref }) => ({ __typename: "Scene", id: __ref.slice(6) }));
        query.data = { findScenes: { ...next, scenes: items } };
      },
    },
  };
  const window = { PluginApi: { utils: { StashService: { getClient: () => client } } }, DirtyPlugins: { react: {} } };
  const { openList, readNextPage } = runSource("DirtyUI", "src/endless.ts", { window });
  return { openList, readNextPage, asked, query, ids: () => query.data.findScenes.scenes.map(({ id }) => id).join() };
}

test("the next page joins the open list, once and with the same filter", async () => {
  const { openList, readNextPage, asked, query, ids } = listClient(8);
  const first = openList({ name: "FindScenes" });
  assert.deepEqual([first.read, first.total], [3, 8]);
  assert.equal(await readNextPage(first), true);
  assert.equal(ids(), "1,2,3,4,5,6");
  assert.equal(await readNextPage(openList({ name: "FindScenes" })), true);
  assert.equal(ids(), "1,2,3,4,5,6,7,8");
  assert.deepEqual(
    asked.map(({ filter, scene_filter }) => [filter.page, filter.sort, scene_filter.organized]),
    [
      [2, "date", true],
      [3, "date", true],
    ],
  );
  // Stash took some away and others moved up: the page that was cut short is read again, without doubles.
  query.data.findScenes.scenes = ["1", "2", "3", "5"].map(id => ({ __typename: "Scene", id }));
  assert.equal(await readNextPage(openList({ total: 8 })), true);
  assert.equal(ids(), "1,2,3,5,4,6");
});

test("a list on its way back reads the pages to its place at once", async () => {
  const { openList, readNextPage, asked, ids } = listClient(20);
  // Item 7 is on the third page, and the one after it fills the window.
  assert.equal(await readNextPage(openList({ name: "FindScenes" }), 7), true);
  assert.deepEqual(
    asked.map(({ filter }) => filter.page),
    [2, 3, 4],
  );
  assert.equal(ids(), "1,2,3,4,5,6,7,8,9,10,11,12");
  // A place that is there by now asks for the next page only, and one near the end for no more than there are.
  await readNextPage(openList({ name: "FindScenes" }), 7);
  await readNextPage(openList({ name: "FindScenes" }), 19);
  assert.deepEqual(
    asked.slice(3).map(({ filter }) => filter.page),
    [5, 6, 7],
  );
  assert.equal(ids().split(",").length, 20);
});

/** The end of a list in a page, where `row` is the last one of its table, if it has one. */
function endOfList(row) {
  const list = { query: { variables: {} }, read: 40, total: 200 };
  const page = { reads: 0, watched: [], texts: [] };
  const states = [];
  const draw = () => {
    let at = 0;
    const effects = [];
    const hooks = {
      ...React,
      useRef: current => ({
        current: current === null ? { previousElementSibling: { querySelector: () => row } } : current,
      }),
      useState: first => {
        const index = at++;
        if (!(index in states)) states[index] = first;
        return [states[index], value => (states[index] = value)];
      },
      useEffect: run => effects.push(run),
    };
    class IntersectionObserver {
      constructor(tell, { root }) {
        page.scroll = isIntersecting => tell([{ isIntersecting }]);
        this.root = root;
      }
      observe(target) {
        page.watched.push([target, this.root]);
      }
    }
    const { Endless } = runSource(
      "DirtyUI",
      "src/components/Endless.tsx",
      { IntersectionObserver, window: { PluginApi: { React: hooks } } },
      {
        external: ["../display", "../endless", "../goingBack"],
        modules: {
          "../display": { useDisplay: () => ({ filterEndless: true }) },
          "../endless": { openList: () => list, readNextPage: async () => ++page.reads },
          "../goingBack": { returningTo: () => 0 },
        },
      },
    );
    page.texts.push(Endless({ name: "FindPerformers" }).props.children.filter(Boolean).join(""));
    effects.forEach(run => run());
  };
  draw();
  draw();
  return page;
}

test("the next page of a table is read near its last row, for it scrolls in a box of its own", () => {
  const box = {};
  const row = { closest: name => name === ".table-list" && box };
  const table = endOfList(row);
  assert(table.watched.every(([target, root]) => target === row && root === box));
  assert.equal(table.texts.at(-1), "", "what is below the box is in view all the time");
  table.scroll(false);
  assert.equal(table.reads, 0);
  table.scroll(true);
  assert.equal(table.reads, 1);
  const cards = endOfList(null);
  assert(cards.watched.every(([target, root]) => target.previousElementSibling && root === undefined));
  assert.equal(cards.texts.at(-1), "Loading more…");
});

test("a list that Dirty Plugins use for its filter alone does not read on", () => {
  const { patches } = start();
  const parts = props => patches.FilteredSceneList.change(props, {}, "the list").props.children.at(-1).props.children;
  const reads = props => parts(props).some(part => part?.type?.name === "Endless");
  assert(reads({}));
  assert(reads({ extraCriteria: { studios: { value: ["1"] } } }), "Stash narrows some of its own lists this way");
  for (const mark of ["dirtySharedFilter", "dirtyStats", "dirtyRankBoxFilter"])
    assert(!reads({ extraCriteria: { [mark]: true } }), mark);
});

/** A page with a list whose cards are 100 pixels high, in a window that shows 500 of them. */
function listPage() {
  const listeners = {};
  const attributes = new Set();
  const clock = { now: 0 };
  let frames = [];
  let list = { cards: [], height: 0 };
  let y = 0;
  const cardAt = index => {
    const card = {
      getBoundingClientRect: () => ({ top: index * 100 - y, bottom: index * 100 + 100 - y }),
      classList: { contains: () => list.later?.includes(index) },
      closest: () => card,
      get parentElement() {
        return { children: list.cards };
      },
    };
    return card;
  };
  const window = {
    history: { state: { key: "list" } },
    get scrollY() {
      return y;
    },
    scrollTo: ({ top }) => (y = Math.max(0, Math.min(top, list.height - 500))),
    addEventListener: (name, listener) => (listeners[name] ||= new Set()).add(listener),
    removeEventListener: (name, listener) => listeners[name].delete(listener),
    requestAnimationFrame: run => frames.push(run),
  };
  const document = {
    documentElement: {
      toggleAttribute: (name, on) => (on ? attributes.add(name) : attributes.delete(name)),
      removeAttribute: name => attributes.delete(name),
    },
    querySelector: selector => (/grid-card/.test(selector) ? list.cards[0] : list.cards.length || list.plain) || null,
  };
  const performance = { now: () => clock.now };
  const { returningTo, startGoingBack } = runSource("DirtyUI", "src/goingBack.ts", { window, document, performance });
  startGoingBack();
  const fire = (name, event = {}) => [...(listeners[name] || [])].forEach(listener => listener(event));
  return {
    returningTo,
    isHidden: () => attributes.has("data-dui-returning"),
    waits: () => frames.length > 0,
    at: () => y,
    /** Shows a list of so many cards, those `later` not built yet, or a page of this height without any. */
    show(count, { later, height = count * 100, plain = false } = {}) {
      list = { cards: Array.from({ length: count }, (_, index) => cardAt(index)), height, later, plain };
      y = Math.max(0, Math.min(y, height - 500));
    },
    scroll: to => window.scrollTo({ top: to }),
    click: index => fire("click", { target: list.cards[index] || { closest: () => null } }),
    /** Opens an entry of the history, which Stash shows from its top. */
    open(key, isBack) {
      window.history.state = { key };
      if (isBack) fire("popstate");
      y = 0;
    },
    input: (name, event) => fire(name, event),
    frame(time = 16) {
      clock.now += time;
      const now = frames;
      frames = [];
      now.forEach(run => run());
    },
  };
}

test("going back to a list shows the clicked card where it was", () => {
  const page = listPage();
  page.show(40);
  page.scroll(1530);
  page.click(17);
  page.open("performer");
  page.show(0, { height: 900 });
  assert.equal(page.returningTo(), 0);
  // It was at 170 pixels. Until it is built nothing is seen, and Stash's jump to the top does no harm.
  page.open("list", true);
  assert.deepEqual([page.returningTo(), page.isHidden()], [17, true]);
  page.show(40, { later: [17] });
  page.frame();
  assert.deepEqual([page.at(), page.isHidden()], [1530, true]);
  page.show(40);
  page.scroll(0);
  page.frame();
  assert.deepEqual([page.at(), page.isHidden(), page.returningTo()], [1530, false, 17]);
  // Once it stays there, the page is the user's again.
  for (let frames = 0; frames < 40; frames++) page.frame();
  assert.deepEqual([page.waits(), page.returningTo()], [false, 0]);
  page.scroll(700);
  assert.equal(page.at(), 700);
  // Another entry that no list was left from is not touched.
  page.open("other", true);
  assert.deepEqual([page.waits(), page.isHidden()], [false, false]);
});

test("a list that is read again is shown at its place once it is there, but not hidden for long", () => {
  const page = listPage();
  page.show(100);
  page.scroll(6000);
  page.click(62);
  page.open("scene");
  page.open("list", true);
  page.show(40);
  page.frame();
  assert.deepEqual([page.at(), page.isHidden()], [3500, true], "as far down as it goes");
  for (let frames = 0; frames < 70; frames++) page.frame();
  assert.deepEqual([page.isHidden(), page.waits()], [false, true]);
  page.show(100);
  page.frame();
  assert.equal(page.at(), 6000);
  // A card that is gone is not waited for all day.
  page.click(62);
  page.open("scene");
  page.open("list", true);
  page.show(40);
  for (let frames = 0; frames < 12; frames++) page.frame(1000);
  assert.deepEqual([page.waits(), page.returningTo()], [false, 0]);
});

test("scrolling on ends the way back, but the key or swipe that went back does not", () => {
  for (const [name, event, ends] of [
    ["wheel", { deltaX: 0, deltaY: 100 }, true],
    ["wheel", { deltaX: -60, deltaY: 3 }, false],
    ["pointerdown", { altKey: false, metaKey: false }, true],
    ["keydown", { altKey: true }, false],
    ["keydown", { altKey: false }, true],
  ]) {
    const page = listPage();
    page.show(40);
    page.scroll(1500);
    page.click(17);
    page.open("list", true);
    page.input(name, event);
    page.frame();
    assert.deepEqual([page.at(), page.isHidden()], ends ? [0, false] : [1500, false], name + JSON.stringify(event));
  }
});

test("a list without a clicked card, without cards or at its top is left as it says", () => {
  const page = listPage();
  page.show(40);
  page.scroll(1530);
  page.click(-1);
  page.open("tag");
  page.open("list", true);
  assert.equal(page.returningTo(), 15, "the first card in view");
  page.frame();
  assert.equal(page.at(), 1530);
  // A table has no cards, but a height.
  const table = listPage();
  table.show(0, { height: 3000, plain: true });
  table.scroll(900);
  table.click(-1);
  table.open("scene");
  table.open("list", true);
  table.frame();
  table.frame();
  assert.deepEqual([table.at(), table.returningTo(), table.isHidden()], [900, 0, false]);
  // Left again from its top, it opens there, and pages without a list are not Stash's lists.
  table.scroll(0);
  table.click(-1);
  table.open("list", true);
  assert.equal(table.isHidden(), false);
  const other = listPage();
  other.show(0, { height: 3000 });
  other.scroll(900);
  other.click(-1);
  other.open("list", true);
  assert.equal(other.waits(), false);
});

test("no list is read while it loads, and a page without news says so", async () => {
  const { openList, readNextPage, query } = listClient(5, 2);
  const list = openList({ name: "FindScenes" });
  // A list opened on its second page has the first one behind it.
  assert.equal(list.read, 5);
  assert.equal(await readNextPage({ ...list, read: 4 }), false);
  assert.equal(openList({ name: "FindImages" }), null);
  assert.equal(openList({ total: 9 }), null);
  query.getCurrentResult = () => ({ loading: true });
  assert.equal(openList({ name: "FindScenes" }), null);
});

test("stored settings that are shown already build no card again", async () => {
  const settings = { menuStyle: "icons" };
  const page = start({ kept: { dirtyUIDisplay: JSON.stringify(settings) }, settings: Promise.resolve(settings) });
  const before = page.styles[0];
  before.textContent = "untouched";
  await settled();
  assert.equal(before.textContent, "untouched");
});

test("the menu list names every entry by what stays the same on each page", () => {
  /** A menu entry: its attributes, text and the parts inside it. */
  const element = (attributes, textContent = "", inner = []) => ({
    id: attributes.id || "",
    textContent,
    getAttribute: name => attributes[name] ?? null,
    querySelectorAll: () => inner,
    querySelector: selector =>
      selector.includes("data-action")
        ? inner.find(part => part.getAttribute("data-action")) || null
        : attributes.icon || null,
  });
  /** An icon of the bar, whose drawing the styles paint like this. */
  const icon = (fill, copy = new Set()) => ({
    fill: "none",
    stroke: "none",
    querySelectorAll: () => [{ fill, stroke: "none" }],
    cloneNode: () => ({ classList: copy }),
  });
  const pages = [
    element({ icon: icon("rgb(0, 0, 0)") }, "Scenes", [element({ href: "/scenes" })]),
    element({ id: "binge-nav", icon: icon('url("#dui-two-colours")') }, "Binge", [
      element({ href: "/plugin/binge?start=1" }),
    ]),
  ];
  const logo = element({ class: "navbar-brand", href: "/" }, "Stash");
  const buttons = [
    element({}, "", [element({ id: "dui-theme-menu", title: "Theme" })]),
    element({ title: "Help" }),
    element({ href: "/plugins/multiscreen", title: "DirtyMultiscreen (14 scenes)" }, "14"),
    element({}, "", []),
  ];
  const read = extra => {
    const document = {
      querySelectorAll: selector =>
        selector.includes(":first-child") ? pages : selector.includes("brand") ? [logo] : [...buttons, ...extra],
    };
    const globals = { document, CSS: { escape: value => value }, getComputedStyle: part => part };
    const { readMenu } = runSource("DirtyUI", "src/menu.ts", globals);
    const menu = readMenu();
    const pairs = list => Array.from(list, ({ selector, name }) => [selector, name]);
    // The bar's own icon is drawn again with every theme.
    assert.deepEqual([...menu.pages[1].icon.classList], []);
    // Away from the bar only this says that the styles gave it two colours there.
    assert.deepEqual([...menu.pages[2].icon.classList], ["dui-two-colours"]);
    return [pairs(menu.pages), pairs(menu.buttons)];
  };
  const [shownPages, shownButtons] = read([]);
  assert.deepEqual(shownPages, [
    ['[href="/"]', "Stash"],
    ['[href="/scenes"]', "Scenes"],
    ["#binge-nav", "Binge"],
  ]);
  // Without a New button on this page it is still listed, and an entry without a name is not.
  assert.deepEqual(shownButtons, [
    ['[data-action="new"]', "New"],
    ["#dui-theme-menu", "Theme"],
    ['[title="Help"]', "Help"],
    ['[href="/plugins/multiscreen"]', "DirtyMultiscreen"],
  ]);
  const newButton = element({}, "New", [element({ href: "/scenes/new" }), element({ "data-action": "new" })]);
  assert.deepEqual(
    read([newButton])[1].filter(([, name]) => name === "New"),
    [['[data-action="new"]', "New"]],
  );
});

test("a moved menu entry takes the other one's place, and one that is missing right now is not forgotten", () => {
  const { inOrder, moveEntry } = runSource("DirtyUI", "src/menu.ts", {});
  const entry = (selector, fixed) => ({ selector, name: selector, icon: null, fixed });
  const pages = ["stash", "scenes", "images", "tags"].map(name => entry(name, name === "stash"));
  const buttons = ["new", "help"].map(name => entry(name));
  const move = (order, from, to) => {
    const groups = [pages, buttons].map(group => inOrder(group, order));
    return Array.from(moveEntry(groups, order, from, to));
  };
  assert.deepEqual(move([], "tags", "scenes"), ["tags", "scenes", "images", "new", "help"]);
  assert.deepEqual(move([], "scenes", "images"), ["images", "scenes", "tags", "new", "help"]);
  const stored = ["tags", "gone", "scenes", "images", "new", "help"];
  assert.deepEqual(move(stored, "help", "new"), ["tags", "scenes", "images", "help", "new", "gone"]);
  // The Stash button stays first, and an entry stays in its own part of the bar.
  assert.deepEqual(move([], "scenes", "stash"), ["scenes", "images", "tags", "new", "help"]);
  assert.deepEqual(move([], "scenes", "help"), ["scenes", "images", "tags", "new", "help"]);
  // A new plugin's entry comes after the ordered ones.
  const names = inOrder([...pages, entry("binge")], ["tags", "images", "scenes"]).map(item => item.name);
  assert.deepEqual(Array.from(names), ["stash", "tags", "images", "scenes", "binge"]);
});

test("hiding the donation button asks about donating, and hides it whatever the answer", () => {
  const { createRenderer, element, find, findAll, text } = require("./ui_harness");
  const renderer = createRenderer();
  const react = { Dialog: "dialog", Button: "button" };
  const PluginApi = { React: { ...renderer.hooks, createElement: element, Fragment: "fragment" }, libraries: {} };
  const document = { documentElement: { classList: { toggle() {}, remove() {} } } };
  const { MenuEntries } = runSource("DirtyUI", "src/components/MenuEntries.tsx", {
    window: { PluginApi, DirtyPlugins: { react } },
    document,
  });
  const page = "https://opencollective.com/stashapp";
  const donate = `[href="${page}"]`;
  const entries = [donate, '[title="Help"]'].map(selector => ({ selector, name: selector, icon: null }));
  let hidden = "";
  const props = { read: () => [entries], order: "", onHide: value => (hidden = value), onOrder() {} };
  const show = () => renderer.render(element(MenuEntries, { ...props, hidden }));
  const click = selector => find(show(), node => node.props?.["data-entry"] === selector).props.onClick();
  const dialog = () => find(show(), node => node.type === "dialog");

  click('[title="Help"]');
  assert.equal(dialog(), undefined, "other entries ask nothing");
  click(donate);
  assert.deepEqual(hidden.split("\n"), ['[title="Help"]', donate]);
  assert.match(text(dialog()), /^Did you consider donating\?/);
  assert.equal(find(dialog(), node => node.type === "a").props.href, page);
  const buttons = findAll(dialog(), node => node.type === "button");
  assert.deepEqual(
    buttons.map(button => text(button)),
    ["Yes"],
  );
  buttons[0].props.onClick();
  assert.equal(dialog(), undefined);
  assert(hidden.includes(donate));
  click(donate);
  assert.equal(hidden, '[title="Help"]');
  assert.equal(dialog(), undefined, "showing it again asks nothing");
});

test("the buttons of the running Dirty plugins are listed while their plugin leaves them out of the bar", async () => {
  const { createRenderer, element, find, findAll, text, events } = require("./ui_harness");
  const window = events();
  const stored = { dirtyRank: { showBattlesInMenu: false, other: 1 }, dirtyPlugins: {} };
  const renderer = createRenderer();
  const hub = {
    react: { NavIcon: "nav-icon" },
    captureUrl: to => to,
    graphql: async () => ({
      plugins: [
        { id: "dirtyPlugins", enabled: true },
        { id: "dirtyRank", enabled: true },
        { id: "dirtyStats", enabled: false },
      ],
    }),
    getPluginSettings: async id => ({ ...stored[id] }),
    configurePlugin: async (id, settings) => void (stored[id] = settings),
    notifyConfigurationChanged: pluginId =>
      window.emit("dirty-plugins:configuration-changed", { detail: { pluginId } }),
  };
  const PluginApi = { React: { ...renderer.hooks, createElement: element, Fragment: "fragment" }, libraries: {} };
  Object.assign(window, { PluginApi, DirtyPlugins: hub });
  const document = { documentElement: { classList: { toggle() {}, remove() {} } } };
  const { usePluginButtons, turnOn } = runSource("DirtyUI", "src/pluginButtons.ts", { window });
  const { MenuEntries } = runSource("DirtyUI", "src/components/MenuEntries.tsx", { window, document });
  const battles = '[href="/plugins/dirty-rank"]';
  const settings = '[href="/plugins/dirty-plugins"]';
  const help = { selector: '[title="Help"]', name: "Help", icon: null };
  const inBar = { selector: settings, name: "Dirty Plugins settings", icon: null };
  let turned;
  let hidden = "";
  function Panel() {
    const props = { read: () => [[], [help, inBar]], order: battles, hidden, onOrder() {} };
    const onTurnOn = button => (turned = turnOn(button));
    return element(MenuEntries, {
      ...props,
      buttons: usePluginButtons(),
      onHide: value => (hidden = value),
      onTurnOn,
    });
  }
  const show = () => renderer.render(element(Panel));
  const chips = () =>
    findAll(show(), node => node.props?.["data-entry"]).map(node => [text(node), node.props["aria-pressed"]]);
  const click = selector => find(show(), node => node.props?.["data-entry"] === selector).props.onClick();

  assert.deepEqual(chips(), [
    ["Help", true],
    ["Dirty Plugins settings", true],
  ]);
  await settled();
  // In the place its order gives it; a plugin that does not run has no button to show.
  assert.deepEqual(chips(), [
    ["DirtyRank performer battles", false],
    ["Help", true],
    ["Dirty Plugins settings", true],
    ["DirtyRank leaderboards", true],
  ]);
  assert.equal(find(show(), node => node.type === "nav-icon").props.name, "battles");
  click(battles);
  await turned;
  await settled();
  assert.deepEqual({ ...stored.dirtyRank }, { showBattlesInMenu: true, other: 1 });
  assert.equal(hidden, "");
  assert.deepEqual(chips()[0], ["DirtyRank performer battles", true]);
  // Hiding it again is DirtyUI's own choice and leaves the plugin's switch on.
  click(battles);
  assert.equal(hidden, battles);
  assert.equal(stored.dirtyRank.showBattlesInMenu, true);
  assert.deepEqual(chips()[0], ["DirtyRank performer battles", false]);
  // A switch in the plugin's own settings shows here as well.
  hidden = "";
  stored.dirtyPlugins = { showSettingsInMenu: false };
  hub.notifyConfigurationChanged("dirtyPlugins");
  await settled();
  assert.deepEqual(chips()[2], ["Dirty Plugins settings", false]);
  // Nav Hub shows the buttons in its own menu.
  window.NavHub = {};
  stored.dirtyPlugins.useNavHub = true;
  hub.notifyConfigurationChanged("dirtyPlugins");
  await settled();
  assert.equal(chips().length, 2);
});

test("each Dirty plugin's button has the switch of its plugin, and is on until it is turned off", async () => {
  const { createRenderer, element, events } = require("./ui_harness");
  const window = events();
  const ids = suite.constants.managedPluginIds;
  const renderer = createRenderer();
  const hub = {
    captureUrl: to => to,
    graphql: async () => ({ plugins: ids.map(id => ({ id, enabled: true })) }),
    getPluginSettings: async () => ({}),
  };
  Object.assign(window, { DirtyPlugins: hub, PluginApi: { React: { ...renderer.hooks, createElement: element } } });
  const { usePluginButtons } = runSource("DirtyUI", "src/pluginButtons.ts", { window });
  let buttons;
  const Probe = () => void (buttons = usePluginButtons());
  renderer.render(element(Probe));
  await settled();
  renderer.render(element(Probe));
  const switches = ids.flatMap(id =>
    Object.keys(require(`../schemas/${id}.settings.json`).settings)
      .filter(name => /^show.*InMenu$/.test(name))
      .map(name => `${id}.${name}`),
  );
  assert.deepEqual(Array.from(buttons, ({ plugin, setting }) => `${plugin}.${setting}`).sort(), switches.sort());
  for (const { plugin, setting, on } of buttons)
    assert.equal(on, require(`../schemas/${plugin}.settings.json`).settings[setting].default);
});

test("a button that its plugin shows again stays out of the menu that was not being edited", () => {
  const { shownIn } = runSource("DirtyUI", "src/menu.ts", {});
  const display = { menuPhone: true, menuHidden: "a\nb", menuPhoneHidden: "c" };
  assert.deepEqual({ ...shownIn(false, "b", display) }, { menuHidden: "a", menuPhoneHidden: "c\nb" });
  assert.deepEqual({ ...shownIn(true, "b", display) }, { menuPhoneHidden: "c", menuHidden: "a\nb" });
  assert.deepEqual({ ...shownIn(false, "b", { ...display, menuPhone: false }) }, { menuHidden: "a" });
});

/** Parts of a bar: each with the place and size the browser would give it. */
function barPart(offsetTop, offsetHeight = 34) {
  const attributes = new Set();
  const style = {};
  return {
    offsetTop,
    offsetHeight,
    attributes,
    style: { ...style, setProperty: (name, value) => (style[name] = value), read: name => style[name] },
    toggleAttribute: (name, on) => attributes[on ? "add" : "delete"](name),
    removeAttribute: name => attributes.delete(name),
  };
}

function bars(wide) {
  const HTMLElement = { [Symbol.hasInstance]: value => typeof value?.offsetTop === "number" };
  const window = { matchMedia: () => ({ matches: wide }) };
  return runSource("DirtyUI", "src/menu.ts", { window, HTMLElement });
}

test("pages that wrap below the bar's first row are folded, and shown again once they fit", () => {
  const { foldEntries } = bars(true);
  const button = barPart(0);
  // Entries in one row are not all as high; a hidden one has no height.
  const entries = [barPart(4), barPart(0, 42), barPart(0, 0), barPart(50), barPart(92, 30)];
  const list = Object.assign(barPart(0), { children: [...entries, button] });
  assert.equal(foldEntries(list, button), true);
  assert.deepEqual(
    entries.map(entry => entry.attributes.has("data-dui-below")),
    [false, false, false, true, true],
  );
  assert(list.attributes.has("data-dui-folded"));
  assert.equal(list.style.read("--dui-menu-row"), "42px");
  assert.equal(list.style.read("--dui-menu-rest"), "80px");
  for (const entry of entries) entry.offsetTop = 0;
  assert.equal(foldEntries(list, button), false);
  assert(![list, ...entries].some(part => part.attributes.size));
  // Stash's own folded menu puts its pages in rows, which all stay visible.
  entries[3].offsetTop = 50;
  assert.equal(bars(false).foldEntries(list, button), false);
});

test("buttons leave a narrow bar when they do not fit beside the logo", () => {
  const crowded = (wide, buttonsTop) => {
    const parts = { ".navbar-brand": barPart(4, 42), ".navbar-buttons": barPart(buttonsTop, 64) };
    const bar = Object.assign(barPart(0), { querySelector: name => parts[name] });
    bar.attributes.add("data-dui-crowded");
    bars(wide).foldButtons(bar);
    return bar.attributes.has("data-dui-crowded");
  };
  assert.equal(crowded(false, 45), true);
  assert.equal(crowded(false, 0), false);
  assert.equal(crowded(true, 45), false);
});

/** Draws a list of cards as React does: each layout effect runs before the page is shown, and may draw again. */
function cardList(settings = {}) {
  const document = { querySelectorAll: () => [] };
  const cells = [];
  const drawn = [];
  let at = 0;
  let effects = [];
  let stale = false;
  const cell = make => (cells[at++] ||= make());
  const hooks = {
    ...React,
    cloneElement: (node, props) => ({ ...node, props: { ...node.props, ...props } }),
    useRef: current => cell(() => ({ current })),
    useState: first => {
      const state = cell(() => ({ value: typeof first === "function" ? first() : first }));
      return [state.value, value => ((stale ||= value !== state.value), (state.value = value))];
    },
    useLayoutEffect: (run, needs) => {
      const effect = cell(() => ({}));
      if (!effect.needs || needs.some((need, index) => need !== effect.needs[index])) effects.push(run);
      effect.needs = needs;
    },
  };
  const page = new Set();
  const last = {};
  // A card that is not drawn yet makes its whole line taller.
  const getComputedStyle = ({ style: { width, alignSelf } }) => ({
    ...{ width, margin: "1px", borderRadius: "0px" },
    height: alignSelf ? "90px" : "300px",
  });
  const { CardRow } = runSource(
    "DirtyUI",
    "src/components/CardRow.tsx",
    { document, getComputedStyle, window: { PluginApi: { React: hooks } } },
    { external: ["../display"], modules: { "../display": { useDisplay: () => settings } } },
  );
  /** What is shown of a list for which Stash gives `width`, in a row that is `room` wide with that many cards in it. */
  const show = (width, room, { name = "cardWidth", count = 40, kind = "performer", more = () => ({}) } = {}) => {
    const cards = Array.from({ length: count }, (_, id) => ({
      type: "card",
      key: id,
      props: { [name]: width, id, ...more(id) },
    }));
    const starts = [];
    const ref = { current: null };
    const row = { type: "div", ref, props: { className: "row", children: cards } };
    for (let turn = 0; turn < 9; turn++) {
      at = 0;
      effects = [];
      stale = false;
      const node = CardRow({ kind, row });
      const shown = node.type === "div" ? node : node.props.children[0];
      const inside = shown.props.children || [];
      if (inside.length) drawn.push(inside[0].props[name]);
      if (inside.length) starts.push(shown.props.style);
      const style = { setProperty: (property, value) => (last.set[property] = value) };
      const full = () => inside.length > 4 || style.minHeight === "200vh";
      ref.current = {
        style,
        getBoundingClientRect: () => ({ width: room(full()) }),
        querySelector: () => (inside.length ? { style: { width: inside[0].props[name] + "px" } } : null),
        closest: () => ({
          toggleAttribute: (attribute, on) => page[on ? "add" : "delete"](attribute),
          removeAttribute: attribute => page.delete(attribute),
        }),
      };
      Object.assign(last, { cards: inside, start: starts[0], set: {} });
      for (const effect of effects) effect();
      assert.equal(style.minHeight || "", "", "nothing stays on Stash's row");
      if (!stale) return inside.map(card => card.props[name]);
    }
    return assert.fail("the list never settles");
  };
  return { drawn, last, page, show, leave: () => (cells.length = 0) };
}

test("a row starts with the size its cards had last time", () => {
  const list = cardList({ filterEndless: true });
  const room = () => 1500;
  const size = { "--dui-card-height": "90px", "--dui-card-margin": "1px", "--dui-card-radius": "0px" };
  const [width] = list.show(320, room);
  assert.equal(list.last.start, undefined);
  assert.deepEqual(list.last.set, { "--dui-card-width": width + "px", ...size });
  // More cards of the same width are not measured, and the next list of its kind has the size before they are there.
  list.show(320, room, { count: 80 });
  assert.deepEqual(list.last.set, {});
  list.leave();
  list.show(320, room);
  assert.deepEqual({ ...list.last.start }, { "--dui-card-width": width + "px", ...size });
  list.leave();
  list.show(320, room, { kind: "scene" });
  assert.equal(list.last.start, undefined);
  // Without infinite scrolling every card is drawn.
  const whole = cardList();
  whole.show(320, room);
  assert.deepEqual([whole.last.start, whole.last.set], [undefined, {}]);
});

test("a card is built again only when something about it changed", () => {
  const list = cardList();
  const calls = [];
  const draw = (turn, count, selected) =>
    list.show(320, () => 1500, {
      count,
      more: id => ({ selected: id === selected, onSelectedChanged: on => calls.push([turn, id, on]) }),
    });
  draw("first", 40);
  const before = list.last.cards;
  draw("second", 80);
  assert.equal(list.last.cards.length, 80);
  assert(before.every((card, index) => card === list.last.cards[index]));
  // The card of before calls what Stash gave last, which knows of all cards.
  before[3].props.onSelectedChanged(true);
  assert.deepEqual(calls, [["second", 3, true]]);
  draw("third", 80, 5);
  assert.deepEqual(
    before.flatMap((card, index) => (card === list.last.cards[index] ? [] : [index])),
    [5],
  );
  assert.equal(list.last.cards[5].props.selected, true);
});

test("cards have the width that fills their row before Stash has measured it", () => {
  const list = cardList();
  const page = full => (full ? 1485 : 1500);
  // 1455 pixels of room take four performers of at most 470, as Stash will find a moment later.
  assert.deepEqual(new Set(list.show(470, page)), new Set([353.75]));
  assert.deepEqual(list.drawn, [353.75], "the first list on a page draws its cards once");
  assert.equal(list.show(353.75, page)[0], 353.75);
  // From then on every width is Stash's own, also one that equals its first guess.
  assert.equal(list.show(281, page)[0], 281);
  assert.equal(list.show(470, page)[0], 470);
  // The next list knows its room at once; one that is narrower is still right before it is shown.
  list.leave();
  list.drawn.length = 0;
  assert.equal(list.show(340, page, { name: "width" })[0], 281);
  assert.deepEqual(list.drawn, [281]);
  list.leave();
  list.drawn.length = 0;
  assert.equal(list.show(340, () => 1030, { name: "width" })[0], 323.3333333333333);
  assert.equal(list.drawn.length, 2);
});

test("a list is left as Stash made it where its row cannot be measured", () => {
  // Phones give no width, a hidden list has no room, and few cards bring no scroll bar.
  assert.deepEqual(
    cardList().show(undefined, () => 375, { count: 2 }),
    [undefined, undefined],
  );
  assert.deepEqual(
    cardList().show(470, () => 0, { count: 2 }),
    [470, 470],
  );
  assert.deepEqual(
    cardList().show(470, full => (full ? 1485 : 1500), { count: 0 }),
    [],
  );
  assert.deepEqual(
    cardList().show(470, full => (full ? 1485 : 1500), { count: 2 }),
    [357.5, 357.5],
  );
});

/** Places cards with pictures of these shapes, their height for their width, in columns of 100 pixels. */
function placed(shapes, count, before, seen, kind = "performer") {
  const { PICTURES, placeCards } = runSource("DirtyUI", "src/masonryPlaces.ts");
  const bricks = shapes.map(shape => ({ shape, below: 0 }));
  const { places, height } = placeCards(bricks, { count, width: 100, gap: 0, rowGap: 0 }, PICTURES[kind], before, seen);
  const cards = [];
  for (const place of places) cards[place.index] = [place.column, place.span, Math.round(place.top)];
  return { places, height, cards };
}

/** The largest gap or overlap between the cards of a column. */
function worstGap(places, count) {
  const columns = Array.from({ length: count }, () => []);
  for (const place of places)
    for (let column = place.column; column < place.column + place.span; column++) columns[column].push(place);
  return Math.max(
    ...columns.flatMap(cards =>
      cards
        .sort((a, b) => a.top - b.top)
        .map((card, index) => Math.abs(card.top - (index ? cards[index - 1].top + cards[index - 1].picture : 0))),
    ),
  );
}

test("masonry puts every card under the shortest column", () => {
  const { masonryColumns, PICTURES } = runSource("DirtyUI", "src/masonryPlaces.ts");
  const columnsIn = kind => [2000, 1000, 700, 345, 100].map(room => masonryColumns(room, 5, PICTURES[kind]));
  const columnsOf = shapes => placed(shapes, 3).cards.map(([column]) => column);
  assert.deepEqual(columnsOf([2.4, 1.6, 0.9, 1.5]), [0, 1, 2, 2]);
  // Columns that end nearly together are filled from the first one, so the order is easy to follow.
  assert.deepEqual(columnsOf([1.5, 1.4, 1.3, 1]), [0, 1, 2, 0]);
  // The chosen number of columns is the most there are.
  assert.deepEqual(columnsIn("performer"), [5, 5, 4, 2, 1]);
  assert.deepEqual(columnsIn("scene"), [5, 4, 2, 1, 1], "a cover needs more room");
});

test("masonry gives a scene's usual cover one column and only a much wider one two", () => {
  const usual = 0.5625;
  const { cards } = placed([usual, usual, usual, 0.66, 1.5, 0.42], 6, undefined, undefined, "scene");
  assert.deepEqual(
    cards.map(([column, span]) => [column, span]),
    [0, 1, 2, 3, 4, 5].map(column => [column, 1]),
  );
  // Below three covers that end alike, one of 3:1 takes two columns; where there is only one it takes that.
  assert.deepEqual(placed([usual, usual, usual, 0.333], 3, undefined, undefined, "scene").cards[3], [0, 2, 56]);
  assert.deepEqual(placed([usual, 0.333], 1, undefined, undefined, "scene").cards[1], [0, 1, 56]);
  // Covers as they are in a library: most are 16:9, some 3:2 or 4:3, and few very wide or tall.
  const library = Array.from({ length: 400 }, (_, index) =>
    index % 60 === 7 ? 0.333 : index % 90 === 11 ? 1.5 : index % 9 === 4 ? 0.667 : index % 31 === 5 ? 0.75 : usual,
  );
  for (const count of [2, 3, 4, 6]) {
    const { places, height } = placed(library, count, undefined, undefined, "scene");
    assert.equal(places.length, 400);
    assert(worstGap(places, count) < 1.5, "gap in " + count);
    const wide = places.filter(({ shape }) => shape === 0.333);
    assert(wide.filter(({ span }) => span === 2).length >= wide.length - 1, "wide covers in " + count);
    assert(places.filter(({ shape }) => shape > 0.4).every(({ span }) => span === 1));
    assert(height > 0);
  }
});

test("masonry gives wide pictures several columns, by their shape", () => {
  const spanOf = (shape, count) => placed([shape], count).cards[0][1];
  // 1:1, 4:3, 3:2, 16:9 and 3:1.
  assert.deepEqual(
    [1, 0.75, 0.667, 0.5625, 0.333].map(shape => spanOf(shape, 5)),
    [1, 2, 2, 2, 3],
  );
  // Never more than there are.
  assert.deepEqual([spanOf(0.333, 2), spanOf(0.333, 1), spanOf(0.5625, 1)], [2, 1, 1]);
  // It starts where two columns end alike, and waits for that while other cards go first.
  const { cards, places } = placed([1.5, 1, 0.5, 1.5, 1], 2);
  assert.equal(cards[2][1], 2);
  assert(places.map(({ index }) => index).indexOf(2) > 2);
});

test("masonry leaves no gaps between wide and tall pictures", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const mixes = {
    mixed: () => 0.3 + random() * 1.8,
    "mostly tall": () => (random() < 0.15 ? 0.5625 : 1.3 + random() * 0.4),
    "all wide": () => 0.5625,
    panoramas: () => 0.3,
  };
  for (const [name, shape] of Object.entries(mixes))
    for (const count of [1, 2, 3, 5, 8]) {
      const shapes = Array.from({ length: 200 }, shape);
      const { places } = placed(shapes, count);
      const what = name + " in " + count;
      assert.equal(new Set(places.map(({ index }) => index)).size, 200, what);
      assert(worstGap(places, count) < 1.5, what);
      // What closes a gap is cut from the sides, and never much.
      assert(
        places.every(({ picture, own }) => picture >= own && picture <= own * 1.121),
        what,
      );
      // No column is left behind, not even without a card that would fill it alone.
      const ends = Array(count).fill(0);
      for (const { column, span, top, picture } of places)
        for (let at = column; at < column + span; at++) ends[at] = Math.max(ends[at], top + picture);
      assert(Math.max(...ends) - Math.min(...ends) < 560, what);
    }
});

test("masonry keeps cards where they are when more join the list or a shape becomes known", () => {
  const shapes = [1.5, 1.4, 0.5625, 1.2, 1.5, 1, 1.5, 1.3, 0.7, 1.5];
  const first = placed(shapes, 3);
  const more = placed([...shapes, 1.5, 0.5, 1.2, 1.5], 3, first.places);
  // Only a wide one at the very end, which had nothing to wait for, may still move.
  const settled = first.places.filter(({ isLast }) => !isLast);
  assert(settled.length >= 8);
  for (const { index, top, picture } of settled) {
    const now = more.places.find(place => place.index === index);
    assert.deepEqual([now.column, now.top, now.picture], [first.cards[index][0], top, picture]);
  }
  // The first picture turns out to be low: what was seen stays in its columns, the rest is placed anew.
  const seen = 200;
  const changed = placed([1, ...shapes.slice(1)], 3, first.places, seen);
  for (const { index, top, column, span } of first.places)
    if (top < seen) assert.deepEqual(changed.cards[index].slice(0, 2), [column, span]);
  assert(worstGap(changed.places.filter(({ span }) => span === 1).slice(0, 3), 3) < 1.5);
});

/** A row whose cards have 20 pixels of text under their pictures. */
function brickRow({ width = 1030, known = {}, top = 100, scale = 1, returningTo = () => 0 } = {}) {
  const stored = { dirtyUIShapes: JSON.stringify(known) };
  const observed = new Set();
  const listeners = {};
  const styled = () => {
    const style = { setProperty: (name, value) => (style[name] = value), removeProperty: name => delete style[name] };
    return style;
  };
  const row = {
    style: styled(),
    children: [],
    width,
    clientWidth: width,
    isConnected: true,
    get offsetWidth() {
      return this.width;
    },
  };
  Object.assign(row, {
    getBoundingClientRect: () => ({ width: row.width * scale, top }),
    addEventListener: (name, listener) => (listeners[name] = listener),
    removeEventListener: name => delete listeners[name],
  });
  const card = (key, later) => {
    const image = { style: styled() };
    const asked = [];
    const node = { key, isConnected: true, style: styled(), text: 20 };
    return Object.assign(node, {
      classList: { contains: name => later && name === "dui-later" },
      getBoundingClientRect: () => ({ height: (parseFloat(image.style.height) + node.text) * scale }),
      querySelector: selector => (asked.push(selector), image),
      asked,
    });
  };
  let tell;
  class ResizeObserver {
    constructor(callback) {
      tell = callback;
    }
    observe = node => observed.add(node);
    unobserve = node => observed.delete(node);
    disconnect = () => observed.clear();
  }
  const cells = [];
  let at = 0;
  const hooks = { ...React, useRef: current => (cells[at++] ||= { current }), useLayoutEffect: run => run() };
  const clock = { now: 0 };
  const window = {
    innerHeight: 1000,
    PluginApi: { React: hooks },
    requestAnimationFrame: run => run(),
    cancelAnimationFrame: () => {},
    // What was learned is stored at once; looking at pictures and the end of the wait for them come when a test wants it.
    setTimeout: (run, delay) => (delay === 1000 ? run() : (clock[delay < 100 ? "look" : "end"] = run)),
    clearTimeout: () => {},
  };
  const images = [];
  class Image {
    constructor() {
      images.push(this);
    }
  }
  const performance = { now: () => clock.now };
  const localStorage = { getItem: key => stored[key], setItem: (key, value) => (stored[key] = value) };
  const globals = { window, localStorage, ResizeObserver, performance, Image };
  const { useMasonry } = runSource("DirtyUI", "src/masonry.ts", globals, {
    external: ["./goingBack"],
    modules: { "./goingBack": { returningTo } },
  });
  /** Shows these cards, with those of them `later` that are not built, and tells their sizes as a browser does. */
  const show = (keys, { later = [], pictures = [], ...more } = {}) => {
    at = 0;
    const before = new Map(row.children.map(node => [node.key + node.classList.contains("dui-later"), node]));
    row.children = (keys || row.children.map(node => node.key)).map(
      key => before.get(key + later.includes(key)) || card(key, later.includes(key)),
    );
    useMasonry(
      () => row,
      keys && { kind: "performer", keys, pictures, most: 5, width: 190, gap: 0, rowGap: 10, ...more },
    );
    if (observed.size) tell([...observed].map(target => ({ target })));
  };
  const places = () => row.children.map(({ style }) => [style.left, style.top].map(parseFloat));
  const load = (key, naturalWidth, naturalHeight) => {
    const target = { naturalWidth, naturalHeight, matches: () => true };
    target.closest = () => row.children.find(node => node.key === key);
    listeners.load({ target });
  };
  const pictureOf = index => parseFloat(row.children[index].querySelector().style.height);
  return { row, show, places, pictureOf, load, images, clock, stored, observed, listeners, tell: nodes => tell(nodes) };
}

test("masonry places the cards of a row and follows it", () => {
  const list = brickRow({ known: { a: 1, b: 2, c: 1.5 } });
  list.show(["a", "b", "c", "d", "e", "f"]);
  // 1000 pixels of room for five columns, and 20 pixels of text under each picture.
  assert.equal(list.row.style["--dui-brick"], "200px");
  assert.deepEqual(list.places(), [
    [15, 0],
    [215, 0],
    [415, 0],
    [615, 0],
    [815, 0],
    [15, 230],
  ]);
  assert.deepEqual([list.pictureOf(0), list.pictureOf(1), list.row.style.height], [200, 400, "560px"]);
  // A narrower window has fewer columns.
  list.row.width = list.row.clientWidth = 530;
  list.tell([{ target: list.row }]);
  assert.equal(parseInt(list.row.style["--dui-brick"]), 166);
  assert.deepEqual(new Set(list.places().map(([left]) => Math.round(left))), new Set([15, 182, 348]));
  // Fewer cards than columns stand in the middle, and phones have the whole row.
  const few = brickRow();
  few.show(["a", "b"]);
  assert.deepEqual(few.places(), [
    [315, 0],
    [515, 0],
  ]);
  const phone = brickRow({ width: 345 });
  phone.show(["a", "b"], { width: undefined, most: 0 });
  assert.deepEqual(phone.places(), [
    [0, 0],
    [172.5, 0],
  ]);
  // Stash's own size of cards tells the number of columns when none is chosen.
  const stash = brickRow();
  stash.show(["a", "b", "c", "d"], { width: 240, most: 0 });
  assert.equal(stash.row.style["--dui-brick"], "250px");
  // Back to rows, nothing of it stays.
  const { style, children } = list.row;
  list.show(null);
  assert(!style.height && !style["--dui-brick"] && children.every(node => !node.style.left && !node.style.top));
  assert.equal(children[0].querySelector().style.height, undefined);
  assert.deepEqual([list.observed.size, list.listeners], [0, {}]);
});

test("masonry makes a wide card as wide as its columns with the space between them", () => {
  const list = brickRow({ known: { a: 0.5, b: 0.3, c: 1.5 } });
  list.show(["a", "b", "c", "d"], { gap: 20, later: ["b"] });
  // Five columns of 180 pixels.
  assert.deepEqual(
    list.row.children.map(({ style }) => style["--dui-brick"]),
    ["380px", "580px", undefined, undefined],
  );
  assert.deepEqual([list.pictureOf(0), list.row.children[1].style.height], [190, "194px"]);
  assert.deepEqual(list.places().slice(0, 2), [
    [25, 0],
    [425, 0],
  ]);
  // Its columns end at 220 and 224 pixels, so the next two follow below from the first one.
  assert.deepEqual(list.places()[2], [25, 220]);
});

test("a card whose text needs more room moves only what is below it", () => {
  const list = brickRow();
  const keys = Array.from("abcdefg");
  list.show(keys);
  assert.deepEqual(
    [list.places()[5], list.places()[6]],
    [
      [15, 330],
      [215, 330],
    ],
  );
  list.row.children[0].text = 50;
  list.tell([{ target: list.row.children[0] }]);
  assert.deepEqual(
    [list.places()[5], list.places()[6]],
    [
      [15, 360],
      [215, 330],
    ],
  );
});

test("a new list in masonry waits for the shapes of its first pictures", async () => {
  const list = brickRow({ known: { a: 0.8 } });
  const keys = Array.from("abcdefghijklmnopqrstuvwxyz0123456789");
  const pictures = keys.map(key => "/" + key);
  list.show(keys, { pictures, most: 1, later: keys.slice(1) });
  const paths = list.images.map(({ src }) => src);
  // One column of cards 1520 pixels high in a window of 1000: those of the next four windows are asked for.
  assert.deepEqual(paths, ["/b", "/c", "/d"]);
  // "a" ends within the window and "b" follows it, so nothing is shown before "b" is known.
  assert.equal(list.row.style.visibility, "hidden");
  const answer = async (index, naturalWidth, naturalHeight) => {
    if (naturalWidth) Object.assign(list.images[index], { naturalWidth, naturalHeight }).onload();
    else list.images[index].onerror();
    await new Promise(setImmediate);
  };
  await answer(1, 1000, 1200);
  // Shapes that are known by then place the cards before anything is shown; no picture is asked for twice.
  assert.equal(new Set(list.images.map(({ src }) => src)).size, list.images.length);
  assert.deepEqual(
    [list.places()[1], list.places()[3]],
    [
      [15, 830],
      [15, 3590],
    ],
  );
  await answer(0);
  assert.equal(list.row.style.visibility, "");

  // A slow picture does not keep the list hidden, and what is known already does not wait at all.
  const slow = brickRow();
  slow.show(["a"], { pictures: ["/a"] });
  assert.equal(slow.row.style.visibility, "hidden");
  slow.clock.now = 700;
  slow.clock.end();
  assert.equal(slow.row.style.visibility, "");
  const known = brickRow({ known: { a: 0.5 } });
  known.show(["a"], { pictures: ["/a"] });
  assert.deepEqual([known.row.style.visibility, known.images.length], ["", 0]);
});

test("on the way back masonry has every card where it was", () => {
  let returning = 0;
  const known = { a: 1, b: 1, c: 1.5, d: 1.2, e: 1.5, f: 1.1, g: 1.4 };
  const list = brickRow({ known, returningTo: () => returning });
  const keys = Array.from("abcdefg");
  list.show(keys);
  // This picture turned out much higher while it was on the screen, where cards stay in their column.
  list.load("a", 100, 240);
  const before = list.places();
  const leave = () => {
    list.show(null);
    list.row.children = [];
  };
  leave();
  // The rest of the list may still have to be read.
  returning = 4;
  list.show(keys.slice(0, 5));
  assert.deepEqual(list.places(), before.slice(0, 5));
  list.show(keys);
  assert.deepEqual(list.places(), before);
  leave();
  returning = 0;
  list.show(keys);
  assert.notDeepEqual(list.places(), before, "opened anew, the list fills its columns evenly");
});

test("scenes in masonry have their covers' shapes, kept apart from the performers'", () => {
  const list = brickRow({ known: { 1: 2 } });
  list.show(["1", "2"], { kind: "scene", most: 4, width: 260 });
  // Performer 1 has a high picture, but the cover of scene 1 is not known yet and counts as 16:9.
  const usual = 250 * (9 / 16);
  assert.deepEqual([list.pictureOf(0), list.pictureOf(1)], [usual, usual]);
  assert.deepEqual([...new Set(list.row.children[0].asked)].includes(".scene-card-preview"), true);
  list.load("1", 300, 200);
  assert.deepEqual(JSON.parse(list.stored.dirtyUISceneShapes), { 1: [0.667, ""] });
  assert.deepEqual(JSON.parse(list.stored.dirtyUIShapes), { 1: 2 });
});

test("masonry drawn smaller, as in the settings' preview, has the same places", () => {
  const placesAt = scale => {
    const list = brickRow({ known: { a: 1, b: 2, c: 1.5 }, scale });
    list.show(["a", "b", "c", "d", "e", "f"]);
    return list.places();
  };
  assert.deepEqual(placesAt(0.6), placesAt(1));
});

test("a picture that comes late moves no card that was in view", () => {
  const keys = ["a", "b", "c", "d", "e", "f"];
  const shown = top => {
    const list = brickRow({ top });
    list.show(keys);
    const before = list.places();
    list.load("a", 300, 600);
    return { list, before };
  };
  // At the top of a list, where nothing was scrolled yet, the picture gets its own shape.
  assert.equal(shown(100).list.pictureOf(0), 400);
  // Further down it fills the place that the card already has, and the shape is kept for the next time.
  const { list, before } = shown(-500);
  assert.equal(list.pictureOf(0), 300);
  assert.deepEqual(list.places(), before);
  assert.deepEqual(JSON.parse(list.stored.dirtyUIShapes), { a: [2, ""] });
});

test("masonry remembers the shapes of pictures", () => {
  const list = brickRow({ known: { b: 1, c: 9 } });
  list.show(["a", "b", "c", "d"], { later: ["b", "c", "d"] });
  // An empty place is as high as its picture, at most two and a half times its width, and else as most are.
  assert.deepEqual(
    list.row.children.map(({ style }) => style.height),
    [undefined, "220px", "520px", "320px"],
  );
  // A picture that was replaced has another shape, and one without a size of its own teaches nothing.
  list.load("a", 400, 500);
  assert.equal(list.pictureOf(0), 250);
  list.load("d", 0, 0);
  assert.deepEqual(JSON.parse(list.stored.dirtyUIShapes), { b: [1, ""], c: [9, ""], a: [1.25, ""] });
});

test("masonry knows a shape before the whole picture is there", async () => {
  const list = brickRow();
  list.show(["a"], { pictures: ["/a?t=5"] });
  list.clock.look();
  assert.equal(list.row.style.visibility, "hidden", "nothing of the picture has come yet");
  Object.assign(list.images[0], { naturalWidth: 1600, naturalHeight: 900 });
  list.clock.look();
  await new Promise(setImmediate);
  assert.deepEqual([list.row.style.visibility, list.row.children[0].style["--dui-brick"]], ["", "400px"]);
  assert.deepEqual(JSON.parse(list.stored.dirtyUIShapes), { a: [0.563, "5"] });
  // Its end tells nothing new, and neither does a picture that cannot be read after all.
  list.images[0].onload();
  list.show(["a"], { pictures: ["/a?t=5"] });
  assert.equal(list.images.length, 1);
});

test("a wide picture that comes late gets its columns until the list is scrolled", async () => {
  const keys = Array.from("abcdefgh");
  const widthAt = async top => {
    const list = brickRow({ top, known: Object.fromEntries(keys.filter(key => key !== "c").map(key => [key, 1.5])) });
    const pictures = keys.map(key => (key === "c" ? "/c" : undefined));
    list.show(keys, { pictures });
    list.clock.now = 700;
    list.clock.end();
    const before = list.places();
    assert.equal(list.row.style.visibility, "");
    Object.assign(list.images[0], { naturalWidth: 1600, naturalHeight: 900 }).onload();
    await new Promise(setImmediate);
    assert.deepEqual(list.places().slice(0, 2), before.slice(0, 2), "the cards before it stay");
    return list.row.children[2].style["--dui-brick"];
  };
  assert.deepEqual([await widthAt(100), await widthAt(-500)], ["400px", undefined]);
});

test("a picture that was replaced counts as a new one in masonry", async () => {
  // What DirtyUI 1.0.0 stored tells no version.
  for (const before of [[1.5, "1"], 1.5]) {
    const list = brickRow({ known: { a: before, b: [1.5, "7"] } });
    const pictures = ["/a?t=2&default=true", "/b?t=7"];
    list.show(["a", "b"], { pictures });
    assert.deepEqual([list.row.style.visibility, list.images.map(({ src }) => src)], ["hidden", [pictures[0]]]);
    Object.assign(list.images[0], { naturalWidth: 1000, naturalHeight: 500 }).onload();
    await new Promise(setImmediate);
    assert.deepEqual([list.row.style.visibility, list.row.children[0].style["--dui-brick"]], ["", "400px"]);
    assert.deepEqual(JSON.parse(list.stored.dirtyUIShapes), { a: [0.5, "2"], b: [1.5, "7"] });
  }
  // One that fails keeps the shape from before, and is not asked for again and again.
  const failed = brickRow({ known: { a: [1, "1"] } });
  failed.show(["a"], { pictures: ["/a?t=2"] });
  failed.images[0].onerror();
  await new Promise(setImmediate);
  assert.deepEqual([failed.row.style.visibility, failed.pictureOf(0), failed.images.length], ["", 200, 1]);
});

test("on the way back a replaced picture gets its new shape and the cards before it stay", async () => {
  let returning = 0;
  const keys = Array.from("abcdefghijkl");
  const known = Object.fromEntries(keys.map((key, index) => [key, [1.2 + (index % 4) / 10, "1"]]));
  const list = brickRow({ known, top: -500, returningTo: () => returning });
  const pictures = keys.map(key => `/${key}?t=1`);
  list.show(keys, { pictures });
  const before = list.places();
  list.show(null);
  list.row.children = [];
  returning = 6;
  const changed = pictures.with(6, "/g?t=2");
  list.show(keys, { pictures: changed });
  // Until the new picture is there, the list is as it was, and it does not hide.
  assert.deepEqual([list.places(), list.row.style.visibility], [before, ""]);
  Object.assign(list.images[0], { naturalWidth: 1000, naturalHeight: 600 });
  list.clock.look();
  await new Promise(setImmediate);
  assert.deepEqual(list.places().slice(0, 6), before.slice(0, 6));
  assert.equal(list.row.children[6].style["--dui-brick"], "400px", "the wide picture takes two columns");
  // It stays like that, also once the way back is over.
  const after = list.places();
  list.show(keys, { pictures: changed });
  returning = 0;
  list.show(keys, { pictures: changed });
  assert.deepEqual([list.places(), list.images.length], [after, 1]);
});

/** A long list with lazy loading: rows of one card, 100 pixels high, in a window that shows 500 of them. */
function lazyList(returningTo = () => 0) {
  const cells = [];
  let at = 0;
  let effects = [];
  let stale = false;
  let top = 0;
  const document = { activeElement: null };
  const watchers = new Set();
  const cell = make => (cells[at++] ||= make());
  const hooks = {
    ...React,
    useRef: current => cell(() => ({ current })),
    useState: first => {
      const state = cell(() => ({ value: typeof first === "function" ? first() : first }));
      const set = next => {
        const value = typeof next === "function" ? next(state.value) : next;
        stale ||= value !== state.value;
        state.value = value;
      };
      return [state.value, set];
    },
    useLayoutEffect: (run, needs) => {
      const effect = cell(() => ({}));
      if (!needs || !effect.needs || needs.some((need, index) => need !== effect.needs[index])) {
        effects.push(() => {
          effect.cleanup?.();
          effect.cleanup = run();
        });
      }
      effect.needs = needs;
    },
  };
  /** Tells which of its places are within its margin, as a browser does before it shows a frame. */
  class IntersectionObserver {
    constructor(tell, { rootMargin }) {
      Object.assign(this, { tell, margin: parseInt(rootMargin), seen: new Map() });
      watchers.add(this);
    }
    observe = place => this.seen.set(place, undefined);
    unobserve = place => this.seen.delete(place);
    disconnect = () => watchers.delete(this);
    look() {
      const changed = [...this.seen].flatMap(([target, before]) => {
        const start = row.children.indexOf(target) * 100;
        const isIntersecting = start >= 0 && start < top + 500 + this.margin && start + 100 > top - this.margin;
        this.seen.set(target, isIntersecting);
        return before === isIntersecting
          ? []
          : [{ target, isIntersecting, boundingClientRect: { height: target.height } }];
      });
      if (changed.length) this.tell(changed);
    }
  }
  const row = { children: [] };
  const window = { innerWidth: 1000, PluginApi: { React: hooks } };
  const { useNearCards } = runSource(
    "DirtyUI",
    "src/nearCards.tsx",
    { document, IntersectionObserver, window },
    { external: ["./goingBack"], modules: { "./goingBack": { returningTo } } },
  );
  let nodes = [];
  /** Draws until nothing changes any more. */
  const draw = (ids, { on = true, extra = 0, width = "300px", together } = {}) => {
    const cards = ids.map(id => ({ type: "card", key: id, props: {} }));
    for (let turn = 0; turn < 12; turn++) {
      do {
        at = 0;
        effects = [];
        stale = false;
        const before = new Map(nodes.map((node, index) => [node.key + node.type, row.children[index]]));
        nodes = useNearCards(() => row, cards, on, together);
        nodes = nodes.map((node, index) => ({ ...node, key: node.key ?? node.props.key ?? ids[index] }));
        row.children = nodes.map(node => {
          const place = before.get(node.key + node.type) || { height: 100, contains: other => other === place };
          return Object.assign(place, { id: node.key, style: { width: node.type === "card" ? width : "" } });
        });
        for (let more = 0; more < extra; more++) row.children.push({ style: {} });
        effects.forEach(effect => effect());
      } while (stale);
      watchers.forEach(watcher => watcher.look());
      if (!stale) break;
    }
    return nodes.filter(node => node.type === "card").map(node => node.key);
  };
  return { document, draw, row, watchers, nodes: () => nodes, scroll: to => (top = to) };
}
const ids = (from, to) => Array.from({ length: to - from }, (_, index) => "id" + (from + index));

test("lazy loading builds the cards near the window and empties those far from it", () => {
  const list = lazyList();
  const cards = ids(0, 200);
  // The window shows 5 cards, and the next 10 are ready.
  const first = list.draw(cards);
  assert.deepEqual(first.slice(0, 15), ids(0, 15));
  assert(first.length <= 40, "a new list builds no more than its first page");
  assert.equal(list.nodes().length, 200, "every card keeps its place");
  // Going back a little finds the cards still there; far away they are emptied.
  list.scroll(2000);
  assert.deepEqual(list.draw(cards), ids(0, 35).concat(first.slice(35)));
  list.scroll(10000);
  assert.deepEqual(list.draw(cards), ids(90, 115));
  // The card that the keyboard is on stays, wherever the window goes.
  list.document.activeElement = list.row.children[100];
  list.scroll(0);
  assert.deepEqual(list.draw(cards), [...ids(0, 15), "id100"]);
  // The next page only adds places.
  assert.deepEqual(list.draw(ids(0, 240)), [...ids(0, 15), "id100"]);
});

test("a list on its way back starts with the cards around its place", () => {
  let card = 120;
  const list = lazyList(() => card);
  const first = list.nodes;
  list.scroll(11800);
  assert.deepEqual(list.draw(ids(0, 200)), ids(108, 133));
  assert.equal(first().length, 200);
  // While only the first page has been read, its last cards are the nearest.
  const again = lazyList(() => card);
  again.scroll(3500);
  assert.deepEqual(again.draw(ids(0, 40)), ids(25, 40));
  card = 0;
  assert.deepEqual(lazyList(() => card).draw(ids(0, 200)), ids(0, 15));
});

test("cards can be built and emptied some at a time", () => {
  const list = lazyList();
  const cards = ids(0, 200);
  const first = list.draw(cards, { together: 4 });
  // The window and the next 10 cards take 15, which 4 groups of 4 cover.
  assert.deepEqual(first.slice(0, 16), ids(0, 16));
  list.scroll(3000);
  const next = list.draw(cards, { together: 4 });
  assert.deepEqual([next.at(0), next.at(-1)], ["id0", "id47"]);
  // Seven cards are far away by now, which is not enough yet; with the next ones they go.
  list.scroll(3700);
  assert(list.draw(cards, { together: 4 }).includes("id0"));
  list.scroll(3900);
  assert(!list.draw(cards, { together: 4 }).includes("id0"));
});

test("an emptied card leaves the room it had", () => {
  const list = lazyList();
  list.draw(ids(0, 100));
  list.row.children[3].height = 140;
  list.scroll(8000);
  list.draw(ids(0, 100));
  assert.equal(list.nodes()[3].props.style.height, 140);
  assert.equal(list.nodes()[60].props.style.height, undefined);
  // Cards of another width have other heights.
  list.draw(ids(0, 100), { width: "200px" });
  list.draw(ids(0, 100), { width: "200px" });
  assert.equal(list.nodes()[3].props.style.height, undefined);
});

test("a list with other cards starts from its first ones, and without lazy loading all are built", () => {
  const list = lazyList();
  list.scroll(5000);
  list.draw(ids(0, 100));
  list.scroll(0);
  assert.deepEqual(list.draw(ids(500, 600)).slice(0, 15), ids(500, 515));
  assert.equal(list.draw(ids(500, 600), { on: false }).length, 100);
  assert.equal(list.watchers.size, 0);
  // Something else between the cards: a place would not tell which card it is for.
  assert.equal(lazyList().draw(ids(0, 100), { extra: 1 }).length, 100);
});

test("every section of the settings is on one tab", () => {
  // The panel shows a section on the tab that the names of its settings start with.
  for (const { title, settings } of schema.sections) {
    const tabs = new Set(settings.map(name => /^(card|scene|performer|menu|filter|page)[A-Z]/.exec(name)?.[1]));
    assert(tabs.size === 1 && !tabs.has(undefined), title);
  }
});

test("Stash's slider for the size of cards goes where a number of columns was chosen", () => {
  const marked = (settings, kind) => {
    const list = cardList(settings);
    list.show(470, () => 1485, { kind });
    return list.page.has("data-dui-columns");
  };
  const settings = { sceneColumns: "6", performerColumns: "stash" };
  assert.deepEqual(
    ["scene", "performer", "tag"].map(kind => marked(settings, kind)),
    [true, false, false],
  );
  const css = fs.readFileSync(sourcePath("DirtyUI", "filters.css"), "utf8");
  assert.match(css, /\[data-dui-columns\] \.zoom-slider-container \{\s*display: none;/);
});

/** A menu bar of `width` with pages and buttons, and a filter bar whose search field alone gives way, down to 144. */
function filterBar({ width, pages = 227, buttons = 292, tools = 353, search = 336, top = 0, open = 0, swiped = 0 }) {
  const attributes = new Map();
  const style = {};
  const root = {
    setAttribute: (name, value) => {
      attributes.set(name, value);
      // Only a bar that is swiped can stand anywhere but at its start.
      if (!value.includes("swiped")) filters.scrollLeft = 0;
    },
    removeAttribute: name => attributes.delete(name),
  };
  const box = (left, right, from = top, height = 49) => ({
    getBoundingClientRect: () => ({ left, right, top: from, bottom: from + height, width: right - left, height }),
  });
  // The buttons have 4 pixels above and below them. An `open` menu makes the bar higher, away from its edge.
  const menu = {
    ...box(0, width, top && top - open, 49 + open),
    querySelectorAll: selector => [box(14, selector === ".navbar-brand" ? 0 : pages), box(0, 0)],
    querySelector: () => box(width - buttons, width, top + 4, 41),
  };
  const layout = () => {
    const [left, right] = [style["--dui-filters-left"], width - style["--dui-filters-right"]];
    const field = search && Math.max(144, Math.min(search, right - left - tools));
    const start = left + (right - left - field - tools) / 2;
    return [box(start, start + field), box(start + field, start + field + tools), box(0, 0)];
  };
  const filters = {
    scrollLeft: swiped,
    // On the page itself they would have every element of it styled again.
    style: { setProperty: (name, value) => (style[name] = parseFloat(value)) },
    get children() {
      return layout();
    },
    querySelector: () => (search ? { getBoundingClientRect: () => layout()[0].getBoundingClientRect() } : null),
  };
  const place = runSource("DirtyUI", "src/filterPlace.ts", { document: { documentElement: root } });
  return (centred = true, phone = false) => {
    place.placeFilters(menu, filters, centred, phone);
    const [right, height] = [style["--dui-filters-right"], style["--dui-filters-height"]];
    if (phone) return [attributes.get("data-dui-filters"), right, height, filters.scrollLeft];
    return attributes.has("data-dui-filters")
      ? [style["--dui-filters-left"], style["--dui-filters-right"], layout()[0].getBoundingClientRect().width]
      : null;
  };
}

test("the filter bar takes the free part of the menu bar, and stays above the list where that is too small", () => {
  // In the middle of the window while that costs the search field nothing, otherwise between pages and buttons.
  assert.deepEqual(filterBar({ width: 1485 })(), [308, 308, 336]);
  assert.deepEqual(filterBar({ width: 1485 })(false), [243, 308, 336]);
  assert.deepEqual(filterBar({ width: 1235 })(), [243, 308, 331]);
  assert.deepEqual(filterBar({ width: 1485, pages: 532 })(), [548, 308, 276]);
  assert.equal(filterBar({ width: 1000 })(), null);
  assert.equal(filterBar({ width: 1485, pages: 1100 })(), null);
  // Without a search field nothing gives way.
  assert.deepEqual(filterBar({ width: 1000, search: 0 })(), [308, 308, 0]);
  assert.equal(filterBar({ width: 880, search: 0 })(), null);
});

test("on a phone the filter bar is swiped where it does not fit, whatever the folded menu does", () => {
  const phone = options => filterBar({ pages: 340, buttons: 65, ...options })(true, true);
  assert.deepEqual(phone({ width: 390, top: 795 }), ["bottom swiped", 73, 49, 0]);
  assert.deepEqual(phone({ width: 390, top: 795, open: 225 }), ["bottom swiped", 73, 49, 0]);
  assert.deepEqual(phone({ width: 700, buttons: 330 }), ["top swiped", 338, 49, 0]);
  assert.deepEqual(phone({ width: 700, buttons: 330, open: 225 }), ["top swiped", 338, 49, 0]);
  // A press on one of its buttons has it measured again, which must not bring it back to its start.
  assert.deepEqual(phone({ width: 390, top: 795, swiped: 180 }), ["bottom swiped", 73, 49, 180]);
  assert.equal(phone({ width: 1100 })[0], "top");
  // Hardly anything of it would be seen.
  assert.equal(phone({ width: 390, buttons: 300 })[0], undefined);
});

test("the filter bar is kept in the menu bar only while the user wants it there", () => {
  const run = (menuFilters, menuPhoneFilters, matches = false) => {
    const attributes = new Set();
    const watched = [];
    const cleanups = [];
    const box = (left, right) => ({
      getBoundingClientRect: () => ({ left, right, top: 0, width: right - left, height: 49 }),
    });
    const menu = { ...box(0, 1485), querySelectorAll: () => [], querySelector: () => null };
    const filters = { children: [], querySelector: () => null, style: { setProperty() {} } };
    class Observer {
      observe = part => watched.push(part);
      disconnect = () => watched.splice(0);
    }
    const document = {
      createElement: () => ({}),
      querySelector: selector => (selector === ".top-nav" ? menu : filters),
      documentElement: {
        setAttribute: name => attributes.add(name),
        removeAttribute: name => attributes.delete(name),
      },
    };
    const state = [filters, () => {}];
    const hooks = { ...React, useState: () => state, useLayoutEffect: effect => cleanups.push(effect()) };
    const { FilterPlace } = runSource(
      "DirtyUI",
      "src/components/FilterPlace.tsx",
      {
        document,
        ResizeObserver: Observer,
        MutationObserver: Observer,
        window: { PluginApi: { React: hooks }, matchMedia: () => ({ matches }) },
      },
      {
        external: ["../display"],
        modules: { "../display": { useDisplay: () => ({ menuFilters, menuPhoneFilters, filterAlign: "center" }) } },
      },
    );
    assert.equal(FilterPlace(), null);
    const during = [attributes.size, watched.includes(menu) && watched.includes(filters)];
    for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
    return [...during, attributes.size, watched.length];
  };
  assert.deepEqual(run("menu", "list"), [1, true, 0, 0]);
  assert.deepEqual(run("list", "list"), [0, false, 0, 0]);
  // Computers and phones each have their own choice, and a window can become the other one at any time.
  assert.deepEqual(run("menu", "list", true), [0, true, 0, 0]);
  assert.deepEqual(run("list", "menu", true), [1, true, 0, 0]);
  assert.deepEqual(run("list", "menu"), [0, true, 0, 0]);
});

test("on a phone one button opens the rest of the bar above a list", () => {
  const attributes = new Set();
  const bar = { toggleAttribute: (name, on) => void (on ? attributes.add(name) : attributes.delete(name)) };
  let open = false;
  let found = null;
  const asked = [];
  const parentElement = { querySelector: selector => (asked.push(selector), bar) };
  // Its two states in the order they are made, and effects that run at once.
  const fake = () => {
    let states = 0;
    return {
      ...React,
      useRef: () => ({ current: { parentElement } }),
      useState: () => (states++ ? [open, value => (open = value)] : [found, value => (found = value)]),
      useLayoutEffect: run => void run(),
    };
  };
  const render = () => {
    const ReactDOM = { createPortal: (child, into) => ({ type: "portal", props: { children: [child], into } }) };
    const PluginApi = { React: fake(), ReactDOM, libraries: {} };
    const { MoreTools } = runSource("DirtyUI", "src/components/MoreTools.tsx", { window: { PluginApi } });
    return MoreTools().props.children.find(child => child?.type === "portal");
  };
  assert.equal(render(), undefined, "there is no bar yet");
  let portal = render();
  assert.equal(portal.props.into, bar);
  assert(
    asked.every(selector => selector.includes('[role="dialog"]')),
    "a dialog's bar is left alone",
  );
  const button = () => portal.props.children[0].props;
  assert.deepEqual([button()["aria-expanded"], button()["aria-label"], attributes.size], [false, "More tools", 0]);
  button().onClick();
  portal = render();
  assert.deepEqual([button()["aria-expanded"], button()["aria-label"], attributes.size], [true, "Fewer tools", 1]);
  button().onClick();
  render();
  assert.equal(attributes.size, 0);
});

test("DirtyUI paints Stash's pages only while the colours are its own", () => {
  const read = name => fs.readFileSync(sourcePath("DirtyUI", name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const gate = ':where(:root:not([data-dui~="pageColors:stash"])) {';
  const colors = read("stash-colors.css").trim();
  assert(colors.startsWith(gate) && colors.endsWith("}"));
  // Outside the gate there are only DirtyUI's own parts and properties.
  const own = read("dirtyUI.css").split("\n" + gate);
  assert.equal(own.length, 2);
  assert.doesNotMatch(own[0], /\n(body|\.btn|\.card|\.modal-content)\b/);
});

test("the Dirty Plugins tab and Stash's Interface page show one panel", () => {
  const location = { pathname: "/settings", search: "?tab=interface" };
  const { panels, patches } = start({ location });
  const tab = panels.dirtyUI({ plugin: { name: "DirtyUI" } });
  const [Interface] = patches.SettingsInterfacePanel.change({}, {}, null).props.children;
  const [panel] = Interface.type({}).props.children;
  assert.equal(panel.type, tab.type);
  assert.equal(panel.props.onShow, tab.props.onShow);
  location.search = "?tab=interface&plugin=dirtyUI";
  assert.equal(Interface.type({}), null, "the Dirty Plugins section already shows it");
});

test("every style that reads a setting names a real one", () => {
  const css = ["display.css", "dirtyUI.css", "filters.css"]
    .map(name => fs.readFileSync(sourcePath("DirtyUI", name), "utf8"))
    .join("");
  const read = [...css.matchAll(/\[data-dui~="(\w+):(\w+)"\]/g)];
  assert(read.length > 50);
  for (const [, name, value] of read) {
    if (["sceneRatingBy", "performerRatingBy"].includes(name)) {
      assert.equal(value, "own");
      continue;
    }
    if (name === "filterTools") {
      assert.equal(value, "own");
      continue;
    }
    const setting = schema.settings[name];
    assert(setting, name);
    const values = setting.options ? setting.options.map(option => String(option.value)) : ["true", "false"];
    assert(values.includes(value), name + ":" + value);
  }
  for (const [, name] of css.matchAll(/--dui-((?:card|scene|performer|filter)[A-Z]\w+)/g))
    assert.equal(schema.settings[name]?.type, name === "cardTitleCustom" ? "STRING" : "NUMBER", name);
});

test("every paint the styles use is on the page", () => {
  const css = fs.readFileSync(sourcePath("DirtyUI", "display.css"), "utf8");
  const [page] = start().added;
  const used = new Set([...css.matchAll(/url\("#([\w-]+)"\)/g)].map(([, id]) => id));
  assert.equal(used.size, 2);
  for (const id of used) assert(page.innerHTML.includes(`<linearGradient id="${id}"`), id);
});

test("a page starts with this browser's last theme and remembers the hub's", async () => {
  const page = start({ kept: { dirtyUITheme: "paper" }, ready: Promise.resolve("candy") });
  assert.deepEqual([...page.classes], ["dirty-ui-theme-paper"]);
  await settled();
  assert.equal(page.values.get("dirtyUITheme"), "candy");
  page.listeners.forEach(listener => listener("paper"));
  assert.equal(page.values.get("dirtyUITheme"), "paper");
});

test("without anything remembered or storage the hub decides", async () => {
  assert.equal(start().classes.size, 0);
  const refuse = () => {
    throw new Error("storage is blocked");
  };
  const blocked = start({
    storage: { getItem: refuse, setItem: refuse },
    ready: Promise.resolve("paper"),
    settings: Promise.resolve({ menuStyle: "icons" }),
  });
  await settled();
  assert.equal(blocked.classes.size, 0);
  assert.equal(blocked.shown().menuStyle, "icons");
});
