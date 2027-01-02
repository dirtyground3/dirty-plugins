"use strict";
const assert = require("node:assert/strict"),
  { requireSource } = require("./plugin_paths");
const SOURCES = {
  connections: "src/domain/connections.ts",
  context: "src/domain/context.ts",
  contexts: "src/contexts.ts",
  counts: "src/counts.ts",
  history: "src/domain/history.ts",
  items: "src/domain/items.ts",
  layout: "src/domain/layout.ts",
  links: "src/domain/links.ts",
  order: "src/domain/order.ts",
  playlists: "src/domain/playlists.ts",
  queries: "src/queries.ts",
  session: "src/domain/session.ts",
  settings: "src/domain/settings.ts",
};
const feature = name => requireSource("DirtyMultiscreen", SOURCES[name]);
const { createMultiscreenHarness } = require("./multiscreen_harness");
const h = createMultiscreenHarness(),
  settings = feature("settings"),
  queries = feature("queries").createQueries(h.hub);
const storedValues = h.storage;
global.window = h.window;
const contexts = feature("contexts").createContexts();
const a = {
  ...settings,
  ...queries,
  ...feature("order"),
  ...feature("playlists"),
  ...feature("context"),
  ...feature("items"),
  ...feature("history"),
};
const seeded = seed => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const plain = value => JSON.parse(JSON.stringify(value));
function customRows() {
  const custom = requireSource("DirtyMultiscreen", "src/domain/custom.ts");
  const {
    layoutFromLanes,
    layoutFromFitted,
    normalizeLayout,
    readingOrder,
    customRectangles,
    customDividers,
    dividerCorners,
    moveDivider,
    halveDivider,
    dividerSnap,
    cornerSnap,
    dockScreen,
    openBeside,
    nearestEdge,
  } = custom;
  // R(...) is a row, C(...) a column, a number a screen's pane; "*n" is a size other than 1.
  const shape = node => {
    const size = node.size === 1 ? "" : `*${node.size}`;
    return node.children
      ? `${node.axis === "row" ? "R" : "C"}${size}(${node.children.map(shape).join(" ")})`
      : `${node.pane}${size}`;
  };
  const grid = layoutFromLanes(
    [
      [0, 1],
      [2, 3],
    ],
    [0, 1, 2, 3],
  );
  assert.equal(shape(grid), "C(R(0 1) R(2 3))");
  // Screen 1 beside a column of 2 over 3: docking 3 above 2 only trades their places.
  const { sameArrangement, swapCells } = custom;
  const lane = {
    size: 1,
    axis: "row",
    children: [
      { size: 1, pane: 1 },
      {
        size: 1,
        axis: "column",
        children: [
          { size: 2, pane: 2 },
          { size: 1, pane: 3 },
        ],
      },
    ],
  };
  assert.equal(sameArrangement(dockScreen(lane, 3, 2, "top"), swapCells(lane, 3, 2)), true, "sizes do not count");
  assert.equal(sameArrangement(dockScreen(lane, 3, 1, "top"), swapCells(lane, 3, 1)), false);
  assert.equal(sameArrangement(dockScreen(grid, 0, 1, "right"), swapCells(grid, 0, 1)), true);
  assert.equal(sameArrangement(dockScreen(grid, 0, 2, "top"), swapCells(grid, 0, 2)), false);
  assert.equal(sameArrangement(grid, swapCells(grid, 0, 3), [0, 3]), true, "closed screens are left out");
  // A closed screen keeps its place beside the open screen before it.
  assert.equal(
    shape(
      layoutFromLanes(
        [
          [0, 2],
          [3, 4],
        ],
        [1, 0, 2, 5, 3, 4],
      ),
    ),
    "C(R(1 0 2 5) R(3 4))",
  );
  assert.equal(shape(layoutFromLanes([[0], [1, 2]], [0, 1, 2], "row")), "R(0 C(1 2))", "fitted columns");

  assert.deepEqual(readingOrder(layoutFromLanes([[2], [0, 1]], [2, 0, 1, 3]), [3]), [2, 0, 1]);
  const tall = {
    size: 1,
    axis: "column",
    children: [
      { size: 2, pane: 1 },
      {
        size: 1,
        axis: "row",
        children: [
          { size: 1, pane: 0 },
          { size: 2, pane: 2 },
        ],
      },
    ],
  };
  assert.deepEqual(plain(customRectangles(tall, [], 1200, 900)), [
    { left: 0, top: 600, width: 400, height: 300 },
    { left: 0, top: 0, width: 1200, height: 600 },
    { left: 400, top: 600, width: 800, height: 300 },
  ]);
  assert.equal(customRectangles(tall, [1], 1200, 900)[1], undefined, "a closed screen takes no room");
  assert.deepEqual(plain(customRectangles(tall, [1], 1200, 900))[0], { left: 0, top: 0, width: 400, height: 900 });
  const pane = (pane, size = 1) => ({ pane, size });
  const split = (axis, ...children) => ({ size: 1, axis, children });
  const nested = split("column", pane(0), split("row", split("column", pane(1), pane(2)), pane(3)));
  const lines = (layout, closed) =>
    plain(customDividers(layout, closed, 1200, 900)).map(({ path, at, axis, x, y, length, extent }) => [
      path,
      at,
      axis,
      x,
      y,
      length,
      extent,
    ]);
  assert.deepEqual(lines(nested, []), [
    [[], 0, "column", 0, 450, 1200, 900],
    [[1], 0, "row", 600, 450, 450, 1200],
    [[1, 0], 0, "column", 0, 675, 600, 450],
  ]);
  assert.deepEqual(lines(nested, [1]), [
    [[], 0, "column", 0, 450, 1200, 900],
    [[1], 0, "row", 600, 450, 450, 1200],
  ]);
  assert.deepEqual(lines(nested, [0]), [
    [[], 0, "row", 600, 0, 900, 1200],
    [[0], 0, "column", 0, 450, 600, 900],
  ]);
  assert.deepEqual(lines(nested, [0, 1, 2, 3]), []);
  const [line] = customDividers(tall, [], 1173, 881, 1.25);
  assert.equal(line.y, customRectangles(tall, [], 1173, 881, 1.25)[0].top, "lines share snapped pane edges");

  // The corners that drag are exactly the screens' corners inside the window.
  const threeByThree = split(
    "column",
    ...[0, 3, 6].map(first => split("row", pane(first), pane(first + 1, 2), pane(first + 2))),
  );
  for (const [layout, closed, count] of [
    [grid, [], 4],
    [grid, [0], 2],
    [nested, [], 4],
    [nested, [1], 2],
    [nested, [0], 2],
    [threeByThree, [], 16],
    [threeByThree, [4, 8], 10],
    [split("row", pane(0), pane(1), pane(2)), [], 0],
  ]) {
    const expected = customRectangles(layout, closed, 1173, 881, 1.25)
      .filter(Boolean)
      .flatMap(({ left, top, width, height }) =>
        [
          ["top-left", left, top],
          ["top-right", left + width, top],
          ["bottom-left", left, top + height],
          ["bottom-right", left + width, top + height],
        ].filter(([, x, y]) => x > 1 && x < 1172 && y > 1 && y < 880),
      );
    const corners = dividerCorners(customDividers(layout, closed, 1173, 881, 1.25));
    const sorted = list => list.map(([at, x, y]) => `${at} ${x.toFixed(2)} ${y.toFixed(2)}`).sort();
    assert.deepEqual(sorted(corners.map(({ at, x, y }) => [at, x, y])), sorted(expected));
    assert.equal(corners.length, count);
    assert.ok(corners.every(({ lines: [first, second] }) => first.axis !== second.axis));
  }

  const resized = moveDivider(nested, [], [1, 0], 0, 0.125, 450);
  const before = customRectangles(nested, [], 1200, 900);
  const after = customRectangles(resized, [], 1200, 900);
  assert.deepEqual(after[0], before[0]);
  assert.deepEqual(after[3], before[3]);
  assert.equal(after[1].height, 281);
  assert.equal(after[2].height, 169);
  assert.deepEqual(lines(nested, [1]), lines(moveDivider(nested, [1], [1, 0], 0, 0.2), [1]));
  const withClosed = moveDivider(nested, [1], [1], 0, 0.15, 1200);
  assert.deepEqual(plain(readingOrder(withClosed, [])), [0, 1, 2, 3]);
  assert.equal(customRectangles(withClosed, [1], 1200, 900)[2].width, 780);

  const wide = split("row", pane(0), pane(1), pane(2));
  const widths = (layout, extent) => plain(customRectangles(layout, [], extent, 300)).map(box => box.width);
  assert.deepEqual(widths(moveDivider(wide, [], [], 0, -2, 1200), 1200), [120, 680, 400]);
  assert.deepEqual(widths(moveDivider(wide, [], [], 0, 2, 420), 420), [200, 80, 140]);
  assert.deepEqual(
    widths(moveDivider(wide, [], [], 0, 2, 180), 180),
    [60, 60, 60],
    "a small split can limit both parts",
  );
  assert.equal(moveDivider(wide, [], [], 0, 0), wide);
  assert.equal(moveDivider(wide, [], [], 3, 0.2), wide);
  assert.equal(moveDivider(wide, [], [0], 0, 0.2), wide);
  assert.deepEqual(widths(wide, 1200), [400, 400, 400], "resizing does not mutate the saved layout");

  // Halving a line shares the room of the two parts beside it and leaves the others alone.
  const halved = (layout, closed, index) => {
    const line = customDividers(layout, closed, 1200, 900)[index];
    return halveDivider(layout, closed, line);
  };
  const uneven = split("row", pane(0, 1), pane(1, 5), pane(2, 2));
  assert.deepEqual(widths(uneven, 1200), [150, 750, 300]);
  assert.deepEqual(widths(halved(uneven, [], 0), 1200), [450, 450, 300]);
  assert.deepEqual(widths(halved(uneven, [], 1), 1200), [150, 525, 525]);
  const beside = halved(uneven, [1], 0);
  assert.deepEqual(plain(customRectangles(beside, [1], 1200, 900)[2]), { left: 600, top: 0, width: 600, height: 900 });
  assert.deepEqual(plain(readingOrder(beside, [])), [0, 1, 2], "a closed screen keeps its place");
  const group = split("column", pane(0, 3), { ...split("row", pane(1, 3), pane(2)), size: 1 });
  assert.deepEqual(
    plain(customRectangles(halved(group, [], 0), [], 1200, 900)).map(({ width, height }) => [width, height]),
    [
      [1200, 450],
      [900, 450],
      [300, 450],
    ],
    "a line along several screens halves the room of both sides",
  );
  for (const equal of [wide, halved(uneven, [], 0), split("row", pane(0, 533), pane(1, 534), pane(2, 533))])
    assert.equal(halved(equal, [], 0), equal, "parts that look the same stay as they are");

  const pair = split("row", pane(0), pane(1));
  for (const [aim, expected] of [
    [153, 150],
    [445, 450],
    [596, 600],
    [757, 750],
    [765, 765],
  ]) {
    const moved = moveDivider(pair, [], [], 0, (aim - 600) / 1200, 1200);
    assert.deepEqual(widths(moved, 1200), [expected, 1200 - expected], `divider aimed at ${aim}`);
  }
  assert.deepEqual(widths(moveDivider(pair, [], [], 0, 157 / 1200, 1200, false), 1200), [757, 443]);
  // A held eighth lets go only after a longer pull.
  assert.deepEqual(widths(moveDivider(pair, [], [], 0, 30 / 1200, 1200), 1200), [630, 570]);
  assert.deepEqual(widths(moveDivider(pair, [], [], 0, 30 / 1200, 1200, true, 0.5), 1200), [600, 600]);
  assert.deepEqual(widths(moveDivider(pair, [], [], 0, 40 / 1200, 1200, true, 0.5), 1200), [640, 560]);
  assert.equal(dividerSnap(0.505, 1200), 0.5);
  assert.equal(dividerSnap(0.53, 1200), null);
  assert.equal(dividerSnap(0.525, 1200, 0.5), 0.5);
  assert.equal(dividerSnap(0.62, 1200, 0.5), 0.625, "a pull past the hold may reach the next eighth");
  // A corner's line is caught only close to an eighth, never by the one it starts on, and lets go at once.
  assert.deepEqual(plain(cornerSnap(0.502, 1200, 0.5)), { aim: 0.502, origin: 0.5 }, "a small pull moves the line");
  assert.deepEqual(plain(cornerSnap(0.51, 1200, 0.5)), { aim: 0.51, origin: null }, "the line has left its eighth");
  assert.deepEqual(
    plain(cornerSnap(0.502, 1200, null)),
    { aim: 0.5, origin: null },
    "and sticks to it on the way back",
  );
  assert.equal(cornerSnap(0.631, 1200, null).aim, 0.625);
  assert.equal(cornerSnap(0.633, 1200, null).aim, 0.633);
  assert.equal(customDividers(pair, [], 1200, 900)[0].share, 0.5);
  assert.deepEqual(
    widths(moveDivider(pair, [], [], 0, -152 / 400, 400), 400),
    [80, 320],
    "snapping cannot bypass the minimum",
  );

  assert.equal(shape(dockScreen(nested, 1, 0, "left")), "C(R(1 0) R(2 3))");
  assert.equal(shape(dockScreen(grid, 3, 0, "left")), "C(R(3 0 1*2) 2)");
  assert.equal(shape(dockScreen(grid, 3, 0, "right")), "C(R(0 3 1*2) 2)");
  assert.equal(shape(dockScreen(grid, 3, 0, "top")), "C(R(C(3 0) 1) 2)");
  assert.equal(shape(dockScreen(grid, 3, 0, "bottom")), "C(R(C(0 3) 1) 2)");
  assert.equal(shape(dockScreen(nested, 1, "grid", "left")), "R(1 C*2(0 R(2 3)))");
  assert.equal(shape(dockScreen(nested, 1, "grid", "right")), "R(C*2(0 R(2 3)) 1)");
  assert.equal(shape(dockScreen(nested, 1, "grid", "top")), "C(1 0 R(2 3))");
  assert.equal(shape(dockScreen(nested, 1, "grid", "bottom")), "C(0 R(2 3) 1)");
  const weighted = split("row", pane(0, 3), pane(1), pane(2, 2));
  assert.equal(shape(dockScreen(weighted, 2, "grid", "left")), "R(2*2 0*3 1)");
  assert.equal(dockScreen(grid, 0, 1, "left"), grid);
  assert.equal(dockScreen(nested, 0, "grid", "top"), nested);
  assert.equal(dockScreen(grid, 2, 2, "right"), grid);
  assert.equal(dockScreen(grid, 2, 9, "right"), grid);

  const hidden = split("column", split("row", pane(0), pane(1), pane(2)), pane(3));
  assert.equal(dockScreen(hidden, 2, 1, "right", [2]), hidden);
  assert.equal(dockScreen(hidden, 1, 2, "right", [2]), hidden);
  assert.equal(dockScreen(hidden, 0, 1, "left", [2]), hidden);
  assert.equal(shape(dockScreen(hidden, 1, 3, "right", [2])), "C(R(0 2) R(3 1))");
  assert.equal(shape(hidden), "C(R(0 1 2) 3)", "docking does not mutate the saved layout");
  // Add screen opens a screen on the clicked side of the clicked one, wherever it was, with half that one's room.
  assert.equal(shape(openBeside(hidden, 2, 0, "right")), "C(R(0 2 1*2) 3)");
  assert.equal(
    shape(openBeside(hidden, 2, 1, "right")),
    "C(R(0*2 1 2) 3)",
    "even beside the screen it already followed",
  );
  assert.equal(shape(openBeside(hidden, 0, 3, "right")), "C(R(1 2) R(3 0))");
  assert.equal(shape(openBeside(hidden, 4, 3, "right")), "C(R(0 1 2) R(3 4))", "a new screen joins the tree");
  assert.equal(shape(openBeside(hidden, 4, 1, "left")), "C(R(0*2 4 1 2*2) 3)");
  assert.equal(shape(openBeside(hidden, 4, 1, "top")), "C(R(0 C(4 1) 2) 3)");
  assert.equal(shape(openBeside(hidden, 4, 1, "bottom")), "C(R(0 C(1 4) 2) 3)");
  assert.equal(shape(openBeside(pane(0), 1, 0, "top")), "C(1 0)", "a single screen splits too");
  assert.equal(shape(openBeside(hidden, 4, "grid", "top")), "C(4 R(0 1 2) 3)", "or along the grid's edge");
  assert.equal(shape(openBeside(hidden, 4, "grid", "left")), "R(4 C*2(R(0 1 2) 3))");
  assert.equal(shape(openBeside(hidden, 2, "grid", "bottom", [2])), "C(R(0 1) 3 2)", "a closed one leaves its place");
  assert.equal(shape(openBeside(pane(0), 1, "grid", "right")), "R(0*2 1)");
  assert.equal(openBeside(hidden, 2, 2, "right"), hidden);
  assert.equal(openBeside(hidden, 2, 9, "right"), hidden);
  for (const [x, y, side] of [
    [10, 50, "left"],
    [390, 50, "right"],
    [200, 5, "top"],
    [200, 95, "bottom"],
    [300, 10, "top"],
    [390, 10, "right"],
    [200, 50, "right"],
  ])
    assert.equal(nearestEdge(x, y, 400, 100), side, `${x}, ${y} is nearest the ${side}`);
  assert.equal(shape(hidden), "C(R(0 1 2) 3)", "opening does not mutate the saved layout");
  const hiddenLane = split("column", pane(4), split("row", pane(0, 3), pane(1), pane(2), pane(3)));
  assert.deepEqual(
    plain(customRectangles(dockScreen(hiddenLane, 2, "grid", "left", [4]), [4], 1200, 900))[2],
    { left: 0, top: 0, width: 300, height: 900 },
    "a hidden outer lane does not change the average visible lane size",
  );
  // Unknown and repeated panes go, missing ones join the last row.
  assert.equal(
    shape(
      normalizeLayout(
        {
          size: 1,
          axis: "row",
          children: [
            { size: 1, pane: 5 },
            { size: 2, pane: 1 },
            { size: 1, pane: 1 },
          ],
        },
        3,
      ),
    ),
    "R(1 0 2)",
  );
  assert.equal(shape(normalizeLayout(grid, 5)), "C(R(0 1) R(2 3 4))");
  assert.equal(custom.isCustomLayout(grid), true);
  assert.equal(custom.isCustomLayout([{ height: 1, cells: [] }]), false);

  // A saved layout keeps only the open screens' places, numbered in reading order.
  const { fillShape, isLayoutShape, layoutShape } = custom;
  assert.equal(shape(layoutShape(hidden, [1])), "C(R(0 1) 2)");
  assert.equal(
    shape(layoutShape(split("column", split("row", pane(2, 3), pane(0)), split("row", pane(3), pane(1))), [])),
    "C(R(0*3 1) R(2 3))",
  );
  assert.equal(shape(layoutShape(split("row", pane(1, 4), pane(0, 2)), [])), "R(0*2 1)", "sizes are kept");
  assert.equal(layoutShape(pane(0), [0]), null);
  assert.equal(shape(hidden), "C(R(0 1 2) 3)", "saving does not change the screens' layout");
  const twoOverOne = split("column", split("row", pane(0), pane(1)), pane(2));
  assert.equal(isLayoutShape(twoOverOne, 36), true);
  assert.equal(isLayoutShape(twoOverOne, 2), false, "more places than the largest grid holds");
  assert.equal(isLayoutShape(split("row", pane(0), pane(2)), 36), false, "places run from 0 without gaps");
  assert.equal(isLayoutShape(split("row", pane(0), pane(0)), 36), false);
  assert.equal(isLayoutShape("C(R(0 1) 2)", 36), false);
  // The open screens take the places in reading order, whatever their numbers; closed screens wait after the last.
  const filled = (...args) => {
    const result = fillShape(...args);
    return [shape(result.layout), result.closed];
  };
  assert.deepEqual(filled(twoOverOne, [5, 3, 4], [0, 1, 2], 6), ["C(R(5 3) 4 2 1 0)", [0, 1, 2]]);
  assert.deepEqual(filled(split("row", pane(1, 2), pane(0)), [4, 2], [], 5), ["R(4*2 2 0 1 3)", [3, 1, 0]]);
  // Fewer places close the last screens in reading order; the first of them is the next one + opens.
  assert.deepEqual(filled(split("column", pane(0), pane(1)), [2, 0, 1, 4], [3], 5), ["C(2 0 1 4 3)", [3, 4, 1]]);
  // More places open closed screens, the one closed last first, then screens a grown grid adds.
  assert.deepEqual(filled(split("row", pane(0), pane(1), pane(2)), [1], [0, 2, 3], 4), ["R(1 3 2 0)", [0]]);
  assert.deepEqual(filled(split("row", pane(0), pane(1), pane(2), pane(3), pane(4)), [0, 1], [3, 2], 6), [
    "R(0 1 2 3 4 5)",
    [5],
  ]);
  assert.deepEqual(filled(pane(0), [3, 1], [0, 2], 4), ["R(3 1 2 0)", [0, 2, 1]], "a single place keeps one screen");
  assert.equal(shape(twoOverOne), "C(R(0 1) 2)", "opening does not change the saved layout");

  // Starting from the automatic fit keeps every boundary in both orientations.
  const fitted = [
    { left: 0, top: 0, width: 1200, height: 300 },
    { left: 0, top: 300, width: 480, height: 600 },
    { left: 480, top: 300, width: 720, height: 600 },
  ];
  const panes = [0, 2, 3],
    order = [0, 1, 2, 3];
  const fromFit = layoutFromFitted(panes, order, [1, 3], false, fitted);
  assert.deepEqual(plain(readingOrder(fromFit, [])), order);
  assert.deepEqual(plain(customRectangles(fromFit, [1], 1200, 900)), [fitted[0], null, fitted[1], fitted[2]]);
  assert.deepEqual(lines(fromFit, [1]), [
    [[], 0, "column", 0, 300, 1200, 900],
    [[1], 0, "row", 480, 300, 600, 1200],
  ]);
  const transposed = fitted.map(({ left, top, width, height }) => ({
    left: top,
    top: left,
    width: height,
    height: width,
  }));
  const fromColumns = layoutFromFitted(panes, panes, [1, 3], true, transposed);
  assert.deepEqual(plain(customRectangles(fromColumns, [], 900, 1200)), [
    transposed[0],
    null,
    transposed[1],
    transposed[2],
  ]);
}
/** A screenshot draws each screen's frame where the browser shows it, from the laid-out geometry. */
function screenshotGeometry() {
  const { parseMatrix, parsePosition, pictureBox, placement, visibleBox, outputScale, fileName, MAX_SIDE } =
    requireSource("DirtyMultiscreen", "src/screenshot.ts");
  const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f].map(v => Math.round(v) + 0);
  assert.deepEqual(parseMatrix("none"), [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(parseMatrix("matrix(0, 1, -1, 0, -270, -480)"), [0, 1, -1, 0, -270, -480]);
  assert.deepEqual(
    parseMatrix("matrix3d(2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1, 0, 5, 6, 0, 1)"),
    [2, 0, 0, 3, 5, 6],
    "a 3D matrix keeps its 2D part",
  );
  assert.deepEqual(parseMatrix("matrix(1, 2)"), [1, 0, 0, 1, 0, 0], "an unreadable transform draws untransformed");
  assert.deepEqual(plain(parsePosition("30% 20%")), [
    { px: 0, share: 0.3 },
    { px: 0, share: 0.2 },
  ]);
  assert.deepEqual(plain(parsePosition("10px bottom")), [
    { px: 10, share: 0 },
    { px: 0, share: 1 },
  ]);
  assert.deepEqual(plain(parsePosition("right 10px top 20px")), plain(parsePosition("50% 50%")));
  // A 16:9 picture covering a narrow screen, moved to 30% across by a middle-button drag.
  const crop = parsePosition("30% 50%");
  assert.deepEqual(pictureBox({ width: 400, height: 540 }, { width: 1920, height: 1080 }, "cover", crop), {
    x: -168,
    y: 0,
    width: 960,
    height: 540,
  });
  assert.deepEqual(pictureBox({ width: 960, height: 960 }, { width: 1920, height: 1080 }, "contain", crop), {
    x: 0,
    y: 210,
    width: 960,
    height: 540,
  });
  assert.deepEqual(pictureBox({ width: 960, height: 960 }, { width: 1920, height: 1080 }, "fill", crop), {
    x: 0,
    y: 0,
    width: 960,
    height: 960,
  });
  assert.deepEqual(
    placement({ width: 960, height: 540 }, parseMatrix("none"), [480, 270], { left: 100, top: 50 }),
    [1, 0, 0, 1, 100, 50],
  );
  // A quarter turn swaps the box (540 x 960, centered by translate(-50%, -50%)) and turns it into a 960 x 540 screen:
  // the picture's top-left corner shows at the screen's top-right.
  const turned = placement({ width: 540, height: 960 }, parseMatrix("matrix(0, 1, -1, 0, -270, -480)"), [270, 480], {
    left: 0,
    top: 0,
  });
  assert.deepEqual(
    [
      [0, 0],
      [540, 0],
      [0, 960],
      [540, 960],
    ].map(corner => apply(turned, corner)),
    [
      [960, 0],
      [960, 540],
      [0, 0],
      [0, 540],
    ],
  );
  // The picture that follows a drag leaves out the black bars and whatever the screen crops.
  const screen = { left: 0, top: 0, right: 960, bottom: 540 };
  assert.deepEqual(
    plain(visibleBox({ x: 0, y: 328, width: 540, height: 304 }, turned, screen)),
    { left: 328, top: 0, width: 304, height: 540 },
    "a turned picture keeps its turned shape",
  );
  assert.deepEqual(plain(visibleBox({ x: -168, y: -20, width: 1400, height: 540 }, parseMatrix("none"), screen)), {
    left: 0,
    top: 0,
    width: 960,
    height: 520,
  });
  const flipped = placement({ width: 960, height: 540 }, parseMatrix("matrix(-1, 0, 0, 1, 0, 0)"), [480, 270], {
    left: 960,
    top: 0,
  });
  assert.deepEqual(apply(flipped, [0, 0]), [1920, 0], "a horizontal flip shows the left edge on the right");
  assert.deepEqual(apply(flipped, [960, 540]), [960, 540]);
  const grid = { width: 1920, height: 1080 };
  assert.equal(outputScale(grid, [2, 1.5], 1), 2, "the sharpest screen keeps its own detail");
  assert.equal(outputScale(grid, [0.5], 1.25), 1.25, "never less than the display shows");
  assert.equal(outputScale(grid, [8], 1), MAX_SIDE / 1920, "never past the largest side");
  assert.equal(outputScale(grid, [], 0), 1);
  assert.equal(fileName(new Date(2026, 11, 12, 9, 5, 7)), "multiscreen-2026-12-12-090507.jpg");
}
async function main() {
  // Plain HTTP/1 lets six connections reach Stash and keeps one for its own requests; HTTP/2 and HTTP/3 share one.
  const { streamLimit } = feature("connections");
  assert.equal(streamLimit("http/1.1"), 5);
  assert.equal(streamLimit("HTTP/1.0"), 5);
  for (const shared of ["h2", "h3", "", undefined, "http/2"]) assert.equal(streamLimit(shared), null, String(shared));
  const { fitLayout, fitPlan, videoAspect, panCrop, zoomCrop, MAX_ZOOM, DEFAULT_ASPECT } = feature("layout");
  assert.deepEqual(fitLayout(Array(4).fill(16 / 9), 1600, 900), [
    { left: 0, top: 0, width: 800, height: 450 },
    { left: 800, top: 0, width: 800, height: 450 },
    { left: 0, top: 450, width: 800, height: 450 },
    { left: 800, top: 450, width: 800, height: 450 },
  ]);
  const portraits = fitLayout(Array(4).fill(1 / 2), 1600, 900);
  assert.equal(new Set(portraits.map(rect => rect.top)).size, 1, "four portraits use one row");
  assert.deepEqual(
    portraits.map(rect => rect.width),
    [400, 400, 400, 400],
  );
  // The packed screens always fill the window, cropping their pictures however little their shapes match it.
  assert.deepEqual(fitLayout([1], 1000, 900), [{ left: 0, top: 0, width: 1000, height: 900 }]);
  assert.deepEqual(fitLayout([9 / 16], 1600, 900), [{ left: 0, top: 0, width: 1600, height: 900 }], "no margins");
  assert.deepEqual(fitLayout([16 / 9], 1600, 900), [{ left: 0, top: 0, width: 1600, height: 900 }]);
  assert.deepEqual(fitLayout([], 1600, 900), []);
  for (const size of [
    [undefined, undefined],
    [0, 108],
    [-1, 108],
    [192, NaN],
    [Infinity, 108],
  ])
    assert.equal(videoAspect(...size), DEFAULT_ASPECT);
  assert.equal(videoAspect(108, 192), 9 / 16);
  // A 16:9 picture in a square box hides 700 of its 1600 px of width; flips and turns map the drag onto it.
  const wide = (dx, dy, flip = { x: false, y: false }, turns = 0) =>
    panCrop({ x: 50, y: 50 }, dx, dy, { width: 1600, height: 900 }, { width: 900, height: 900 }, flip, turns);
  assert.deepEqual(wide(70, 0), { x: 40, y: 50 }, "dragging right shows more of the left");
  assert.deepEqual(wide(0, 70), { x: 50, y: 50 }, "an axis that is not cropped stays");
  assert.deepEqual(wide(-7000, 0), { x: 100, y: 50 });
  assert.deepEqual(wide(70, 0, { x: true, y: false }), { x: 60, y: 50 });
  assert.deepEqual(wide(0, 70, { x: false, y: false }, 1), { x: 40, y: 50 }, "a quarter turn moves along the width");
  assert.deepEqual(wide(0, 70, { x: false, y: false }, 3), { x: 60, y: 50 });
  assert.deepEqual(wide(70, 0, { x: false, y: false }, 2), { x: 60, y: 50 });
  assert.deepEqual(
    panCrop({ x: 20, y: 30 }, 50, 50, { width: 0, height: 0 }, { width: 900, height: 900 }, { x: false, y: false }, 0),
    { x: 20, y: 30 },
  );
  // A square picture in a square screen hides nothing until it is zoomed; zooming keeps the point under the pointer.
  const square = { width: 100, height: 100 };
  const still = { x: false, y: false };
  const zoom = (crop, factor, dx, dy, flip = still, turns = 0) =>
    zoomCrop(crop, factor, dx, dy, square, square, flip, turns);
  assert.deepEqual(zoom({ x: 50, y: 50 }, 2, 0, 0), { x: 50, y: 50, zoom: 2 });
  assert.deepEqual(zoom({ x: 50, y: 50 }, 2, -50, -50), { x: 0, y: 0, zoom: 2 }, "a corner stays in its corner");
  assert.deepEqual(zoom({ x: 50, y: 50 }, 2, 25, 0), { x: 75, y: 50, zoom: 2 });
  assert.deepEqual(zoom({ x: 75, y: 50, zoom: 2 }, 2, 25, 0), { x: 75, y: 50, zoom: 4 });
  assert.deepEqual(zoom({ x: 50, y: 50 }, 2, 25, 0, { x: true, y: false }), { x: 25, y: 50, zoom: 2 });
  assert.deepEqual(zoom({ x: 50, y: 50 }, 2, 25, 0, still, 1), { x: 50, y: 25, zoom: 2 }, "turned, right is the top");
  assert.deepEqual(zoom({ x: 75, y: 0, zoom: 2 }, 0.25, 25, 0), { x: 50, y: 50 }, "zoomed out, the zoom is dropped");
  assert.deepEqual(zoom({ x: 50, y: 50 }, 100, 0, 0), { x: 50, y: 50, zoom: MAX_ZOOM });
  const whole = { x: 50, y: 50 };
  assert.equal(zoom(whole, 0.5, 0, 0), whole, "a picture at its cover size zooms out no further");
  assert.equal(zoomCrop(whole, 2, 0, 0, { width: 0, height: 0 }, square, still, 0), whole);
  // A 16:9 picture covering a square screen keeps its hidden width while zoomed, and panning reaches the rest.
  assert.deepEqual(
    zoomCrop({ x: 50, y: 50 }, 2, 0, 0, { width: 1600, height: 900 }, { width: 900, height: 900 }, still, 0),
    { x: 50, y: 50, zoom: 2 },
  );
  assert.deepEqual(panCrop({ x: 50, y: 50, zoom: 2 }, 50, 0, square, square, still, 0), { x: 0, y: 50, zoom: 2 });
  assert.deepEqual(fitLayout([0, NaN, -2, Infinity], 1600, 900), fitLayout(Array(4).fill(DEFAULT_ASPECT), 1600, 900));
  // The arrangement on show stays unless another one covers clearly more of the window.
  const arrangement = ({ ends, transposed }) => ({ ends, transposed });
  const rows = fitPlan(Array(6).fill(16 / 9), 1920, 1080);
  assert.deepEqual(arrangement(rows), { ends: [3, 6], transposed: false });
  const oneNarrower = [16 / 9, 16 / 9, 16 / 9, 16 / 9, 4 / 3, 16 / 9];
  assert.deepEqual(arrangement(fitPlan(oneNarrower, 1920, 1080)), { ends: [2, 4, 6], transposed: true });
  const kept = fitPlan(oneNarrower, 1920, 1080, rows);
  assert.deepEqual(arrangement(kept), arrangement(rows));
  assert.notDeepEqual(kept.block, rows.block, "the kept arrangement takes the new shapes");
  assert.deepEqual(
    fitPlan(Array(6).fill(4), 1920, 1080, rows),
    fitPlan(Array(6).fill(4), 1920, 1080),
    "a clearly better fit still rearranges",
  );
  const lopsided = { ...rows, ends: [1, 3, 6] };
  const panoramas = Array(6).fill(4);
  assert.ok(
    fitPlan(panoramas, 1920, 1080).block.coverage < fitPlan(panoramas, 1920, 1080, lopsided).block.coverage + 0.2,
  );
  assert.deepEqual(
    fitPlan(panoramas, 1920, 1080, lopsided),
    fitPlan(panoramas, 1920, 1080),
    "an arrangement that leaves screens of very different sizes is not kept",
  );
  assert.deepEqual(
    fitPlan(Array(5).fill(16 / 9), 1920, 1080, rows),
    fitPlan(Array(5).fill(16 / 9), 1920, 1080),
    "an arrangement for another number of screens is ignored",
  );
  const verifyTiling = (aspects, width, height) => {
    const rectangles = fitLayout(aspects, width, height);
    assert.equal(rectangles.length, aspects.length);
    const right = Math.max(...rectangles.map(rect => rect.left + rect.width));
    const bottom = Math.max(...rectangles.map(rect => rect.top + rect.height));
    const left = Math.min(...rectangles.map(rect => rect.left));
    const top = Math.min(...rectangles.map(rect => rect.top));
    let area = 0;
    rectangles.forEach((rect, index) => {
      for (const value of Object.values(rect)) assert.ok(Number.isInteger(value) && value >= 0);
      assert.ok(rect.left + rect.width <= width && rect.top + rect.height <= height);
      area += rect.width * rect.height;
      for (const other of rectangles.slice(index + 1))
        assert.ok(
          rect.left + rect.width <= other.left ||
            other.left + other.width <= rect.left ||
            rect.top + rect.height <= other.top ||
            other.top + other.height <= rect.top,
          "no overlapping interiors",
        );
    });
    assert.equal(area, (right - left) * (bottom - top), "rounded cells tile the block without gaps");
    assert.deepEqual([left, top, right, bottom], [0, 0, width, height], "the block fills the window");
    return rectangles;
  };
  // Under display scaling every edge falls on a whole device pixel, and neighbours share it exactly.
  for (const ratio of [1.25, 1.5, 1.75]) {
    const scaled = fitLayout([16 / 9, 9 / 16, 4 / 3, 16 / 9, 9 / 16, 1], 1229, 691, ratio);
    const edges = scaled.flatMap(rect => [rect.left, rect.top, rect.left + rect.width, rect.top + rect.height]);
    for (const edge of edges)
      assert.ok(Math.abs(edge * ratio - Math.round(edge * ratio)) < 1e-9, `${edge} at ${ratio}`);
    const rights = new Set(scaled.map(rect => Math.round((rect.left + rect.width) * ratio)));
    const outer = Math.min(...scaled.map(rect => Math.round(rect.left * ratio)));
    for (const rect of scaled)
      assert.ok(
        Math.round(rect.left * ratio) === outer || rights.has(Math.round(rect.left * ratio)),
        "each left edge is another screen's right edge",
      );
  }
  assert.deepEqual(fitLayout([16 / 9], 1600, 900, 0), fitLayout([16 / 9], 1600, 900), "a missing ratio counts as 1");
  customRows();
  screenshotGeometry();
  const mixedLayout = verifyTiling([16 / 9, 9 / 16, 4 / 3, 16 / 9], 1601, 901);
  assert.ok(new Set(mixedLayout.map(rect => rect.width)).size > 1, "mixed videos have different widths");
  const columnLayout = verifyTiling([0.5, 1, 2, 0.5], 900, 1600);
  assert.equal(columnLayout[0].left, columnLayout[1].left);
  assert.equal(columnLayout[2].left, columnLayout[3].left);
  assert.notEqual(columnLayout[0].width, columnLayout[2].width, "unequal justified columns beat rows");
  for (let count = 1; count <= 36; count++)
    for (const [width, height] of [
      [1601, 901],
      [701, 1203],
      [993, 993],
    ])
      verifyTiling(
        Array.from({ length: count }, (_, index) => [16 / 9, 9 / 16, 4 / 3][index % 3]),
        width,
        height,
      );
  assert.deepEqual(
    a.normalizeSettings({ fitVideos: true }),
    a.normalizeSettings({ fitVideos: false }),
    "fit is absent from query settings",
  );
  assert.equal(a.normalizeFitVideos({}), true, "screens fit their videos by default");
  assert.equal(a.normalizeFitVideos({ fitVideos: "true" }), true);
  assert.equal(a.normalizeFitVideos({ fitVideos: "false" }), false);
  const defaults = a.normalizeSettings({});
  assert.deepEqual(plain(defaults), {
    totalScreens: 4,
    rows: 2,
    columns: 2,
    sceneOrder: "random",
    spreadScenes: true,
    avoidDuplicates: true,
    splitScenes: false,
    markerDuration: 30,
  });
  assert.deepEqual(
    a.normalizeSettings({ startMuted: false, randomStart: false, loopScenes: false, pauseWhenHidden: false }),
    defaults,
    "playback is absent from query settings, so switching it in the menu never reloads the queues",
  );
  assert.deepEqual(
    a.normalizeSettings({ showSceneLink: false, showPerformerNavigation: false, showSceneSearch: false }),
    defaults,
    "the screens' buttons are absent from query settings",
  );
  const screen = settings => plain(a.shownButtons(a.SCREEN_BUTTONS, settings));
  assert.deepEqual(screen({}), ["sceneLink", "performers", "search", "oCounter"], "the studio button is opt-in");
  assert.deepEqual(screen({ showPerformerNavigation: false, showOCounter: "false", showSceneSearch: "bad" }), [
    "sceneLink",
    "search",
  ]);
  assert.deepEqual(
    screen({ screenButtonOrder: "oCounter,search,gone,search", showStudioNavigation: true }),
    ["oCounter", "search", "sceneLink", "performers", "studio"],
    "an order leaves out unknown and repeated names, and the buttons it lacks come last",
  );
  const corner = settings => plain(a.shownButtons(a.CORNER_BUTTONS, settings));
  assert.deepEqual(corner({}), ["oCounter", "menu", "pause", "close"]);
  assert.deepEqual(corner({ cornerButtonOrder: "close,pause,menu,oCounter", showVisibleOCounter: "false" }), [
    "close",
    "pause",
    "menu",
  ]);
  for (const row of [a.SCREEN_BUTTONS, a.CORNER_BUTTONS])
    assert.equal(a.DEFAULT_SETTINGS[row.order], Object.keys(row.settings).join(), "the default order is the first one");
  assert.deepEqual(
    a.normalizeSettings({ moveWithoutEditing: true }),
    defaults,
    "moving without editing is absent from query settings",
  );
  assert.equal(a.normalizeMoveWithoutEditing({}), false, "moving without editing is opt-in");
  assert.equal(a.normalizeMoveWithoutEditing({ moveWithoutEditing: "true" }), true);
  assert.equal(a.normalizeSnapDividers({}), true, "edges snap by default");
  assert.equal(a.normalizeSnapDividers({ snapDividers: "false" }), false);
  assert.equal(a.normalizeRightClickOptions({}), false, "right-click controls are opt-in");
  assert.equal(a.normalizeRightClickOptions({ rightClickOptions: " true " }), true);
  assert.equal(a.normalizeRightClickOptions({ rightClickOptions: "false" }), false);
  assert.equal(a.normalizeRightClickOptions({ rightClickOptions: "invalid" }), false);
  // Every cell of the grid plays.
  assert.equal(a.normalizeSettings({ rows: 3, columns: 4 }).totalScreens, 12);
  assert.equal(a.normalizeSettings({ rows: 0, columns: 0 }).totalScreens, 1);
  assert.deepEqual(a.GRID_LIMITS, { rows: 6, columns: 6 });
  const largest = a.normalizeSettings({ rows: 12, columns: 40 });
  assert.deepEqual([largest.rows, largest.columns, largest.totalScreens], [6, 6, 36], "the picker's largest grid");
  assert.equal(
    a.normalizeSettings({ totalScreens: 4, rows: 3, columns: 3 }).totalScreens,
    9,
    "the former stored count no longer limits a larger grid",
  );
  assert.equal(a.normalizeSettings({ rows: 40 }).rows, 6);
  assert.equal(a.normalizeSettings({ markerDuration: 10000 }).markerDuration, 600);
  assert.equal(a.normalizeSettings({ sceneOrder: "fresh" }).sceneOrder, "fresh");
  assert.equal(a.normalizeSettings({ sceneOrder: "sideways" }).sceneOrder, "random", "unknown orders fall back");
  assert.equal(a.normalizeSettings({ spreadScenes: "false" }).spreadScenes, false);
  assert.equal(a.normalizePlayback({ pauseWhenHidden: "invalid" }).pauseWhenHidden, true);

  const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }];
  const listOrder = { order: "list", spread: true, now: 0 },
    randomOrder = { order: "random", spread: false, now: 0 };
  const reused = a.createMultiscreenPlaylists(items, 3, listOrder, false);
  assert.equal(reused.length, 3);
  reused.forEach(playlist => {
    assert.deepEqual(plain(playlist.map(item => item.id)), ["a", "b", "c", "d", "e"]);
  });
  assert.strictEqual(reused[0], items, "non-random unsplit playback shares its immutable source");
  assert.strictEqual(reused[1], items);
  assert.deepEqual(
    items.map(item => item.id),
    ["a", "b", "c", "d", "e"],
    "the source list must stay untouched",
  );

  const distinct = a.createMultiscreenPlaylists(items, 3, { ...listOrder, distinct: true }, false);
  assert.deepEqual(plain(distinct.map(playlist => playlist.map(item => item.id))), [
    ["a", "b", "c", "d", "e"],
    ["b", "a", "c", "d", "e"],
    ["c", "a", "b", "d", "e"],
  ]);
  assert.deepEqual(
    plain(a.distinctStarts([[{ id: "a" }], [{ id: "a" }]]).map(playlist => playlist[0].id)),
    ["a", "a"],
    "lists without another item keep their first one",
  );
  assert.equal(a.nextFreeIndex(items, 1, new Set(["b", "c"])), 3);
  assert.equal(a.nextFreeIndex(items, 4, new Set(["e"])), -1);
  assert.equal(a.nextFreeIndex(items, 3, new Set(["c", "d"]), -1), 1, "it searches back too");
  assert.equal(a.nextFreeIndex(items, -1, new Set(), -1), -1);
  assert.equal(a.nextFreeIndex(items, 5, new Set()), -1);

  // Each screen skips what another one was the last to play, until it starts its own list over.
  const seen = a.trackSeen();
  seen.add("a", 0);
  seen.add("b", 1);
  seen.add("c", 0);
  assert.deepEqual(plain(seen.elsewhere(0)), ["b"]);
  assert.deepEqual(plain(seen.elsewhere(1)), ["a", "c"]);
  assert.deepEqual(plain(seen.elsewhere(2)), ["a", "b", "c"], "a screen added later skips everything seen");
  seen.add("a", 1);
  assert.deepEqual(plain(seen.elsewhere(0)), ["b", "a"]);
  assert.deepEqual(plain(seen.save()), {
    seen: [
      ["b", 1],
      ["c", 0],
      ["a", 1],
    ],
  });
  assert.deepEqual(plain(a.trackSeen(seen.save()).elsewhere(0)), ["b", "a"], "a saved session goes on skipping them");
  seen.startOver(0);
  assert.deepEqual(plain(seen.elsewhere(0)), []);
  assert.deepEqual(plain(seen.elsewhere(1)), ["c"], "the other screens go on with their own lists");
  seen.add("d", 1);
  assert.deepEqual(plain(seen.elsewhere(0)), ["d"]);
  seen.add("b", 0);
  assert.deepEqual(plain(seen.save()).restarts, [2], "screen 0 started over once c and a had played, b has moved on");
  const restored = a.trackSeen(seen.save());
  assert.deepEqual(plain(restored.elsewhere(0)), ["d"], "a saved session keeps where each screen started over");
  assert.deepEqual(plain(restored.elsewhere(1)), ["c", "b"]);
  assert.deepEqual(plain(restored.save()), plain(seen.save()));
  assert.deepEqual(plain(a.pagesHolding(["a", "b", "c", "d", "e"], ["e", "b", "a", "x"], 2)), [1, 3]);

  // Ctrl+Z: changes in a row with the same key are one step, and a new change drops what could be redone.
  let state = 0;
  const history = a.createHistory();
  const change = (next, join) => {
    history.record(state, join);
    state = next;
  };
  const travel = back => {
    const step = back ? history.undo(() => state) : history.redo(() => state);
    if (step !== undefined) state = step;
    return step;
  };
  change(1);
  change(2, "resize");
  change(3, "resize");
  assert.equal(travel(true), 1, "two resizes in a row are one step");
  assert.equal(travel(true), 0);
  assert.equal(travel(true), undefined);
  assert.equal(travel(false), 1);
  assert.equal(travel(false), 3);
  assert.equal(travel(false), undefined);
  travel(true);
  change(4, "resize");
  assert.equal(travel(false), undefined, "a new change drops the redo");
  assert.equal(travel(true), 1, "a resize after an undo is a step of its own");
  const short = a.createHistory(2);
  ["a", "b", "c"].forEach(step => short.record(step));
  assert.deepEqual([short.undo(() => "d"), short.undo(() => "c"), short.undo(() => "b")], ["c", "b", undefined]);
  short.clear();
  assert.equal(
    short.redo(() => "x"),
    undefined,
  );
  const flipped = { fill: true, flip: { itemId: "x", x: true, y: false } };
  assert.equal(a.sameShownView(flipped, { fill: true }, "y"), true, "a flip shows only on its own video");
  assert.equal(a.sameShownView(flipped, { fill: true }, "x"), false);
  assert.equal(a.sameShownView(flipped, { fill: false, flip: flipped.flip }, "y"), false);
  const lanes = [
    ["a", "c", "e"],
    ["b", "d"],
  ].map(lane => lane.map(id => ({ id })));
  const inOrder = (lists, screen) =>
    a
      .pageOrder(lists, screen)
      .map(item => item.id)
      .join("");
  assert.equal(inOrder(lanes, 1), "abcde", "a split page goes in the order it was dealt across the screens");
  assert.equal(
    inOrder([lanes[0], [...lanes[0]].reverse()], 1),
    "eca",
    "a screen's own shuffle of the page is its order",
  );
  assert.equal(inOrder([], 0), "");
  const split = a.createMultiscreenPlaylists(items, 2, listOrder, true);
  assert.deepEqual(plain(split.map(playlist => playlist.map(item => item.id))), [
    ["a", "c", "e"],
    ["b", "d"],
  ]);
  assert.equal(a.createMultiscreenPlaylists([], 3, randomOrder, true).length, 3);
  assert.deepEqual(
    plain(a.pagePlaylists(items, 3, randomOrder, true, 42, 2)),
    plain(a.pagePlaylists(items, 3, randomOrder, true, 42, 2)),
    "split assignments stay identical when different panes request the page at different times",
  );
  assert.deepEqual(
    plain(
      a
        .pagePlaylists(items, 3, randomOrder, true, 42, 2)
        .flat()
        .map(item => item.id)
        .sort(),
    ),
    items.map(item => item.id),
  );
  assert.deepEqual(plain(a.splitMultiscreenItemsByIndex([1, 2, 3, 4, 5], 3).map(group => group.length)), [2, 2, 1]);
  assert.deepEqual(plain(a.splitMultiscreenItemsByIndex([1, 2], 0)), []);

  const random = Math.random;
  Math.random = () => 0;
  assert.deepEqual(plain(a.shuffleMultiscreenItems(["a", "b", "c"])), ["b", "c", "a"]);
  const shuffledSplit = a.createMultiscreenPlaylists(items, 2, randomOrder, true);
  Math.random = random;
  assert.deepEqual(
    plain(shuffledSplit.map(playlist => playlist.map(item => item.id))),
    [
      ["b", "d", "a"],
      ["c", "e"],
    ],
    "randomized splits must use the shuffled order",
  );

  const clock = Date.parse("2026-10-31T00:00:00Z");
  const daysAgo = days => new Date(clock - days * 86400000).toISOString();
  const scene = (id, fields = {}) => ({ id, scene: { id, ...fields } });
  const leadCounts = (pool, ordering, trials = 400) => {
    const random = seeded(7),
      counts = {};
    for (let trial = 0; trial < trials; trial++) {
      const lead = a.orderMultiscreenItems(pool, ordering, random)[0].id;
      counts[lead] = (counts[lead] || 0) + 1;
    }
    return counts;
  };
  const weighted = order => ({ order, spread: false, now: clock });
  let counts = leadCounts([scene("new", { play_count: 0 }), scene("seen", { play_count: 3 })], weighted("unwatched"));
  assert(counts.new > counts.seen * 20, "unwatched scenes lead about 64x as often as scenes played three times");
  counts = leadCounts(
    [scene("loved", { rating100: 100, o_counter: 2 }), scene("unrated"), scene("low", { rating100: 20 })],
    weighted("favorites"),
  );
  assert(counts.loved > counts.unrated && counts.unrated > (counts.low || 0), "ratings and O counts raise the chance");
  counts = leadCounts(
    [scene("fresh", { created_at: daysAgo(1) }), scene("old", { created_at: daysAgo(120) })],
    weighted("newest"),
  );
  assert(counts.fresh > counts.old * 8, "recently added scenes lead far more often");
  const many = Array.from({ length: 5000 }, (_, index) => ({ id: String(index) }));
  assert.equal(
    new Set(a.weightedShuffle(many, () => -800, seeded(3))).size,
    5000,
    "extreme log weights keep a full permutation",
  );

  const recent = scene("recent", { last_played_at: daysAgo(0.5) });
  const unplayed = Array.from({ length: 9 }, (_, index) => scene("u" + index));
  let position = 0;
  const freshRandom = seeded(11);
  for (let trial = 0; trial < 200; trial++)
    position += a
      .orderMultiscreenItems([recent, ...unplayed], weighted("fresh"), freshRandom)
      .findIndex(item => item.id === "recent");
  assert(position / 200 > 7, "fewer repeats moves a just-played scene towards the end (uniform mean is 4.5)");
  assert(
    a.repeatPenalty([recent, ...unplayed], clock) > a.repeatPenalty([...unplayed, recent], clock),
    "recent plays cost more early",
  );
  assert.equal(a.repeatPenalty(unplayed, clock), 0);

  const performerPool = ["A", "A", "A", "A", "B", "B", "B", "B", "C", "D", "E", "F"].map((performer, index) =>
    scene(String(index), { performers: [{ id: performer }] }),
  );
  const adjacentRepeats = spread => {
    const random = seeded(5);
    let repeats = 0;
    for (let trial = 0; trial < 300; trial++) {
      const ordered = a.orderMultiscreenItems(performerPool, { order: "random", spread, now: clock }, random);
      for (let index = 1; index < ordered.length; index++)
        if (ordered[index].scene.performers[0].id === ordered[index - 1].scene.performers[0].id) repeats++;
    }
    return repeats;
  };
  assert(adjacentRepeats(true) * 3 < adjacentRepeats(false), "spreading rarely plays one performer back to back");
  assert.deepEqual(
    plain(
      a
        .spreadShuffle(performerPool, item => item.scene.performers[0].id, seeded(1))
        .map(item => item.id)
        .sort(),
    ),
    performerPool.map(item => item.id).sort(),
  );

  const groupItems = ["A1", "A2", "B1", "A3", "C1"].map(id => ({ id }));
  assert.deepEqual(
    a.separateGroups(groupItems, item => [item.id[0]], 1).map(item => item.id),
    ["A1", "B1", "A2", "C1", "A3"],
    "separation keeps priority while avoiding a shared group with the previous item",
  );
  assert.deepEqual(
    a.separateGroups([{ id: "A1" }, { id: "A2" }], item => [item.id[0]], 1).map(item => item.id),
    ["A1", "A2"],
    "an unavoidable repeat keeps the priority order",
  );
  assert.deepEqual(a.mixOrders([1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1]), [1, 2, 6, 3, 4, 5]);
  const mixed = a.orderMultiscreenItems(
    [scene("top", { rating100: 100, play_count: 9 }), scene("mid", { rating100: 80, play_count: 9 }), scene("new")],
    { order: "mix", spread: true, now: clock },
    seeded(2),
  );
  assert.equal(new Set(mixed.map(item => item.id)).size, 3, "the mix plays each scene once");
  assert.strictEqual(
    a.orderMultiscreenItems(performerPool, { order: "list", spread: true, now: clock }),
    performerPool,
  );

  const settings = a.normalizeSettings({});
  assert.equal(a.getSceneLimit(settings), 48);
  assert.equal(a.getSceneLimit(Object.assign({}, settings, { splitScenes: true })), 32);
  assert.equal(a.getSceneLimit(Object.assign({}, settings, { totalScreens: 30 })), 240);
  assert.match(a.playbackSort("random", "title", 7).sort, /^random_7$/);
  assert.match(a.playbackSort("unwatched", "title", 7).sort, /^random_7$/, "weighted orders sample at random");
  assert.deepEqual(plain(a.playbackSort("newest", "title", 7)), { sort: "created_at", direction: "DESC" });
  assert.deepEqual(plain(a.playbackSort("list", "date", 7)), { sort: "date" });
  assert.deepEqual(plain(a.playbackSort("list", "random", 7)), { sort: "random_7" });
  assert.deepEqual(plain(a.normalizePlayback({})), {
    startMuted: true,
    oneAudio: false,
    randomStart: true,
    loop: true,
    skipSeen: true,
    pauseWhenHidden: true,
    tvMode: false,
    tvModeDuration: 30,
    nextVideoWait: 5,
  });
  assert.equal(a.normalizePlayback({ loopScenes: "false" }).loop, false);
  assert.equal(a.normalizePlayback({ skipSeen: "false" }).skipSeen, false);
  assert.equal(a.normalizePlayback({ tvMode: "true" }).tvMode, true);
  assert.equal(a.normalizePlayback({ tvModeDuration: 1 }).tvModeDuration, 10);
  assert.equal(a.normalizePlayback({ tvModeDuration: 900 }).tvModeDuration, 600);
  assert.equal(a.normalizePlayback({ nextVideoWait: 0 }).nextVideoWait, 0);
  assert.equal(a.normalizePlayback({ nextVideoWait: 61 }).nextVideoWait, 60);

  assert.equal(a.isMultiscreenLaunchContext(null), false);
  assert.equal(a.isMultiscreenLaunchContext({}), false);
  assert.equal(a.isMultiscreenLaunchContext({ source: "selection", selectedIds: ["1"] }), true);
  assert.equal(a.isMultiscreenLaunchContext({ source: "selection", selectedIds: [] }), false);
  assert.equal(a.isMultiscreenLaunchContext({ source: "selection", selectedIds: [1] }), false);
  assert.equal(a.isMultiscreenLaunchContext({ source: "filter", filter: {}, sceneFilter: {} }), true);
  assert.equal(a.isMultiscreenLaunchContext({ source: "filter", filter: {} }), false);
  assert.equal(a.isMultiscreenLaunchContext({ source: "performer-detail", performerId: "5" }), true);
  assert.equal(a.isMultiscreenLaunchContext({ source: "performer-detail" }), false);
  assert.equal(a.isMultiscreenLaunchContext({ source: "marker-filter", filter: {}, markerFilter: {} }), true);
  assert.equal(a.isMultiscreenLaunchContext({ source: "marker-filter", filter: {} }), false);

  const streamScene = { id: "1", title: "  ", paths: { stream: "/stream/1" } };
  const fallbackScene = { id: "2", title: "Fallback", sceneStreams: [{ url: "" }, { url: "/stream/2" }] };
  const noStreamScene = { id: "3", title: "Nope", sceneStreams: [] };
  assert.equal(a.getSceneStreamUrl(streamScene), "/stream/1");
  assert.equal(
    a.getSceneStreamUrl({ paths: { stream: "/direct" }, sceneStreams: [{ url: "/fallback" }] }),
    "/direct",
    "the direct stream path must win over scene streams",
  );
  assert.equal(a.getSceneStreamUrl(fallbackScene), "/stream/2");
  assert.equal(a.getSceneStreamUrl(noStreamScene), "");
  assert.deepEqual(plain(a.getSceneItem(streamScene)), { id: "1", title: "Scene 1", scene: streamScene });
  assert.equal(
    a.getSceneTitle({ id: "4", title: "", files: [{ basename: "Clip.mp4" }, { basename: "Other.mp4" }] }),
    "Clip.mp4",
    "an untitled scene is named by its first file, as in Stash",
  );
  assert.equal(a.getSceneTitle({ id: "5", title: " Kept ", files: [{ basename: "Clip.mp4" }] }), "Kept");
  assert.equal(a.getSceneItem(noStreamScene), null);

  const marker = {
    id: "10",
    title: "",
    seconds: 10,
    end_seconds: null,
    primary_tag: { name: "Tag" },
    scene: streamScene,
  };
  assert.deepEqual(plain(a.getMarkerItem(marker, 30)), {
    id: "marker-10",
    title: "Tag",
    playbackRange: { start: 10, end: 40 },
    scene: streamScene,
  });
  assert.deepEqual(plain(a.getMarkerItem(Object.assign({}, marker, { end_seconds: 5 }), 30).playbackRange), {
    start: 10,
    end: 40,
  });
  assert.deepEqual(plain(a.getMarkerItem(Object.assign({}, marker, { end_seconds: 25 }), 30).playbackRange), {
    start: 10,
    end: 25,
  });
  assert.equal(a.getMarkerItem(Object.assign({}, marker, { title: " Named " }), 30).title, "Named");
  assert.equal(a.getMarkerItem(Object.assign({}, marker, { scene: noStreamScene }), 30), null);

  const nonRandom = a.normalizeSettings({ sceneOrder: "list" });
  assert.deepEqual(
    plain(a.getMarkerQueryVariables(defaults, { source: "marker-selection", selectedIds: ["1", "2"] })),
    {
      ids: ["1", "2"],
      filter: { page: 1, per_page: -1 },
    },
  );
  const markerVariables = a.getMarkerQueryVariables(nonRandom, {
    source: "marker-filter",
    filter: { sort: "created_at" },
    markerFilter: { tag: "x" },
  });
  assert.deepEqual(plain(markerVariables), {
    filter: { sort: "created_at", page: 1, per_page: a.getSceneLimit(nonRandom) },
    scene_marker_filter: { tag: "x" },
  });
  assert.match(
    a.getMarkerQueryVariables(defaults, { source: "marker-filter", filter: {}, markerFilter: {} }).filter.sort,
    /^random_\d+$/,
  );

  const selectionVariables = await a.getSceneQueryVariables(defaults, { source: "selection", selectedIds: ["3"] });
  assert.deepEqual(plain(selectionVariables), { ids: ["3"], filter: { page: 1, per_page: -1 } });

  const filterVariables = await a.getSceneQueryVariables(nonRandom, {
    source: "filter",
    filter: { sort: "created_at", page: 4, per_page: 20 },
    sceneFilter: { favorite: true },
  });
  assert.deepEqual(plain(filterVariables), {
    filter: { sort: "created_at", page: 1, per_page: a.getSceneLimit(nonRandom) },
    scene_filter: { favorite: true },
  });
  assert.match(
    (await a.getSceneQueryVariables(defaults, { source: "filter", filter: {}, sceneFilter: {} })).filter.sort,
    /^random_\d+$/,
  );
  assert.match(
    (await a.getSceneQueryVariables(nonRandom, { source: "filter", filter: { sort: "random" }, sceneFilter: {} }))
      .filter.sort,
    /^random_\d+$/,
    "native unseeded random order gets one seed for complete continuation",
  );

  const defaultVariables = await a.getSceneQueryVariables(defaults, null);
  assert.deepEqual(plain(defaultVariables), {
    filter: { page: 1, per_page: a.getSceneLimit(defaults), sort: defaultVariables.filter.sort },
  });
  assert.match(defaultVariables.filter.sort, /^random_\d+$/);
  const newestVariables = await a.getSceneQueryVariables(a.normalizeSettings({ sceneOrder: "newest" }), {
    source: "filter",
    filter: { sort: "title", direction: "ASC" },
    sceneFilter: {},
  });
  assert.equal(newestVariables.filter.sort, "created_at");
  assert.equal(newestVariables.filter.direction, "DESC", "newest overrides the list direction");

  const searchRequests = [];
  const sessionQueries = feature("queries").createQueries({
    graphql: async (query, variables, options) => {
      searchRequests.push({ query, variables, options });
      return {};
    },
  });
  const signal = new AbortController().signal;
  const sceneScope = {
    filter: { q: "original search", page: 4, per_page: 240, sort: "random_123" },
    scene_filter: { OR: { title: { value: "old title", modifier: "INCLUDES" } }, organized: true },
  };
  // Stash's native controls choose a search term, a sort and criteria.
  const rated = { rating100: { value: 60, modifier: "GREATER_THAN" } };
  await sessionQueries.searchSession(
    sceneScope,
    false,
    { find: { q: "  new title  ", sort: "date", direction: "DESC" }, scene: rated },
    2,
    signal,
  );
  assert.deepEqual(plain(searchRequests[0].variables), {
    filter: { q: "original search", page: 2, per_page: 10, sort: "date", direction: "DESC" },
    scene_filter: {
      ...rated,
      title: { value: "(?i)new title", modifier: "MATCHES_REGEX" },
      AND: sceneScope.scene_filter,
    },
  });
  assert.equal(sceneScope.filter.page, 4, "search never mutates playback variables");
  assert.strictEqual(searchRequests[0].options.signal, signal);
  const markerScope = {
    filter: { q: "range" },
    scene_marker_filter: { tags: { value: ["tag"], modifier: "INCLUDES" }, scene_filter: { organized: true } },
  };
  await sessionQueries.searchSession(
    markerScope,
    true,
    { find: { q: "scene", sort: "date" }, scene: { organized: false } },
    1,
    signal,
  );
  assert.match(searchRequests[1].query, /MultiscreenMarkerSearch/);
  assert.deepEqual(plain(searchRequests[1].variables), {
    filter: { q: "range", page: 1, per_page: 10, sort: "title", direction: "ASC" },
    scene_marker_filter: {
      tags: markerScope.scene_marker_filter.tags,
      scene_filter: {
        organized: false,
        title: { value: "(?i)scene", modifier: "MATCHES_REGEX" },
        AND: { organized: true },
      },
    },
  });
  await sessionQueries.searchSession(
    { filter: { page: 3, per_page: 48, sort: "random_1" } },
    false,
    { find: { q: " new " }, scene: {} },
    1,
    signal,
  );
  assert.deepEqual(
    plain(searchRequests[2].variables),
    { filter: { q: "new", page: 1, per_page: 10, sort: "title", direction: "ASC" } },
    "without a session search term, Stash's own search applies",
  );
  await sessionQueries.searchSession(
    { filter: { q: "x" } },
    false,
    { find: { q: " title.*(part)[1]+?^$|\\ " } },
    1,
    signal,
  );
  assert.equal(searchRequests[3].variables.scene_filter.title.modifier, "MATCHES_REGEX");
  const literalSearch = new RegExp(searchRequests[3].variables.scene_filter.title.value.slice(4), "i");
  assert(literalSearch.test("A TITLE.*(PART)[1]+?^$|\\ suffix"));
  assert(!literalSearch.test("A title something else"), "search punctuation cannot become regex operators");

  const performerRequests = [];
  const performerQueries = feature("queries").createQueries({
    graphql: async (query, variables, options) => {
      performerRequests.push({ query, variables, options });
      const { performers } = variables.scene_filter?.AND?.performers
        ? variables.scene_filter
        : (variables.scene_filter ?? variables.scene_marker_filter?.scene_filter ?? {});
      const scenes = (performers?.value[0] === "p1" ? ["2", "5", "x"] : ["1", "2", "3", "4", "5"]).map(id => ({ id }));
      return { findScenes: { scenes }, findSceneMarkers: { scene_markers: scenes } };
    },
  });
  const paged = scope => ({ ...scope, filter: { ...scope.filter, per_page: 2 } });
  assert.deepEqual(
    plain(await performerQueries.findRelated(paged(sceneScope), false, { kind: "performer", id: "p1" }, signal)),
    { pages: [1, 3], outside: [] },
    "a performer's scenes are found by their pages in the queue",
  );
  assert.equal(performerRequests.length, 2);
  for (const { query, options } of performerRequests) {
    assert.match(query, /MultiscreenSceneIds/, "places need only IDs");
    assert.strictEqual(options.signal, signal);
  }
  const wholeQueue = { q: "original search", page: 1, per_page: -1, sort: "random_123" };
  assert.deepEqual(plain(performerRequests.map(request => request.variables)), [
    {
      filter: wholeQueue,
      scene_filter: { performers: { value: ["p1"], modifier: "INCLUDES" }, AND: sceneScope.scene_filter },
    },
    { filter: wholeQueue, scene_filter: sceneScope.scene_filter },
  ]);
  assert.deepEqual(
    plain(
      (await performerQueries.findRelated(paged(markerScope), true, { kind: "performer", id: "p1" }, signal)).pages,
    ),
    [1, 3],
  );
  assert.match(performerRequests[2].query, /MultiscreenMarkerIds/);
  assert.deepEqual(plain(performerRequests[2].variables.scene_marker_filter), {
    tags: markerScope.scene_marker_filter.tags,
    scene_filter: { performers: { value: ["p1"], modifier: "INCLUDES" }, AND: { organized: true } },
  });
  await performerQueries.findRelated(paged(sceneScope), false, { kind: "studio", id: "s1" }, signal);
  assert.deepEqual(
    plain(performerRequests[4].variables.scene_filter),
    { studios: { value: ["s1"], modifier: "INCLUDES", depth: 0 }, AND: sceneScope.scene_filter },
    "a studio's scenes are found inside the session filter, without its child studios",
  );
  performerRequests.length = 4;
  const launchedPerformer = paged({
    filter: {},
    scene_filter: { performers: { value: ["p2"], modifier: "INCLUDES" } },
  });
  assert.deepEqual(
    plain(await performerQueries.findRelated(launchedPerformer, false, { kind: "performer", id: "p1" }, signal)),
    { pages: [1, 3], outside: [{ id: "x" }] },
    "a co-performer's scenes without the launch performer have no place in the queue",
  );
  assert.match(performerRequests[4].query, /MultiscreenPerformerScenes/, "those scenes load to play");
  assert.deepEqual(plain(performerRequests[4].variables.scene_filter), {
    performers: { value: ["p1"], modifier: "INCLUDES" },
  });
  assert.equal(await performerQueries.findPage(paged(sceneScope), false, "4", signal), 2);
  assert.deepEqual(plain(performerRequests.at(-1).variables), {
    filter: wholeQueue,
    scene_filter: sceneScope.scene_filter,
  });
  assert.equal(await performerQueries.findPage(paged(sceneScope), false, "gone", signal), undefined);
  await assert.rejects(
    performerQueries.findRelated({ filter: {}, ids: ["3"] }, false, { kind: "performer", id: "p1" }, signal),
    /searched locally/,
  );

  const performerVariables = await a.getSceneQueryVariables(nonRandom, {
    source: "performer-detail",
    performerId: "7",
  });
  assert.equal(performerVariables.filter.sort, "title");
  assert.equal(performerVariables.filter.per_page, a.getSceneLimit(nonRandom));
  assert.deepEqual(plain(performerVariables.scene_filter), {
    performers: { value: ["7"], modifier: "INCLUDES" },
  });
  const studioVariables = await a.getSceneQueryVariables(nonRandom, { source: "studio-detail", studioId: "9" });
  assert.deepEqual(plain(studioVariables.scene_filter), {
    studios: { value: ["9"], modifier: "INCLUDES", depth: 0 },
  });
  const tagVariables = await a.getSceneQueryVariables(nonRandom, { source: "tag-detail", tagId: "11" });
  assert.equal(tagVariables.filter.sort, "title");
  assert.deepEqual(plain(tagVariables.scene_filter), {
    tags: { value: ["11"], modifier: "INCLUDES", depth: 0 },
  });
  const tagSelectionVariables = await a.getSceneQueryVariables(nonRandom, {
    source: "tag-selection",
    selectedIds: ["11", "12"],
  });
  assert.deepEqual(plain(tagSelectionVariables.scene_filter.tags.value), ["11", "12"]);
  const groupVariables = await a.getSceneQueryVariables(nonRandom, { source: "group-detail", groupId: "21" });
  assert.equal(groupVariables.filter.sort, "group_scene_number", "list order plays one group in its own order");
  assert.deepEqual(plain(groupVariables.scene_filter), {
    groups: { value: ["21"], modifier: "INCLUDES", depth: 0 },
  });
  const groupSelectionVariables = await a.getSceneQueryVariables(nonRandom, {
    source: "group-selection",
    selectedIds: ["21", "22"],
  });
  assert.equal(groupSelectionVariables.filter.sort, "title", "several groups have no shared scene order");
  assert.deepEqual(plain(groupSelectionVariables.scene_filter.groups.value), ["21", "22"]);
  const randomGroup = await a.getSceneQueryVariables(defaults, { source: "group-detail", groupId: "21" });
  assert.match(randomGroup.filter.sort, /^random_\d+$/, "other orders still shuffle a group");
  const performerFilterVariables = await a.getSceneQueryVariables(nonRandom, {
    source: "performer-filter",
    filter: { sort: "title" },
    performerFilter: {},
  });
  assert.deepEqual(plain(performerFilterVariables.scene_filter.performers.value), ["p1"]);
  const tagRequests = [];
  const tagQueries = feature("queries").createQueries({
    graphql: async (query, variables) => {
      tagRequests.push({ query, variables });
      return { findTags: { tags: [{ id: "t1" }, { id: "t2" }] } };
    },
  });
  const tagFilterVariables = await tagQueries.getSceneQueryVariables(nonRandom, {
    source: "tag-filter",
    filter: { q: "outdoor", sort: "name" },
    tagFilter: { favorite: true },
  });
  assert.match(tagRequests[0].query, /MultiscreenTags/);
  assert.deepEqual(plain(tagRequests[0].variables), {
    filter: { q: "outdoor", sort: "name", page: 1, per_page: -1 },
    tag_filter: { favorite: true },
  });
  assert.deepEqual(plain(tagFilterVariables.scene_filter), {
    tags: { value: ["t1", "t2"], modifier: "INCLUDES", depth: 0 },
  });
  const groupRequests = [];
  const groupQueries = feature("queries").createQueries({
    graphql: async (query, variables) => {
      groupRequests.push({ query, variables });
      return { findGroups: { groups: [{ id: "g1" }] } };
    },
  });
  const groupFilterVariables = await groupQueries.getSceneQueryVariables(nonRandom, {
    source: "group-filter",
    filter: { q: "saga", sort: "name" },
    groupFilter: { rating100: { value: 60, modifier: "GREATER_THAN" } },
  });
  assert.match(groupRequests[0].query, /MultiscreenGroups/);
  assert.deepEqual(plain(groupRequests[0].variables), {
    filter: { q: "saga", sort: "name", page: 1, per_page: -1 },
    group_filter: { rating100: { value: 60, modifier: "GREATER_THAN" } },
  });
  assert.deepEqual(plain(groupFilterVariables), {
    filter: { page: 1, per_page: a.getSceneLimit(nonRandom), sort: "group_scene_number" },
    scene_filter: { groups: { value: ["g1"], modifier: "INCLUDES", depth: 0 } },
  });

  const launchContext = { source: "selection", selectedIds: ["1", "2"] };
  contexts.storeLaunchContext(launchContext);
  assert.deepEqual(plain(contexts.readLaunchContext()), launchContext);
  contexts.storeLaunchContext(null);
  assert.equal(contexts.readLaunchContext(), null);
  storedValues.set("multiscreen.launchContext", "{not json");
  assert.equal(contexts.readLaunchContext(), null, "corrupt launch context JSON must be ignored");
  storedValues.set("multiscreen.launchContext", JSON.stringify({ source: "selection", selectedIds: [] }));
  assert.equal(contexts.readLaunchContext(), null, "invalid launch contexts must be ignored");

  for (const [key, path, source] of [
    ["scene-list", "/scenes", "selection"],
    ["marker-list", "/scenes/markers", "marker-selection"],
    ["performer-list", "/performers", "performer-selection"],
    ["studio-list", "/studios", "studio-selection"],
    ["tag-list", "/tags", "tag-selection"],
    ["group-list", "/groups", "group-selection"],
  ]) {
    contexts.captureList(key, {
      filter: {
        makeFindFilter: () => ({ page: 2, per_page: 24, sort: "title" }),
        makeFilter: () => ({ favorite: true }),
      },
      selectedIds: new Set(["off-page", "5"]),
    });
    assert.deepEqual(plain(contexts.getLaunchContextForPath(path)), { source, selectedIds: ["off-page", "5"] });
    contexts.captureList(key, {
      filter: {
        makeFindFilter: () => ({ page: 2, per_page: 24, sort: "title" }),
        makeFilter: () => ({ favorite: true }),
      },
      selectedIds: new Set(),
    });
    assert.equal(contexts.getLaunchContextForPath(path).filter.page, undefined);
  }
  assert.equal(contexts.getLaunchContextForPath("/performers/123"), null);
  contexts.captureDetail("performer-detail", "123");
  assert.deepEqual(plain(contexts.getLaunchContextForPath("/performers/123")), {
    source: "performer-detail",
    performerId: "123",
  });
  assert.equal(contexts.getLaunchContextForPath("/performers/456"), null);
  contexts.captureDetail("studio-detail", "456");
  assert.deepEqual(plain(contexts.getLaunchContextForPath("/studios/456")), {
    source: "studio-detail",
    studioId: "456",
  });
  assert.equal(contexts.getLaunchContextForPath("/tags/789"), null);
  contexts.captureDetail("tag-detail", "789");
  assert.deepEqual(plain(contexts.getLaunchContextForPath("/tags/789/markers")), {
    source: "tag-detail",
    tagId: "789",
  });
  assert.equal(contexts.getLaunchContextForPath("/tags/new"), null);
  assert.equal(contexts.getLaunchContextForPath("/groups/31"), null);
  contexts.captureDetail("group-detail", "31");
  assert.deepEqual(plain(contexts.getLaunchContextForPath("/groups/31/scenes")), {
    source: "group-detail",
    groupId: "31",
  });
  assert.equal(contexts.getLaunchContextForPath("/groups/new"), null);

  // Lists announced by other plugins.
  const announcement = {
    version: 1,
    source: "CherryPick",
    path: "/plugins/cherrypick",
    kind: "scenes",
    ids: ["3", "1", "3", "2"],
    keepOrder: true,
    label: "  For you  ",
    unknownField: { ignored: true },
  };
  const parsed = {
    source: "CherryPick",
    path: "/plugins/cherrypick",
    kind: "scenes",
    ids: ["3", "1", "2"],
    keepOrder: true,
    label: "For you",
  };
  assert.deepEqual(plain(a.parseAnnouncement(announcement)), parsed, "a duplicate ID keeps its first position");
  assert.deepEqual(plain(a.parseAnnouncement({ ...announcement, ids: null, keepOrder: undefined, label: undefined })), {
    ...parsed,
    ids: null,
    keepOrder: false,
    label: "",
  });
  for (const malformed of [
    null,
    [],
    { ...announcement, version: 2 },
    { ...announcement, version: "1" },
    { ...announcement, source: " " },
    { ...announcement, path: "plugins/cherrypick" },
    { ...announcement, kind: "images" },
    { ...announcement, ids: undefined },
    { ...announcement, ids: "3" },
    { ...announcement, ids: [3] },
    { ...announcement, ids: ["3", "x"] },
    { ...announcement, keepOrder: "yes" },
    { ...announcement, label: 5 },
  ])
    assert.equal(a.parseAnnouncement(malformed), null, JSON.stringify(malformed));
  const longList = Array.from({ length: 10001 }, (_, index) => String(index));
  assert.equal(a.parseAnnouncement({ ...announcement, ids: longList }).ids.length, 10000, "a list keeps 10,000 items");
  assert.equal(a.parseAnnouncement({ ...announcement, label: "x".repeat(90) }).label.length, 80);
  const pluginList = { source: "plugin-list", kind: "markers", ids: [], keepOrder: false, label: "" };
  assert.equal(a.isMultiscreenLaunchContext(pluginList), true, "an empty list is a launch");
  assert.equal(a.isMultiscreenLaunchContext({ ...pluginList, kind: "images" }), false);
  assert.equal(a.isMultiscreenLaunchContext({ ...pluginList, ids: [1] }), false);
  assert.equal(a.isMultiscreenLaunchContext({ ...pluginList, keepOrder: undefined }), false);
  assert.equal(a.isMarkerLaunchContext(pluginList), true);
  assert.equal(a.isMarkerLaunchContext({ ...pluginList, kind: "scenes" }), false);

  const runTimers = () => {
    for (const [id, timer] of [...h.timers]) {
      h.timers.delete(id);
      timer.fn();
    }
  };
  runTimers();
  let notified = 0;
  const unsubscribe = contexts.subscribeToContextChanges(() => notified++);
  const announce = detail => {
    contexts.announce(detail);
    runTimers();
  };
  const listPath = "/plugins/cherrypick";
  const ids = path => contexts.getLaunchContextForPath(path)?.ids;
  announce(announcement);
  assert.equal(notified, 1);
  assert.deepEqual(plain(contexts.getLaunchContextForPath(listPath)), {
    source: "plugin-list",
    kind: "scenes",
    ids: ["3", "1", "2"],
    keepOrder: true,
    label: "For you",
  });
  assert.equal(ids("/plugins/other"), undefined, "a list applies only to its own path");
  announce({ ...announcement, label: "For you" });
  assert.equal(notified, 1, "an identical announcement changes nothing");
  announce({ ...announcement, source: "Other", ids: ["9"] });
  assert.equal(notified, 2);
  assert.deepEqual(plain(ids(listPath)), ["9"], "any plugin's list plays, and the most recent one wins");
  announce({ ...announcement, source: "Other", ids: null });
  assert.deepEqual(plain(ids(listPath)), ["3", "1", "2"], "a withdrawal restores the previous list");
  announce({ ...announcement, source: "Other", ids: null });
  assert.equal(notified, 3, "withdrawing again changes nothing");
  announce({ ...announcement, ids: [] });
  assert.deepEqual(plain(ids(listPath)), [], "an empty list is still a list");
  announce({ ...announcement, ids: null });
  assert.equal(contexts.getLaunchContextForPath(listPath), null, "the last withdrawal leaves the page as before");
  for (const path of ["/scenes", "/scenes/markers", "/performers", "/studios/4", "/tags/5/markers"])
    announce({ ...announcement, path });
  assert.equal(notified, 5, "pages Multiscreen reads itself ignore announcements");
  announce({ ...announcement, version: 2 });
  assert.equal(notified, 5, "malformed announcements are dropped");
  unsubscribe();

  const listContext = { source: "plugin-list", kind: "scenes", ids: ["5", "4"], keepOrder: true, label: "" };
  assert.deepEqual(plain(await a.getSceneQueryVariables(defaults, listContext)), {
    filter: { page: 1, per_page: a.getSceneLimit(defaults) },
    list: ["5", "4"],
  });
  assert.equal(await a.getSceneQueryVariables(defaults, { ...listContext, ids: [] }), null);
  assert.deepEqual(plain(a.getMarkerQueryVariables(defaults, { ...listContext, kind: "markers" }).list), ["5", "4"]);
  const callsBeforeCount = h.calls.length;
  assert.equal(await queries.getLiveSceneCount(listContext), 2);
  assert.equal(h.calls.length, callsBeforeCount, "a list is counted without a query");

  // Deleted items are dropped; search and performer buttons scan the library's matching IDs.
  const library = Array.from({ length: 2500 }, (_, index) => ({
    id: String(index + 1),
    title: (index % 2 ? "Odd " : "Even ") + index,
    performers: index % 500 === 0 ? [{ id: "p" }] : [],
  }));
  const byId = new Map(library.map(scene => [scene.id, scene]));
  const listRequests = [];
  const listQueries = feature("queries").createQueries({
    graphql: async (query, variables, options) => {
      listRequests.push({ query, variables, options });
      if (options?.signal?.aborted) throw new Error("aborted");
      if (variables.ids) {
        const missing = variables.ids.find(id => !byId.has(id));
        if (missing) throw new Error(`scene with id ${missing} not found`);
        return { findScenes: { count: variables.ids.length, scenes: variables.ids.map(id => byId.get(id)) } };
      }
      const { q } = variables.filter,
        { performers } = variables.scene_filter;
      const matching = library.filter(scene =>
        q ? scene.title.toLowerCase().includes(q) : scene.performers.some(({ id }) => id === performers.value[0]),
      );
      const { page, per_page: size } = variables.filter;
      return { findScenes: { scenes: matching.slice((page - 1) * size, page * size).map(({ id }) => ({ id })) } };
    },
  });
  const found = await listQueries.findListed(false, ["3", "9999", "1", "8888"]);
  assert.deepEqual(
    found.findScenes.scenes.map(scene => scene.id),
    ["3", "1"],
  );
  assert.equal(listRequests.length, 3, "each deleted item costs one retry");
  assert.deepEqual(plain((await listQueries.findListed(false, ["9999"])).findScenes), { count: 0, scenes: [] });
  const failing = feature("queries").createQueries({
    graphql: async () => {
      throw new Error("scene with id 1 not found; database is locked");
    },
  });
  await assert.rejects(failing.findListed(false, ["2"]), /database is locked/, "other errors are not retried");

  const scope = await listQueries.getSceneQueryVariables(defaults, {
    ...listContext,
    ids: library.map(scene => scene.id).reverse(),
  });
  listRequests.length = 0;
  const searchFor = q => ({ find: { q }, scene: {} });
  const searched = await listQueries.searchSession(scope, false, searchFor("odd"), 2, signal);
  assert.equal(searched.findScenes.count, 1250);
  assert.deepEqual(
    searched.findScenes.scenes.map(scene => scene.id),
    Array.from({ length: 10 }, (_, index) => String(2480 - 2 * index)),
    "results follow the list's order",
  );
  assert.deepEqual(plain(listRequests[0].variables), {
    filter: { page: 1, per_page: feature("queries").ID_PAGE_SIZE, sort: "id", direction: "ASC", q: "odd" },
    scene_filter: {},
  });
  assert.strictEqual(listRequests[0].options.signal, signal);
  assert.equal(listRequests.length, 3, "two pages of matching IDs, then one page of details");
  await listQueries.searchSession(scope, false, searchFor("odd"), 3, signal);
  assert.equal(listRequests.length, 4, "another page of the same search reuses the scan");
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(listQueries.searchSession(scope, false, searchFor("even"), 1, cancelled.signal), /aborted/);
  const beforeEven = listRequests.length;
  await listQueries.searchSession(scope, false, searchFor("even"), 1, signal);
  assert.equal(listRequests.length, beforeEven + 3, "a cancelled scan is not reused");
  const late = await listQueries.searchSession({ ...scope, list: ["2500", "1"] }, false, searchFor("odd"), 1, signal);
  assert.deepEqual(
    late.findScenes.scenes.map(scene => scene.id),
    ["2500"],
  );
  assert.equal(late.findScenes.count, 1, "matches outside the list never count or hide one inside it");
  listRequests.length = 0;
  const sorted = await listQueries.searchSession(
    scope,
    false,
    { find: { q: "odd", sort: "title", direction: "ASC" } },
    1,
    signal,
  );
  assert.deepEqual(plain(listRequests[0].variables.filter), {
    page: 1,
    per_page: feature("queries").ID_PAGE_SIZE,
    sort: "title",
    direction: "ASC",
    q: "odd",
  });
  assert.deepEqual(
    sorted.findScenes.scenes.slice(0, 2).map(scene => scene.id),
    ["2", "4"],
    "a chosen sort orders the list's matches the way Stash returns them",
  );

  listRequests.length = 0;
  const places = await listQueries.findRelated(scope, false, { kind: "performer", id: "p" }, signal);
  const held = scope.list.filter(id => byId.get(id)?.performers.some(performer => performer.id === "p"));
  const pageOf = id => Math.floor(scope.list.indexOf(id) / scope.filter.per_page) + 1;
  assert(held.length > 1);
  assert.deepEqual(plain(places), { pages: held.map(pageOf), outside: [] }, "in list order");
  await listQueries.findRelated(scope, false, { kind: "performer", id: "p" }, signal);
  assert.deepEqual(
    listRequests.map(request => request.variables.ids?.join() ?? "scan"),
    ["scan"],
    "one scan serves every step through the performer",
  );
  const markerRequests = [];
  const markerQueries = feature("queries").createQueries({
    graphql: async (query, variables) => {
      markerRequests.push({ query, variables });
      const rows = (variables.ids ?? ["7", "8", "9"]).map(id => ({ id, scene: { id: id === "9" ? "s2" : "s1" } }));
      return { findSceneMarkers: { count: rows.length, scene_markers: rows } };
    },
  });
  const markerList = { filter: { page: 1, per_page: 48 }, list: ["9", "8", "7"] };
  const markerSearch = await markerQueries.searchSession(
    markerList,
    true,
    { find: { q: "scene" }, scene: { organized: true } },
    1,
    signal,
  );
  assert.match(markerRequests[0].query, /MultiscreenMarkerIds/);
  assert.equal(markerRequests[0].variables.filter.q, "scene");
  assert.deepEqual(plain(markerRequests[0].variables.scene_marker_filter), { scene_filter: { organized: true } });
  assert.deepEqual(
    markerSearch.findSceneMarkers.scene_markers.map(marker => marker.id),
    ["9", "8", "7"],
  );
  const beforeUnfiltered = markerRequests.length;
  await markerQueries.searchSession(markerList, true, { find: {}, scene: {} }, 1, signal);
  assert.deepEqual(
    markerRequests.slice(beforeUnfiltered).map(request => request.variables.ids?.join() ?? "scan"),
    ["9,8,7"],
    "with nothing searched or filtered, the list is paged without a scan",
  );
  assert.deepEqual(plain(await markerQueries.findRelated(markerList, true, { kind: "performer", id: "p" }, signal)), {
    pages: [1],
    outside: [],
  });
  assert.deepEqual(plain(markerRequests.at(-1).variables.scene_marker_filter), {
    scene_filter: { performers: { value: ["p"], modifier: "INCLUDES" } },
  });

  const ordered = a.orderSelected([{ id: "b" }, { id: "a" }, { id: "c" }], ["c", "missing", "a"]);
  assert.deepEqual(
    ordered.map(item => item.id),
    ["c", "a"],
  );
  const emptyQueries = feature("queries").createQueries({
    graphql: async () => ({
      findPerformers: { performers: [] },
      findStudios: { studios: [] },
      findTags: { tags: [] },
      findGroups: { groups: [] },
    }),
  });
  for (const [source, key] of [
    ["performer-filter", "performerFilter"],
    ["studio-filter", "studioFilter"],
    ["tag-filter", "tagFilter"],
    ["group-filter", "groupFilter"],
  ]) {
    const context = { source, filter: {}, [key]: {} };
    assert.equal(await emptyQueries.getSceneQueryVariables(defaults, context), null);
    assert.equal(await emptyQueries.getLiveSceneCount(context), 0);
  }
  assert.equal(await queries.getLiveSceneCount({ source: "selection", selectedIds: ["x", "y"] }), 2);
  let now = 0;
  const cache = feature("counts").createCounts(() => now);
  cache.cacheSceneCount("empty", 0);
  assert.equal(cache.getCachedSceneCount("empty"), 0);
  now = 30001;
  assert.equal(cache.getCachedSceneCount("empty"), null);
  for (let i = 0; i < 101; i++) cache.cacheSceneCount(String(i), i);
  assert.equal(cache.getCachedSceneCount("0"), null);
  assert.equal(cache.getCachedSceneCount("100"), 100);
  cache.clear();
  assert.equal(cache.getCachedSceneCount("100"), null);
  // Keeping an autosave replaces a saved grid the server sees as the same name, so the browser asks first.
  const { sameSavedName } = feature("session");
  assert.equal(sameSavedName(" Evening  mix ", "evening mix"), true);
  assert.equal(sameSavedName("Evening	mix", "EVENING MIX"), true);
  assert.equal(sameSavedName("Evening mix", "Eveningmix"), false);
  assert.equal(sameSavedName("Evening\u0085mix", "Evening mix"), true, "NEL is whitespace on the server");
  assert.equal(sameSavedName("Evening\ufeffmix", "Evening mix"), false, "BOM is not");
  // SQLite NOCASE folds only ASCII letters.
  assert.equal(sameSavedName("Été", "été"), false);
  droppedLinks();
  await carriedQueue();
  delete global.window;
  console.log("DirtyMultiscreen settings, playlists, items, queries, contexts and cache modules passed");
}
/** What a link dragged from another tab brings to a screen. */
/** A queue taken from another session is searched and stepped through with that session's own query. */
async function carriedQueue() {
  const { runSource } = require("./plugin_paths");
  const { createQueries } = requireSource("DirtyMultiscreen", "src/queries.ts");
  const calls = [];
  const row = id => ({
    id: `9${id}`,
    title: `Marker ${id}`,
    seconds: 5,
    end_seconds: 9,
    primary_tag: { name: "tag" },
    scene: { id, title: id, paths: { stream: `/${id}` }, files: [] },
  });
  const rows = Array.from({ length: 6 }, (_, index) => row(String(index + 1)));
  const graphql = async (query, variables) => {
    calls.push(variables);
    const narrowed = JSON.stringify(variables).includes('"performers"');
    const found = narrowed ? [rows[4]] : rows;
    const { page = 1, per_page: size } = variables.filter;
    return {
      findSceneMarkers: {
        count: found.length,
        scene_markers: size > 0 ? found.slice((page - 1) * size, page * size) : found,
      },
    };
  };
  const catalog = runSource(
    "DirtyMultiscreen",
    "src/catalog.ts",
    {},
    { external: ["./runtime"], modules: { "./runtime": { queries: createQueries({ graphql }) } } },
  );
  const scope = { filter: { page: 1, per_page: 2, sort: "random_7" }, scene_marker_filter: { tags: { value: ["3"] } } };
  const deal = {
    ordering: { order: "list", spread: false, now: 0, distinct: false },
    split: false,
    seed: 1,
    screens: 1,
    screen: 0,
  };
  const queue = { session: { scope, marker: true, markerDuration: 20, deal } };
  const { signal } = new AbortController();
  const ids = items => Array.from(items, item => item.id);
  const page = await catalog.loadOwnPage(queue, 2, signal);
  assert.deepEqual(ids(page.lanes[0]), ["marker-93", "marker-94"]);
  assert.equal(page.pageCount, 3);
  assert.equal(await catalog.findOwnPage(queue, "marker-95", signal), 3, "an item's page, by its own ID");
  assert.deepEqual(
    Array.from((await catalog.findOwnRelated(queue, { kind: "performer", id: "8" }, signal)).pages),
    [3],
  );
  const found = await catalog.searchOwnQueue(queue, { find: { q: "x" }, scene: {} }, 1, signal);
  assert.equal(found.count, 6);
  assert.equal(found.items[0].playbackRange.end, 9);
  assert.ok(
    calls.every(call => call.scene_marker_filter.tags.value[0] === "3"),
    "always inside the session's own filter",
  );
}

function droppedLinks() {
  const { parseLink, holdsQuery } = feature("links");
  const origin = "http://localhost:9999";
  const parse = path => plain(parseLink(origin + path, origin));
  for (const [page, source, key] of [
    ["performers", "performer-detail", "performerId"],
    ["studios", "studio-detail", "studioId"],
    ["tags", "tag-detail", "tagId"],
    ["groups", "group-detail", "groupId"],
  ]) {
    const expected = { kind: "context", context: { source, [key]: "7" } };
    assert.deepEqual(parse(`/${page}/7`), expected);
    assert.deepEqual(parse(`/${page}/7/scenes?sortby=date`), expected);
  }
  assert.deepEqual(parse("/scenes/12"), { kind: "scene", id: "12" });
  assert.deepEqual(parse("/scenes/12?t=93.5"), { kind: "scene", id: "12", time: 93.5 });
  const criterion = '("type":"title","value":"a&b+c","modifier":"INCLUDES")';
  const listed = parse(`/scenes/12?qsort=random_5&qsortd=desc&qfq=x%20y&qfc=${encodeURIComponent(criterion)}&qfp=3`);
  const query = new URLSearchParams(listed.query);
  assert.deepEqual(
    [query.get("sortby"), query.get("sortdir"), query.get("q"), query.getAll("c")],
    ["random_5", "desc", "x y", [criterion]],
    "a scene keeps the search, filters and sort of the list it came from",
  );
  const filtered = parse(`/scenes?c=${encodeURIComponent(criterion)}&sortby=date&p=4&perPage=80`);
  assert.equal(filtered.kind, "filter");
  assert.deepEqual([...new URLSearchParams(filtered.query).keys()].sort(), ["c", "sortby"], "the page stays behind");
  for (const path of ["/images/3", "/galleries/3", "/scenes/markers?c=x", "/scenes/new", "/constructor/3", "/"])
    assert.equal(parse(path), null, path);
  assert.equal(parseLink("https://example.com/performers/7", origin), null, "another site's IDs mean nothing here");
  assert.equal(parseLink("", origin), null);
  assert.equal(parseLink(`# comment\r\n${origin}/tags/4\r\n`, origin).context.tagId, "4");
  // Stash's filter controls report their default filter before the link's.
  assert.equal(holdsQuery("sortby=date", "sortby=title&c=x"), false);
  assert.equal(holdsQuery("sortby=title", "sortby=title&c=x"), false);
  assert.equal(holdsQuery("sortby=title&c=rewritten", "sortby=title&c=x"), true);
  assert.equal(holdsQuery("sortby=title&q=other", "sortby=title"), false);
  assert.equal(holdsQuery("sortby=date&sortdir=asc&c=x", "c=x"), true, "a link without a sort takes any");
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
