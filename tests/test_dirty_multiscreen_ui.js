"use strict";
const assert = require("node:assert/strict"),
  { createMultiscreenHarness, FakeBroadcastChannel } = require("./multiscreen_harness"),
  { findAll, text } = require("./ui_harness");
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
async function start(options) {
  const h = createMultiscreenHarness(options);
  h.load();
  await h.flush();
  return h;
}
/**
 * The burger between the O counter and Close: edit mode, Grid, +, saved grids, Reshuffle with the scene orders, then
 * Playback with its settings.
 */
const mainMenu = h => h.nodes(node => node.type === "ActionMenu" && node.props.ariaLabel === "Menu")[0]?.props;
const menuItem = (h, key) => mainMenu(h)?.items.find(item => item && item.key === key);
/** Fit videos, the option after Grid. */
const toggleFit = h => menuItem(h, "fit").onSelect();
const fitOn = h => /\(on\)/.test(JSON.stringify(menuItem(h, "fit").label));
const fitMixed = h => /\(mixed\)/.test(JSON.stringify(menuItem(h, "fit").label));
/** The scene orders in Reshuffle's submenu. */
const orderItems = h => menuItem(h, "reshuffle").items;
const shuffleWith = (h, key) =>
  orderItems(h)
    .find(item => item.key === key)
    .onSelect();
const checkedOrder = h =>
  orderItems(h)
    .filter(item => JSON.stringify(item.label).includes("(current)"))
    .map(item => item.key)
    .join();
/** A checked option tells a screen reader "(on)" or "(current)" after its label. */
/** Presses Ctrl with `letter` on the window, as from the picture unless `target` says otherwise. */
async function pressKeys(h, letter, { shiftKey = false, target = { closest: () => null } } = {}) {
  const event = {
    key: shiftKey ? letter.toUpperCase() : letter,
    ctrlKey: true,
    shiftKey,
    altKey: false,
    metaKey: false,
    target,
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  h.window.emit("keydown", event);
  await h.flush();
  return event;
}
const menuChecked = (h, key) => /\((on|current)\)/.test(JSON.stringify(menuItem(h, key).label));
const MENU_KEYS = { "Edit screens": "edit", "Add a screen": "add", "Saved grids": "saved" };
/** Presses the round button with this label, or chooses the menu option of that name. */
function activate(h, label) {
  const button = h.button(label);
  if (button) return button.props.onClick();
  const item = menuItem(h, MENU_KEYS[label]);
  assert.ok(item, label + " is offered");
  assert.ok(!item.disabled, label + " is available");
  item.onSelect();
}
async function registration() {
  const h = await start();
  assert.equal(h.routes.length, 1);
  assert.equal(h.patchNames.length, 11);
  assert.equal(h.window.__dirtyMultiscreenSettings, undefined);
  assert.equal(h.window.__dirtyMultiscreenPlaylists, undefined);
  h.load();
  assert.equal(h.routes.length, 1, "a reloaded bundle never registers twice");
  assert.equal(h.patchNames.length, 11);
  // A failed registration is logged once and never retried.
  const partial = await start({
    patch: name => {
      if (name === "PerformerList") throw Error("host installed then threw");
    },
  });
  const patchCount = partial.patchNames.length;
  partial.load();
  assert.equal(partial.patchNames.length, patchCount);
  assert.equal(partial.routes.length, 1);
  assert.equal(partial.errors.length, 1);
  assert.match(String(partial.errors[0][0]), /\[multiscreen\] registration failed/);
}
async function contextsAndCounts() {
  const h = await start({ mode: "nav" });
  const filter = {
    makeFindFilter: () => ({ sort: "title", page: 5, per_page: 24 }),
    makeFilter: () => ({ favorite: true }),
  };
  for (const [name, path, source] of [
    ["SceneList", "/scenes", "selection"],
    ["SceneMarkerList", "/scenes/markers", "marker-selection"],
    ["PerformerList", "/performers", "performer-selection"],
    ["StudioList", "/studios", "studio-selection"],
    ["TagList", "/tags", "tag-selection"],
    ["GroupList", "/groups", "group-selection"],
  ]) {
    await h.path(path);
    h.patches.get(name)({ filter, selectedIds: new Set(["off-page", "2"]) });
    await h.tick();
    await h.tick();
    const nav = h.nodes(node => node.type === "NavAction")[0];
    nav.props.onClick();
    assert.deepEqual(JSON.parse(h.storage.get("multiscreen.launchContext")), {
      source,
      selectedIds: ["off-page", "2"],
    });
  }
  for (const [name, path, key] of [
    ["PerformerPage", "/performers/5", "performer"],
    ["StudioPage", "/studios/6", "studio"],
    ["TagPage", "/tags/7/scenes", "tag"],
    ["GroupPage", "/groups/8/scenes", "group"],
  ]) {
    await h.path(path);
    h.patches.get(name)({ [key]: { id: path.split("/")[2] } });
    await h.tick();
    h.nodes(node => node.type === "NavAction")[0].props.onClick();
    assert.equal(JSON.parse(h.storage.get("multiscreen.launchContext")).source, key + "-detail");
  }
  await h.path("/scenes");
  h.patches.get("SceneList")({ filter, selectedIds: new Set() });
  await h.tick(0);
  assert.ok(h.timers.size);
  await h.tick(300);
  assert.match(h.nodes(node => node.type === "NavAction")[0].props.label, /2 scenes/);
  const countCalls = h.calls.filter(call => call.query.includes("MultiscreenSceneCount")).length;
  h.patches.get("SceneList")({ filter, selectedIds: new Set() });
  await h.tick();
  assert.equal(h.calls.filter(call => call.query.includes("MultiscreenSceneCount")).length, countCalls);
  h.nodes(node => node.type === "NavAction")[0].props.onClick();
  assert.deepEqual(JSON.parse(h.storage.get("multiscreen.launchContext")), {
    source: "filter",
    filter: { sort: "title" },
    sceneFilter: { favorite: true },
  });
  await h.unmount();
  assert.equal(h.timers.size, 0);
  await h.unmount();
}
async function playbackAndCleanup() {
  const h = await start({ capture: true });
  assert.match(h.nodes(node => node.props.className?.startsWith("ms-route"))[0].props.className, /ms-docs-capture/);
  const active = () =>
    [...h.media]
      .filter(([, pair]) => pair.video.isConnected)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, pair]) => pair);
  assert.equal(h.nodes(node => /^ms-cell\b/.test(node.props.className ?? "")).length, 2);
  assert.equal(h.nodes(node => node.type === "native-player").length, 2);
  for (const pair of active()) {
    assert.equal(pair.player.muted(), true);
    assert.equal(pair.persist.enabled, false);
  }
  const pair = active()[0];
  pair.player.volume(0.35);
  pair.player.muted(false);
  await h.flush();
  const players = h.nodes(node => node.type === "native-player");
  assert.equal(players[0].props.initialTimestamp, 0);
  assert.equal(players[0].props.autoplay, true);
  assert.equal(players[0].props.permitLoop, false);
  players[0].props.onNext();
  await h.flush();
  assert.deepEqual(
    h.nodes(node => node.type === "native-player").map(node => node.props.scene.id),
    ["b", "a"],
  );
  assert.equal(pair.player.disposed, true);
  const next = active()[0];
  assert.equal(next.player.muted(), false, "pane audio survives advancing items");
  assert.equal(next.player.volume(), 0.35);
  h.nodes(node => node.type === "native-player")[0].props.onPrevious();
  await h.flush();
  assert.equal(h.nodes(node => node.type === "native-player")[0].props.scene.id, "a");
  const current = active();
  current[1].video.paused = true;
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  assert.equal(current[0].video.paused, true);
  h.document.hidden = false;
  h.document.emit("visibilitychange");
  assert.equal(current[0].video.playCount, 1);
  assert.equal(current[1].video.playCount, 0, "user-paused videos stay paused");
  h.document.hidden = true;
  current[1].video.paused = false;
  h.grid.emit("play", { target: current[1].video });
  assert.equal(current[1].video.paused, true, "new autoplay while hidden is paused");
  h.document.hidden = false;
  h.document.emit("visibilitychange");
  assert.equal(current[1].video.playCount, 1);
  const old = current[0].player,
    ready = old.readyCallback;
  h.replacePlayer(current[0]);
  assert.equal(old.handlers.get("volumechange").size, 0);
  ready();
  assert.equal(current[0].player.muted(), false);
  const mounted = current[0].player,
    lookup = current[0].tile.querySelector;
  current[0].tile.querySelector = selector => (selector === "video-js" ? null : lookup(selector));
  h.observers.filter(observer => observer.connected).forEach(observer => observer.callback());
  assert.equal(mounted.handlers.get("volumechange").size, 0, "removed players lose their listeners before replacement");
  current[0].tile.querySelector = lookup;
  h.observers.filter(observer => observer.connected).forEach(observer => observer.callback());
  assert.equal(mounted.handlers.get("volumechange").size, 1);
  await h.unmount();
  assert.equal(h.nodes(node => node.type === "native-player").length, 0);
  assert.ok(h.observers.every(observer => !observer.connected));
  assert.equal(h.document.handlers.get("visibilitychange").size, 0);
  assert.equal(h.grid.handlers.get("play").size, 0);
  for (const item of h.media.values()) assert.equal(item.player.handlers.get("volumechange")?.size || 0, 0);
  assert.equal(h.timers.size, 0);
}
async function markersAndLoops() {
  const scenes = [{ id: "a", title: "Alpha", paths: { stream: "/a" }, files: [{ duration: 10 }] }],
    marker = { id: "m", title: "Range", seconds: 2, end_seconds: 4, primary_tag: { name: "Test" }, scene: scenes[0] };
  const h = await start({
    scenes,
    markers: [marker],
    launch: { source: "marker-selection", selectedIds: ["m"] },
    settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: true, loopScenes: true },
  });
  const player = h.nodes(node => node.type === "native-player")[0];
  assert.equal(player.props.initialTimestamp, 0, "native startup must not seek before a playable source exists");
  const pair = [...h.media.values()][0];
  assert.equal(pair.video.currentTime, 2);
  assert.equal(pair.player.handlers.get("timeupdate").size, 1);
  pair.video.currentTime = 4;
  pair.player.emit("timeupdate");
  assert.equal(pair.video.currentTime, 2, "marker loops at explicit end");
  pair.video.currentTime = 3;
  pair.player.emit("timeupdate");
  pair.video.currentTime = 4;
  pair.player.emit("timeupdate");
  assert.equal(pair.video.currentTime, 2);
  pair.video.currentTime = 6;
  player.props.onComplete();
  assert.equal(pair.video.currentTime, 2, "native completion loops to marker start");
  // A finished video is paused, and native setTimestamp only seeks a paused player.
  pair.video.currentTime = 6;
  pair.video.paused = true;
  let playedFrom = null;
  const play = pair.player.play;
  pair.player.play = function () {
    playedFrom = pair.video.currentTime;
    return play.call(this);
  };
  player.props.onComplete();
  assert.equal(pair.video.paused, false, "a looping pane plays again after its scene ends");
  assert.equal(playedFrom, 2, "the pane seeks before playing, so no stale frame shows");
  await h.unmount();
  assert.equal(pair.player.handlers.get("timeupdate").size, 0);
  assert.equal(pair.player.disposed, true);
  assert.ok(h.observers.every(observer => !observer.connected));
  const advance = await start({
    scenes,
    markers: [marker, { ...marker, id: "n", title: "Fallback", seconds: 5, end_seconds: null }],
    launch: { source: "marker-selection", selectedIds: ["m", "n"] },
    settings: {
      rows: 1,
      columns: 1,
      sceneOrder: "list",
      randomStart: true,
      loopScenes: false,
      markerDuration: 2,
    },
  });
  let active = [...advance.media.values()].find(value => value.video.isConnected);
  active.video.currentTime = 4;
  active.player.emit("timeupdate");
  active.player.emit("timeupdate");
  await advance.flush();
  assert.equal(
    [...advance.media.values()].find(value => value.video.isConnected).video.currentTime,
    5,
    "one advance at the marker boundary",
  );
  active = [...advance.media.values()].find(value => value.video.isConnected);
  active.video.currentTime = 7;
  active.player.emit("timeupdate");
  await advance.flush();
  assert.equal(
    [...advance.media.values()].find(value => value.video.isConnected).video.currentTime,
    2,
    "fallback duration advances and wraps",
  );
  await advance.unmount();
}
async function markerSeeking() {
  for (const loopScenes of [true, false]) {
    for (const transcode of [false, true]) {
      const scene = { id: "a", paths: { stream: "/a" }, files: [{ duration: 20 }] };
      const markers = [
        { id: "m", title: "First", seconds: 2, end_seconds: 4, primary_tag: { name: "Test" }, scene },
        { id: "n", title: "Next", seconds: 10, end_seconds: 12, primary_tag: { name: "Test" }, scene },
      ];
      const options = {
        scenes: [scene],
        markers,
        launch: { source: "marker-selection", selectedIds: ["m", "n"] },
        settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: false, loopScenes },
      };
      const playerOptions = { ...options, readyState: 0 };
      const h = await start(playerOptions);
      const active = () => [...h.media.values()].find(pair => pair.video.isConnected);
      const pair = active();
      if (transcode) {
        let offset = 0;
        pair.player.currentTime = value => {
          if (value === undefined) return offset + pair.video.currentTime;
          offset = value;
          pair.video.currentTime = 0;
        };
      }
      playerOptions.readyState = 4;
      pair.player.emit("canplay");
      await h.flush();
      assert.equal(pair.player.currentTime(), 2);
      const seek = async seconds => {
        pair.video.seeking = true;
        pair.player.currentTime(seconds);
        // The seek bar can publish timeupdate before the browser dispatches seeking.
        pair.player.emit("timeupdate");
        assert.equal(pair.player.currentTime(), seconds, "a seek must not be redirected before seeking fires");
        pair.player.emit("seeking");
        pair.video.seeking = false;
        // The final timeupdate can precede seeked, after the native seeking flag has cleared.
        pair.player.emit("timeupdate");
        assert.equal(pair.player.currentTime(), seconds, "a seek must not be redirected before seeked fires");
        pair.player.emit("seeked");
        pair.player.emit("timeupdate");
        await h.flush();
        assert.equal(active(), pair, "seeking never advances the marker queue");
        assert.equal(pair.player.currentTime(), seconds);
      };
      await seek(4);
      pair.video.currentTime += 1;
      pair.player.emit("timeupdate");
      await h.flush();
      assert.equal(pair.player.currentTime(), 5, "playback continues beyond a marker after seeking to its end");
      await seek(6);
      h.window.emit("pagehide");
      const reopened = await start({ ...options, launch: undefined, localStorage: new Map(h.localStorage) });
      const restored = [...reopened.media.values()].find(media => media.video.isConnected);
      assert.equal(restored.player.currentTime(), 6, "saved positions beyond the marker end resume there");
      restored.player.emit("timeupdate");
      await reopened.flush();
      assert.equal(restored.video.isConnected, true);
      assert.equal(restored.player.currentTime(), 6, "restoring beyond the end does not loop or advance immediately");
      await reopened.unmount();

      await seek(3);
      await seek(1);
      pair.video.currentTime += 3;
      pair.player.emit("timeupdate");
      await h.flush();
      assert.equal(
        active().player.currentTime(),
        loopScenes ? 2 : 10,
        "playing across the end loops or advances again",
      );
      if (loopScenes) {
        h.nodes(node => node.type === "native-player")[0].props.onNext();
        await h.flush();
      }
      assert.equal(active().player.currentTime(), 10);
      active().video.currentTime = 12;
      active().player.emit("timeupdate");
      await h.flush();
      assert.equal(active().player.currentTime(), loopScenes ? 10 : 2, "the next marker retains its own boundary");
      await h.unmount();
      assert.equal(pair.player.handlers.get("seeking").size, 0);
      assert.equal(pair.player.handlers.get("seeked").size, 0);
    }
  }
}

async function sceneHeaderActions() {
  const scenes = [
      { id: "a", title: "Alpha", paths: { stream: "/a" } },
      { id: "b", title: "Beta", paths: { stream: "/b" } },
    ],
    pending = [];
  const h = await start({
    scenes,
    settings: { rows: 1, columns: 2, sceneOrder: "list", splitScenes: true, randomStart: false },
    graphql: (query, variables) => {
      if (query.includes("MultiscreenScenes")) return { findScenes: { count: 2, scenes } };
      const request = deferred();
      pending.push({ ...request, query, id: variables.id });
      return request.promise;
    },
  });
  const links = h.nodes(node => node.type === "NavLink" && node.props.className?.includes("ms-scene-link"));
  assert.deepEqual(
    links.map(link => [link.props.to, link.props["aria-label"], link.props.target]),
    [
      ["/scenes/a", "Open scene page for Alpha", "_blank"],
      ["/scenes/b", "Open scene page for Beta", "_blank"],
    ],
    "each screen links to its scene with an icon instead of its title",
  );
  assert.doesNotMatch(h.text(), /Alpha|Beta/, "titles are no longer shown as text");
  const sceneCounter = screen =>
    h.nodes(
      node => node.type === "IconButton" && node.props.ariaLabel?.includes(`O to the scene on screen ${screen}`),
    )[0];
  sceneCounter(2).props.onClick();
  sceneCounter(2).props.onClick();
  await h.flush();
  assert.deepEqual(
    pending.map(request => [request.id, /sceneIncrementO/.test(request.query)]),
    [["b", true]],
    "one press adds one O to only that screen's scene",
  );
  assert.equal(sceneCounter(2).props.busy, true);
  pending[0].resolve({ sceneIncrementO: 7 });
  await h.flush();
  assert.match(sceneCounter(2).props.ariaLabel, /\(now 7\)/);
  assert.match(h.text(), /O counter is now 7/);
  await h.tick(1500);
  assert.doesNotMatch(h.text(), /O counter is now/, "the confirmation clears");
  sceneCounter(2).props.onClick();
  await h.flush();
  pending[1].reject(Error("offline"));
  await h.flush();
  assert.match(sceneCounter(2).props.ariaLabel, /^Could not add an O/);
  sceneCounter(2).props.onClick();
  await h.flush();
  assert.equal(pending.length, 3, "a failed O can be retried");
  const visible = h.nodes(node => node.type === "IconButton" && node.props.ariaLabel?.startsWith("Increase O"))[0];
  assert.equal(visible.props.icon, undefined, "the visible-scenes button draws its own drops");
  const floating = () => h.nodes(node => node.props.className?.startsWith("ms-floating"))[0].props.className;
  // The row holds the O counter for the visible scenes, the menu with the other main actions, pause, then Close at the corner.
  assert.deepEqual(
    findAll(
      h.nodes(node => node.props.className?.startsWith("ms-floating"))[0],
      node => node.type === "IconButton" || node.type === "ActionMenu",
    ).map(node => node.props.ariaLabel),
    [visible.props.ariaLabel, "Menu", "Pause all screens", "Close DirtyMultiscreen"],
  );
  const pointer = (clientX, clientY, pointerType = "mouse") =>
    h.window.emit("pointermove", { clientX, clientY, pointerType });
  assert.equal(floating(), "ms-floating");
  await h.tick(3000);
  assert.equal(floating(), "ms-floating ms-floating-idle", "the top-right buttons hide after the player opens");
  pointer(400, 500);
  await h.tick(3000);
  assert.equal(floating(), "ms-floating ms-floating-idle", "moving elsewhere in the window does not show them");
  pointer(1400, 120);
  await h.flush();
  assert.equal(floating(), "ms-floating", "the mouse near them shows them");
  await h.tick(5000);
  assert.equal(floating(), "ms-floating", "they stay while the mouse rests near them");
  pointer(1000, 500);
  await h.tick(2900);
  assert.equal(floating(), "ms-floating");
  pointer(1560, 40);
  await h.tick(3000);
  assert.equal(floating(), "ms-floating", "coming back near them in time keeps them");
  h.document.emit("pointerout", { relatedTarget: null });
  await h.tick(3000);
  assert.equal(floating(), "ms-floating ms-floating-idle", "the mouse leaving the window hides them");
  h.window.emit("pointerdown", { pointerType: "touch" });
  await h.flush();
  assert.equal(floating(), "ms-floating", "a touch shows them for a while");
  await h.tick(3000);
  assert.equal(floating(), "ms-floating ms-floating-idle");
  activate(h, "Edit screens");
  await h.flush();
  assert.equal(floating(), "ms-floating", "entering edit mode reveals the toolbar even while idle");
  pointer(200, 200);
  h.document.emit("pointerout", { relatedTarget: null });
  await h.tick(3000);
  assert.equal(floating(), "ms-floating", "the toolbar stays visible throughout edit mode");
  h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === "Finish editing screens")[0].props.onClick();
  await h.flush();
  await h.tick(2900);
  assert.equal(floating(), "ms-floating", "leaving edit mode starts a fresh idle delay");
  await h.tick(3000);
  assert.equal(floating(), "ms-floating ms-floating-idle", "the toolbar hides normally after editing");
  // Each screen's buttons form one group at its top left and follow the same rule, measured from that group.
  const group = () => h.nodes(node => node.props.className?.startsWith("ms-pane-navigation"))[0].props.className;
  assert.equal(group(), "ms-pane-navigation ms-idle", "a screen's buttons hide after a while");
  pointer(400, 500);
  await h.flush();
  assert.equal(group(), "ms-pane-navigation ms-idle", "moving elsewhere does not show them");
  pointer(60, 30);
  await h.flush();
  assert.equal(group(), "ms-pane-navigation", "the mouse near them shows them");
  pointer(680, 30);
  await h.tick(3000);
  assert.equal(group(), "ms-pane-navigation ms-idle", "they hide a while after the mouse moves away");
  pointer(60, 30);
  await h.flush();
  h.document.emit("pointerout", { relatedTarget: null });
  await h.tick(3000);
  assert.equal(group(), "ms-pane-navigation ms-idle", "the mouse leaving the window hides them");
  activate(h, "Edit screens");
  await h.flush();
  await h.tick(3000);
  assert.equal(group(), "ms-pane-navigation", "edit mode keeps them visible");
  h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === "Finish editing screens")[0].props.onClick();
  await h.flush();
  await h.unmount();
  pending[2].resolve({ sceneIncrementO: 8 });
  await h.flush();
  assert.equal(h.timers.size, 0);
}

async function visibleCounterSetting() {
  const scenes = [{ id: "a", title: "A", paths: { stream: "/a" } }];
  const counter = h =>
    h.nodes(node => node.type === "IconButton" && node.props.ariaLabel?.startsWith("Increase O")).length;
  const settings = { rows: 1, columns: 1 };
  const shown = await start({ scenes, settings });
  assert.equal(counter(shown), 1, "the O button for every screen shows by default");
  await shown.unmount();
  const hidden = await start({ scenes, settings: { ...settings, showVisibleOCounter: false } });
  assert.equal(counter(hidden), 0, "the setting hides it");
  assert(hidden.button("Add an O to the scene on screen 1"), "each screen's own O button stays");
  assert(mainMenu(hidden), "the menu stays");
  await hidden.unmount();
}
async function counters() {
  const pending = [],
    h = await start({
      graphql: (query, variables) => {
        if (query.includes("MultiscreenScenes"))
          return {
            findScenes: {
              count: 2,
              scenes: [
                { id: "a", paths: { stream: "/a" } },
                { id: "b", paths: { stream: "/b" } },
              ],
            },
          };
        const request = deferred();
        pending.push({ ...request, id: variables.id });
        return request.promise;
      },
    });
  const counter = () =>
    h.nodes(node => node.type === "IconButton" && node.props.ariaLabel?.startsWith("Increase O"))[0];
  counter().props.onClick();
  counter().props.onClick();
  await h.flush();
  assert.deepEqual(
    pending.map(request => request.id),
    ["a"],
  );
  let wrapper = h.nodes(node => node.props.className?.includes("ms-o-counter-dismissing"))[0];
  wrapper.props.onAnimationEnd({ target: wrapper, currentTarget: wrapper });
  await h.flush();
  assert.equal(counter(), undefined);
  pending[0].resolve();
  await h.flush();
  assert.match(h.text(), /O counters increased/);
  h.nodes(node => node.type === "native-player")[0].props.onNext();
  await h.flush();
  assert.equal(counter(), undefined, "success remains dismissed across playback");
  await h.unmount();
  const retryPending = [],
    retry = await start({
      graphql: (query, variables) => {
        if (query.includes("MultiscreenScenes"))
          return { findScenes: { count: 1, scenes: [{ id: "a", paths: { stream: "/a" } }] } };
        const request = deferred();
        retryPending.push({ ...request, id: variables.id });
        return request.promise;
      },
    });
  retry.nodes(node => node.type === "IconButton" && node.props.ariaLabel?.startsWith("Increase O"))[0].props.onClick();
  await retry.flush();
  retryPending[0].reject(Error("offline"));
  await retry.flush();
  retry.nodes(node => node.type === "IconButton" && node.props.ariaLabel?.includes("retry failed"))[0].props.onClick();
  await retry.flush();
  assert.deepEqual(
    retryPending.map(request => request.id),
    ["a", "a"],
  );
  await retry.unmount();
  retryPending[1].resolve();
  await retry.flush();
  const partialPending = [],
    partial = await start({
      settings: { rows: 1, columns: 2, splitScenes: true, sceneOrder: "list", randomStart: false },
      graphql: (query, variables) => {
        if (query.includes("MultiscreenScenes"))
          return {
            findScenes: {
              count: 3,
              scenes: [
                { id: "a", paths: { stream: "/a" } },
                { id: "b", paths: { stream: "/b" } },
                { id: "c", paths: { stream: "/c" } },
              ],
            },
          };
        const request = deferred();
        partialPending.push({ ...request, id: variables.id });
        return request.promise;
      },
      scenes: [
        { id: "a", paths: { stream: "/a" } },
        { id: "b", paths: { stream: "/b" } },
        { id: "c", paths: { stream: "/c" } },
      ],
    });
  partial
    .nodes(node => node.type === "IconButton" && node.props.ariaLabel?.startsWith("Increase O"))[0]
    .props.onClick();
  await partial.flush();
  assert.deepEqual(
    partialPending.map(request => request.id),
    ["a", "b"],
  );
  partialPending[0].resolve();
  partialPending[1].reject(Error("offline"));
  await partial.flush();
  partial.nodes(node => node.type === "native-player")[0].props.onNext();
  await partial.flush();
  partial
    .nodes(node => node.type === "IconButton" && node.props.ariaLabel?.includes("retry failed"))[0]
    .props.onClick();
  await partial.flush();
  assert.deepEqual(
    partialPending.map(request => request.id),
    ["a", "b", "b"],
    "retry only failed original IDs after playback advances",
  );
  partialPending[2].resolve();
  await partial.flush();
  await partial.unmount();
}
async function stablePaneSubscriptions() {
  const scenes = ["a", "b"].map(id => ({ id, title: id, paths: { stream: "/" + id }, files: [{ duration: 10 }] }));
  const markers = scenes.map((scene, index) => ({
    id: "marker-" + index,
    scene,
    title: "Marker " + index,
    seconds: 1,
    end_seconds: 4,
  }));
  const h = await start({
    scenes,
    markers,
    launch: { source: "marker-selection", selectedIds: markers.map(marker => marker.id) },
    settings: {
      rows: 1,
      columns: 2,
      sceneOrder: "list",
      splitScenes: false,
      avoidDuplicates: false,
      loopScenes: false,
    },
  });
  const panes = h.nodes(node => node.type === "native-player");
  const media = [...h.media.values()].filter(pair => pair.video.isConnected);
  const other = media[1];
  const observed = h.observers.filter(observer => observer.connected && observer.target === other.tile);
  const timeListener = [...other.player.handlers.get("timeupdate")][0];
  const volumeListener = [...other.player.handlers.get("volumechange")][0];
  const next = panes[1].props.onNext;
  const complete = panes[1].props.onComplete;
  const count = h.observers.length;
  panes[0].props.onNext();
  await h.flush();
  assert.ok(
    observed.every(observer => observer.connected),
    "advancing another pane retains its observers",
  );
  assert.equal([...other.player.handlers.get("timeupdate")][0], timeListener);
  assert.equal([...other.player.handlers.get("volumechange")][0], volumeListener);
  const fresh = h.nodes(node => node.type === "native-player");
  assert.equal(fresh[1].props.onNext, next);
  assert.equal(fresh[1].props.onComplete, complete);
  assert.equal(h.observers.length, count + 2, "only the replaced marker's two observers mount");
  other.video.currentTime = 4;
  other.player.emit("timeupdate");
  await h.flush();
  assert.equal(
    h.nodes(node => node.type === "native-player")[1].props.scene.id,
    "b",
    "retained listener uses current navigation",
  );
  await h.unmount();
  assert.ok(h.observers.every(observer => !observer.connected));
}
async function gridsAndAsync() {
  // Every cell plays.
  const grid = await start({ settings: { rows: 2, columns: 2, sceneOrder: "list" } });
  assert.equal(grid.nodes(node => node.type === "native-player").length, 4);
  await grid.unmount();
  const h = await start({
    settings: {
      rows: 1,
      columns: 2,
      splitScenes: true,
      sceneOrder: "list",
      pauseWhenHidden: false,
      randomStart: false,
      // Recent grids save when the tab is hidden; without them nothing listens.
      recentGrids: 0,
    },
  });
  assert.equal(h.nodes(node => node.type === "native-player").length, 2);
  assert.deepEqual(
    h.nodes(node => node.type === "native-player").map(node => node.props.scene.id),
    ["a", "b"],
  );
  assert.equal(h.document.handlers.get("visibilitychange"), undefined);
  await h.unmount();
  const settings = deferred(),
    late = await start({ loadSettings: () => settings.promise });
  await late.unmount();
  settings.resolve({});
  await late.flush();
  assert.equal(late.nativeCalls.length, 0);
  const media = deferred(),
    pending = await start({ graphql: () => media.promise });
  await pending.unmount();
  media.resolve({ findScenes: { count: 1, scenes: [{ id: "late", paths: { stream: "/late" } }] } });
  await pending.flush();
  assert.equal(pending.nativeCalls.length, 0);
  const native = deferred(),
    loader = createMultiscreenHarness();
  delete loader.window.PluginApi.components.ScenePlayer;
  loader.hub.native.loadComponent = () => native.promise;
  loader.load();
  await loader.flush();
  await loader.unmount();
  native.resolve(() => null);
  await loader.flush();
  assert.equal(loader.nativeCalls.length, 0);
  const random = createMultiscreenHarness({
    settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: true },
  });
  require("node:vm").runInContext("Math.random=()=>.25", random.context);
  random.load();
  await random.flush();
  assert.equal(random.nodes(node => node.type === "native-player")[0].props.initialTimestamp, 0);
  assert.equal([...random.media.values()].find(value => value.video.isConnected).video.currentTime, 2.5);
  await random.unmount();
}
async function playableStartupAndTranscodeClock() {
  const scene = {
    id: "a",
    title: "Alpha",
    paths: { stream: "/a", vtt: "/a_thumbs.vtt" },
    files: [{ duration: 10 }],
    resume_time: 9,
  };
  const h = createMultiscreenHarness({
    readyState: 0,
    scenes: [scene],
    settings: { rows: 1, columns: 1, randomStart: true },
  });
  require("node:vm").runInContext("Math.random=()=>.5", h.context);
  h.load();
  await h.flush();
  const native = h.nodes(node => node.type === "native-player")[0];
  const pair = [...h.media.values()].find(value => value.video.isConnected);
  assert.equal(native.props.initialTimestamp, 0, "no timestamp is queued against the unready source");
  assert.equal(native.props.scene.resume_time, 0, "the native resume preference cannot race the requested start");
  assert.equal(scene.resume_time, 9, "shared scene data stays unchanged");
  assert.equal(native.props.scene.paths.vtt, null, "multiscreen disables native seek thumbnail previews");
  assert.equal(native.props.scene.paths.stream, "/a", "seeking and playback retain the scene stream");
  assert.equal(scene.paths.vtt, "/a_thumbs.vtt", "the regular scene player retains its seek preview source");
  assert.equal(pair.video.currentTime, 0);
  pair.player.emit("canplay");
  assert.equal(pair.video.currentTime, 0, "an unready fallback cannot consume the starting seek");
  pair.player.readyState = () => 4;
  pair.video.duration = 4;
  pair.player.emit("canplay");
  pair.player.readyState = () => 0;
  await h.flush();
  assert.equal(
    pair.video.currentTime,
    0,
    "a source reload inside canplay postpones the seek until its replacement is ready",
  );
  pair.player.readyState = () => 4;
  pair.player.emit("canplay");
  pair.video.currentTime = 0;
  await h.flush();
  assert.equal(pair.video.currentTime, 3.99, "the requested start is bounded by the playable source's duration");
  pair.video.currentTime = 1;
  pair.player.emit("canplay");
  assert.equal(pair.video.currentTime, 1, "rebuffering and quality changes do not repeat the starting seek");
  const old = pair.player;
  h.replacePlayer(pair);
  old.readyCallbacks.forEach(callback => callback());
  assert.equal(pair.video.currentTime, 0, "late ready callbacks from a replaced player cannot seek its replacement");
  pair.player.readyState = () => 4;
  pair.player.emit("canplay");
  await h.flush();
  assert.equal(pair.video.currentTime, 5, "a replacement native player receives its own playable start");
  await h.unmount();
  assert.equal(pair.player.handlers.get("canplay").size, 0);
  assert.equal(pair.player.handlers.get("timeupdate").size, 0);
  pair.player.emit("canplay");

  const leaving = await start({
    readyState: 0,
    settings: { rows: 1, columns: 1, randomStart: true },
  });
  const pending = [...leaving.media.values()].find(value => value.video.isConnected);
  pending.player.readyState = () => 4;
  pending.player.emit("canplay");
  await leaving.unmount();
  assert.equal(pending.video.currentTime, 0, "unmount cancels an initial seek queued by canplay");

  const marker = { id: "m", title: "Range", seconds: 2, end_seconds: 4, primary_tag: { name: "Test" }, scene };
  const m = await start({
    readyState: 0,
    scenes: [scene],
    markers: [marker],
    launch: { source: "marker-selection", selectedIds: ["m"] },
    settings: { rows: 1, columns: 1, randomStart: false, loopScenes: true },
  });
  const transcoded = [...m.media.values()].find(value => value.video.isConnected);
  let offset = 0;
  transcoded.player.currentTime = value => {
    if (value === undefined) return offset + transcoded.video.currentTime;
    offset = value;
    transcoded.video.currentTime = 0;
  };
  transcoded.player.readyState = () => 4;
  transcoded.player.emit("canplay");
  await m.flush();
  assert.equal(offset, 2);
  assert.equal(
    transcoded.video.currentTime,
    0,
    "transcoded media starts at zero while its scene clock includes the offset",
  );
  transcoded.video.currentTime = 1;
  transcoded.player.emit("timeupdate");
  assert.equal(transcoded.player.currentTime(), 3);
  transcoded.video.currentTime = 2;
  transcoded.player.emit("timeupdate");
  assert.equal(transcoded.player.currentTime(), 2, "marker looping uses full-scene time at the segment boundary");
  await m.unmount();
}

async function independentNativePlayerIdentities() {
  const scenes = [12, 16, 24, 20].map((duration, index) => ({
    id: String(index),
    title: `Duration ${duration}`,
    paths: { stream: `/${index}` },
    files: [{ duration }],
  }));
  const h = await start({
    scenes,
    settings: { rows: 2, columns: 2, splitScenes: true, sceneOrder: "list", randomStart: false },
  });
  const pairs = [...h.media.values()].filter(pair => pair.video.isConnected);
  const ids = pairs.map(pair => pair.player.id());
  assert.equal(new Set(ids).size, 4, "native players cannot share Stash's hardcoded ID");
  for (const { player } of pairs) {
    const registry = player.constructor.players;
    assert.equal(registry[player.id()], player);
    assert.equal(player.el().id, player.id());
    assert.equal(player.tech_.el().playerId, player.id());
    assert.equal(player.tech_.el().id, player.tech_.id_);
    assert.equal(player.tech_.options_.techId, player.tech_.id_);
    const streamingPlayer = registry[player.tech_.options_.playerId];
    assert.equal(streamingPlayer, player, "a streaming tech resolves its own player");
    assert.equal(streamingPlayer.duration(), player.duration(), "duration reads cannot use another pane's clock");
  }
  assert.deepEqual(
    pairs.map(pair => pair.player.duration()).sort((a, b) => a - b),
    [12, 16, 20, 24],
  );
  const registry = pairs[0].player.constructor.players;
  await h.unmount();
  assert.equal(Object.values(registry).filter(Boolean).length, 0, "native disposal removes all pane registrations");
}

async function staleCounts() {
  const request = deferred(),
    h = await start({ mode: "nav", graphql: () => request.promise }),
    filter = { makeFindFilter: () => ({ sort: "title" }), makeFilter: () => ({}) };
  h.patches.get("SceneList")({ filter, selectedIds: new Set() });
  await h.tick(0);
  await h.tick(300);
  h.patches.get("SceneList")({ filter, selectedIds: new Set(["one"]) });
  await h.tick(0);
  await h.tick(0);
  request.resolve({ findScenes: { count: 99 } });
  await h.flush();
  assert.match(h.nodes(node => node.type === "NavAction")[0].props.label, /1 scenes/);
  await h.unmount();
  assert.equal(h.timers.size, 0);
}
async function sceneSearch() {
  const scenes = ["a", "b", "c"].map(id => ({ id, title: "Title " + id, paths: { stream: "/" + id } }));
  const requests = [];
  const h = await start({
    scenes,
    launch: {
      source: "filter",
      filter: { q: "session term" },
      sceneFilter: { rating100: { value: 40, modifier: "GREATER_THAN" } },
    },
    graphql: (query, variables, options) => {
      if (query.includes("MultiscreenScenes"))
        return {
          findScenes: { count: 25, scenes: variables.filter.page === 1 ? scenes.slice(0, 2) : scenes.slice(2) },
        };
      if (query.includes("MultiscreenSceneSearch")) {
        const pending = deferred();
        requests.push({ ...pending, variables, signal: options.signal });
        return pending.promise;
      }
      return {};
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const ids = () => players().map(player => player.props.scene.id);
  const filter = () => h.nodes(node => node.type === "NativeSceneFilter")[0];
  const search = async text => {
    filter().props.onChange({ find: { q: text }, scene: {} });
    await h.flush();
    await h.tick(300);
  };
  const resultButtons = () =>
    h.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result");
  const other = [...h.media.values()].filter(pair => pair.video.isConnected)[1];
  const listener = [...other.player.handlers.get("volumechange")][0];

  // Each screen's buttons form one group at its top left: the scene link, the performers, search, then the O button
  // after a separator.
  const group = index =>
    findAll(
      h.nodes(node => node.props.className?.startsWith("ms-pane-navigation"))[index],
      node => ["NavLink", "IconButton", "Button"].includes(node.type) || node.props?.className === "ms-pane-separator",
    ).map(node => node.props["aria-label"] ?? node.props.ariaLabel ?? node.props.className);
  for (const index of [0, 1]) {
    const labels = group(index);
    assert.match(labels[0], /^Open scene page for /, "the scene link comes first");
    assert.deepEqual(labels.slice(-3), [
      `Search scenes for screen ${index + 1}`,
      "ms-pane-separator",
      `Add an O to the scene on screen ${index + 1}`,
    ]);
    assert.ok(
      labels.slice(1, -3).every(label => /^Next scene featuring /.test(label)),
      "only the performers sit between the link and search",
    );
  }
  assert.equal(h.nodes(node => node.props.className?.startsWith("ms-pane-actions")).length, 0, "nothing at the right");

  h.button("Search scenes for screen 1").props.onClick();
  await h.flush();
  assert.equal(requests.length, 0, "opening search does not fetch the library");
  assert.equal(h.nodes(node => node.type === "Dialog")[0].props.ariaLabel, "Search scenes for screen 1");
  await search("  first  ");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].variables)), {
    filter: { q: "session term", page: 1, per_page: 10, sort: "title", direction: "ASC" },
    scene_filter: {
      title: { value: "(?i)first", modifier: "MATCHES_REGEX" },
      AND: { rating100: { value: 40, modifier: "GREATER_THAN" } },
    },
  });
  assert.deepEqual(ids(), ["a", "a"], "searching leaves playback running");
  await search("second");
  assert(requests[0].signal.aborted, "changing search aborts the previous request");
  requests[1].resolve({
    findScenes: {
      count: 21,
      scenes: [scenes[2], { id: "missing", title: "Unavailable" }, { id: "u", paths: { stream: "/u" } }],
    },
  });
  await h.flush();
  assert.deepEqual(
    resultButtons().map(button =>
      button.children
        .flat(Infinity)
        .filter(Boolean)
        .map(line => require("./ui_harness").text(line)),
    ),
    [["Title c", "Scene c"], ["Scene u"]],
    "unplayable scenes are left out, and an untitled scene is not named twice",
  );
  requests[0].resolve({ findScenes: { count: 1, scenes: [scenes[1]] } });
  await h.flush();
  assert.equal(resultButtons().length, 2, "late responses cannot replace the latest results");
  h.nodes(node => node.type === "Pagination")[0].props.onPageChange(2);
  await h.flush();
  assert.equal(resultButtons().length, 0, "old page cannot be selected while loading");
  await h.tick(300);
  assert.equal(requests[2].variables.filter.page, 2);
  requests[2].reject(Error("offline"));
  await h.flush();
  assert.match(h.text(), /Could not search scenes/);
  h.nodes(node => node.type === "Button" && !node.props.className)[0].props.onClick();
  await h.flush();
  await h.tick(300);
  requests[3].resolve({ findScenes: { count: 21, scenes: [scenes[2]] } });
  await h.flush();
  resultButtons()[0].props.onClick();
  await h.flush();
  assert.equal(h.nodes(node => node.type === "Dialog").length, 0);
  assert.deepEqual(ids(), ["c", "a"], "a later session result replaces only its target screen");
  assert.equal(other.player.disposed, false);
  assert.equal([...other.player.handlers.get("volumechange")][0], listener, "other screen keeps its subscriptions");
  assert.match(
    h.nodes(node => node.type === "IconButton" && node.props.ariaLabel?.startsWith("Increase O"))[0].props.ariaLabel,
    /2 visible scenes/,
  );
  players()[0].props.onNext();
  await h.flush();
  assert.deepEqual(ids(), ["b", "a"], "next continues the screen's own page after a result from another page");
  h.button("Search scenes for screen 2").props.onClick();
  await h.flush();
  await search("nothing");
  requests[4].resolve({ findScenes: { count: 0, scenes: [] } });
  await h.flush();
  assert.match(h.text(), /No scenes match/);
  await search("c");
  requests[5].resolve({ findScenes: { count: 1, scenes: [scenes[2]] } });
  await h.flush();
  resultButtons()[0].props.onClick();
  await h.flush();
  assert.deepEqual(ids(), ["b", "c"], "each screen has its own target");
  players()[1].props.onPrevious();
  await h.flush();
  assert.deepEqual(ids(), ["b", "a"], "previous returns to the scene the screen played before");
  h.button("Search scenes for screen 1").props.onClick();
  await h.flush();
  filter().props.onChange({ find: { q: "cancel debounce" }, scene: {} });
  await h.flush();
  h.nodes(node => node.type === "Dialog")[0].props.onClose();
  await h.flush();
  assert.equal(
    [...h.timers.values()].filter(timer => timer.delay !== 5000 && timer.delay !== 3000).length,
    0,
    "closing cancels the debounce timer",
  );
  h.button("Search scenes for screen 1").props.onClick();
  await h.flush();
  await search("cancel request");
  await h.unmount();
  assert(requests[6].signal.aborted, "leaving playback aborts scene search");
  requests[6].resolve({ findScenes: { count: 1, scenes: [scenes[2]] } });
  await h.flush();
  assert.equal(h.nodes(node => node.type === "Dialog").length, 0);
  assert.equal(h.timers.size, 0);
}

async function fixedSessionSearch() {
  const scenes = Array.from({ length: 46 }, (_, index) => ({
    id: String(index),
    title: index === 0 ? "Outside the session" : `Available ${index}`,
    paths: { stream: `/${index}` },
  }));
  const h = await start({
    scenes,
    launch: { source: "selection", selectedIds: scenes.slice(1).map(scene => scene.id) },
    settings: { rows: 1, columns: 2, splitScenes: true, sceneOrder: "list" },
  });
  const results = () => h.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result");
  const search = async value => {
    h.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q: value }, scene: {} });
    await h.flush();
    await h.tick(300);
  };
  h.button("Search scenes for screen 1").props.onClick();
  await h.flush();
  await search("Outside");
  assert.equal(results().length, 0, "videos outside an explicit session selection are excluded");
  await search("AVAILABLE");
  assert.equal(results().length, 10, "a page of results is short enough to fit the dialog");
  assert.equal(h.nodes(node => node.type === "Pagination")[0].props.totalPages, 5);
  h.nodes(node => node.type === "Pagination")[0].props.onPageChange(5);
  await h.flush();
  await h.tick(300);
  assert.equal(results().length, 5, "search includes selected videos beyond the first playback page");
  results()[4].props.onClick();
  await h.flush();
  assert.deepEqual(
    h.nodes(node => node.type === "native-player").map(node => node.props.scene.id),
    ["45", "2"],
  );
  assert(
    h.calls.every(call => !call.query.includes("MultiscreenSceneSearch")),
    "a fixed selection is matched by ID, never expanded into a library search",
  );
  const players = () => h.nodes(node => node.type === "native-player");
  players()[0].props.onPrevious();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "43", "previous is the scene before it in the screen's own split lane");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "45");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "1", "after the last page the lane wraps to the first");
  players()[1].props.onPrevious();
  await h.flush();
  assert.equal(players()[1].props.scene.id, "44", "the other screen retains its independent position");
  h.button("Search scenes for screen 2").props.onClick();
  await h.flush();
  await search("Available 33");
  results()[0].props.onClick();
  await h.flush();
  assert.equal(players()[1].props.scene.id, "33", "a scene from another split lane plays at once");
  players()[1].props.onPrevious();
  await h.flush();
  assert.equal(players()[1].props.scene.id, "32", "between this lane's neighbors");
  players()[1].props.onNext();
  await h.flush();
  assert.equal(players()[1].props.scene.id, "33");
  players()[1].props.onNext();
  await h.flush();
  assert.equal(players()[1].props.scene.id, "34");
  await h.unmount();

  const library = await start({
    scenes,
    graphql: (query, variables) =>
      /MultiscreenSceneSearch/.test(query)
        ? { findScenes: { count: 1, scenes: scenes.slice(45, 46) } }
        : { findScenes: { count: scenes.length, scenes: scenes.slice(1, 3) } },
  });
  library.button("Search scenes for screen 1").props.onClick();
  await library.flush();
  library
    .nodes(node => node.type === "NativeSceneFilter")[0]
    .props.onChange({ find: { q: "Available 45" }, scene: {} });
  await library.flush();
  await library.tick(300);
  await library.flush();
  assert.doesNotMatch(library.text(), /No scenes match/, "an unscoped launch searches the whole library");
  const libraryQuery = library.calls.at(-1);
  assert.match(libraryQuery.query, /MultiscreenSceneSearch/);
  assert.equal(libraryQuery.variables.filter.q, "Available 45", "Stash's own search term applies");
  assert.equal(libraryQuery.variables.scene_filter, undefined);
  await library.unmount();
}

async function searchRandomActions() {
  const scenes = Array.from({ length: 14 }, (_, index) => ({
    id: String(index + 1),
    title: `Match ${index + 1}`,
    paths: { stream: `/${index + 1}` },
  }));
  const selectedIds = scenes.slice(0, -1).map(scene => scene.id);
  const pending = deferred();
  let holdPage = false;
  let pendingSignal;
  const h = await start({
    scenes,
    launch: { source: "selection", selectedIds },
    settings: { rows: 1, columns: 2, splitScenes: true, sceneOrder: "list" },
    graphql: (query, variables, options) => {
      if (variables.ids) {
        const selected = variables.ids.map(id => scenes.find(scene => scene.id === id));
        return { findScenes: { count: selected.length, scenes: selected } };
      }
      if (query.includes("MultiscreenSceneIds")) return { findScenes: { scenes } };
      const { q, page, sort } = variables.filter;
      const matches = q === "match" ? (sort.startsWith("random_") ? scenes.slice().reverse() : scenes) : [];
      if (holdPage && page === 2) {
        pendingSignal = options.signal;
        return pending.promise;
      }
      return { findScenes: { count: matches.length, scenes: matches.slice((page - 1) * 10, page * 10) } };
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const ids = () => players().map(player => player.props.scene.id);
  const action = label => h.nodes(node => node.type === "Button" && text(node) === label)[0];
  const search = async (q = "match") => {
    h.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q }, scene: {} });
    await h.flush();
    await h.tick(300);
  };
  const open = async () => {
    activate(h, "Search scenes for screen 1");
    await h.flush();
    await search();
  };
  const selectRandom = async () => {
    h.context.Math.random = () => 0.99;
    action("Random scene").props.onClick();
    await h.flush();
  };
  h.context.Math = Object.create(Math);
  await open();
  await selectRandom();
  assert.deepEqual(ids(), ["13", "2"], "a random scene can come from the last page of the current scope");
  players()[0].props.onPrevious();
  await h.flush();
  assert.deepEqual(ids(), ["11", "2"], "a random choice keeps the existing queue in place");

  await open();
  const requestCount = h.calls.length;
  h.context.Math.random = () => 0.32;
  action("Shuffle").props.onClick();
  await h.flush();
  await h.tick(300);
  assert.match(h.text(), /13 results found · Shuffled/);
  assert.deepEqual(ids(), ["11", "2"], "shuffling the results leaves playback running");
  const first = Array.from(h.calls.at(-1).variables.ids);
  assert.notDeepEqual(first, selectedIds.slice(0, 10));
  h.nodes(node => node.type === "Pagination")[0].props.onPageChange(2);
  await h.flush();
  await h.tick(300);
  const second = h.calls.at(-1).variables.ids;
  assert.deepEqual([...first, ...second].sort(), selectedIds.slice().sort(), "one shuffle orders every page");
  assert.equal(h.calls.length, requestCount + 2, "the shuffled selection reuses its matching ID scan");

  h.nodes(node => node.type === "SettingsToggle" && node.props.label === "Start a new queue")[0].props.onChange(true);
  await h.flush();
  await h.tick(300);
  const shuffledQuery = h.calls.at(-1).variables.filter;
  assert.match(shuffledQuery.sort, /^random_\d+$/);
  assert.equal(shuffledQuery.page, 1);

  holdPage = true;
  await selectRandom();
  assert.match(h.text(), /Picking a random scene/);
  await search("none");
  assert.equal(pendingSignal.aborted, true, "changing the filter cancels a pending random choice");
  pending.resolve({ findScenes: { count: scenes.length, scenes: scenes.slice(10) } });
  await h.flush();
  assert.deepEqual(ids(), ["11", "2"], "the cancelled choice leaves playback alone");
  assert.equal(action("Random scene").props.disabled, true);
  holdPage = false;
  await search();
  await selectRandom();
  assert.deepEqual(ids(), ["1", "2"], "the new queue starts at the random result in the shuffled order");
  players()[0].props.onNext();
  await h.flush();
  assert.deepEqual(ids(), ["14", "2"], "the shuffled queue wraps to its first result");
  assert.equal(h.calls.at(-1).variables.filter.sort, shuffledQuery.sort, "playback reuses the search shuffle seed");
  await h.unmount();
}

async function independentCatalogs() {
  const performer = { id: "p1", name: "Alex" };
  const scene = (id, title) => ({ id, title, paths: { stream: `/${id}` }, performers: [performer] });
  const markers = ["a", "b"].map((id, index) => ({
    id,
    title: id,
    seconds: 10 + index,
    end_seconds: 20 + index,
    primary_tag: { name: "Test" },
    scene: scene(id, `Original ${id}`),
  }));
  const scenes = {
    alpha: Array.from({ length: 12 }, (_, index) => scene(`a${index}`, `Alpha ${index}`)),
    beta: [scene("b0", "Beta 0"), scene("b1", "Beta 1")],
  };
  const tags = { value: ["7"], modifier: "INCLUDES" };
  let originalMarkers = markers;
  const options = {
    scenes: [...markers.map(marker => marker.scene), ...scenes.alpha, ...scenes.beta],
    settings: { rows: 1, columns: 2, splitScenes: true, sceneOrder: "list", randomStart: false },
    graphql: (query, variables) => {
      if (query.includes("MultiscreenMarkers") || query.includes("MultiscreenMarkerSearch")) {
        return { findSceneMarkers: { count: originalMarkers.length, scene_markers: originalMarkers } };
      }
      const { q, page, per_page: size } = variables.filter;
      const matches = scenes[q] ?? [];
      return {
        findScenes: {
          count: matches.length,
          scenes: size < 0 ? matches : matches.slice((page - 1) * size, page * size),
        },
      };
    },
  };
  const h = await start({
    ...options,
    launch: { source: "marker-filter", filter: { q: "original" }, markerFilter: { tags } },
  });
  const press = async label => {
    activate(h, label);
    await h.flush();
  };
  const players = h => h.nodes(node => node.type === "native-player");
  const ids = h => players(h).map(node => node.props.scene.id);
  const toggle = () => h.nodes(node => node.type === "SettingsToggle" && node.props.label === "Start a new queue")[0];
  const results = () => h.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result");
  const condition = async (q, criteria = {}, sort = "title") => {
    h.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({
      find: { q, sort, direction: "ASC" },
      scene: criteria,
    });
    await h.flush();
    await h.tick(300);
  };
  const enable = async () => {
    assert.equal(toggle().props.checked, false);
    toggle().props.onChange(true);
    await h.flush();
    await h.tick(300);
  };
  assert.deepEqual(ids(h), ["a", "b"]);
  await press("Search scenes for screen 1");
  await condition("alpha", { tags }, "random");
  assert.match(h.calls.at(-1).query, /MultiscreenMarkerSearch/);
  await enable();
  const catalogQuery = h.calls.at(-1);
  assert.match(catalogQuery.query, /MultiscreenSceneSearch/);
  assert.equal(catalogQuery.variables.filter.q, "alpha");
  assert.match(catalogQuery.variables.filter.sort, /^random_\d+$/);
  assert.deepEqual(JSON.parse(JSON.stringify(catalogQuery.variables.scene_filter)), { tags });
  assert.deepEqual(ids(h), ["a", "b"], "toggling changes search scope without interrupting playback");
  results()[9].props.onClick();
  await h.flush();
  assert.deepEqual(ids(h), ["a9", "b"]);
  players(h)[0].props.onNext();
  await h.flush();
  assert.deepEqual(ids(h), ["a10", "b"], "Next continues into the new queue's second page");
  assert.equal(h.calls.at(-1).variables.filter.sort, catalogQuery.variables.filter.sort);
  players(h)[0].props.onPrevious();
  await h.flush();
  assert.deepEqual(ids(h), ["a9", "b"], "Previous crosses back into the first page");

  await press("Search scenes for screen 1");
  assert.equal(toggle().props.checked, false, "the next search defaults to the screen's current queue");
  await condition("Beta", { AND: { organized: true } });
  const scoped = h.calls.at(-1).variables;
  assert.equal(scoped.filter.q, "alpha");
  assert.equal(scoped.scene_filter.title.value, "(?i)Beta");
  assert.deepEqual(JSON.parse(JSON.stringify(scoped.scene_filter.AND)), { organized: true, AND: { tags } });
  await press("Close scene search");

  await press("Search scenes for screen 2");
  await enable();
  await condition("beta");
  results()[0].props.onClick();
  await h.flush();
  assert.deepEqual(ids(h), ["a9", "b0"], "each screen can have its own search scope");
  h.nodes(
    node => node.type === "Button" && node.props.ariaLabel === "Next scene featuring Alex for screen 1",
  )[0].props.onClick();
  await h.flush();
  assert.deepEqual(ids(h), ["a10", "b0"]);
  const portrait = h.calls.at(-3);
  assert.match(portrait.query, /MultiscreenSceneIds/);
  assert.equal(portrait.variables.filter.q, "alpha");
  assert.deepEqual(JSON.parse(JSON.stringify(portrait.variables.scene_filter.AND)), { tags });
  await h.unmount();

  originalMarkers = [];
  const reopened = await start({ ...options, localStorage: h.localStorage });
  assert.deepEqual(ids(reopened), ["a10", "b0"], "both queues resume even when the grid's original scope is empty");
  players(reopened)[1].props.onNext();
  await reopened.flush();
  assert.deepEqual(ids(reopened), ["a10", "b1"]);
  await reopened.unmount();
}

async function searchDuringMarkersAndPaging() {
  const scenes = ["a", "b"].map(id => ({ id, title: id, paths: { stream: "/" + id } }));
  const marker = {
    id: "m",
    title: "Range",
    seconds: 2,
    end_seconds: 4,
    primary_tag: { name: "Test" },
    scene: scenes[0],
  };
  const h = await start({
    scenes,
    markers: [marker, { ...marker, id: "n", title: "Second range", seconds: 5, end_seconds: 7 }],
    launch: { source: "marker-selection", selectedIds: ["m", "n"] },
    settings: { rows: 1, columns: 3, splitScenes: true, sceneOrder: "list", randomStart: false },
  });
  const choose = async (label, index) => {
    activate(h, label);
    await h.flush();
    h.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q: "a" }, scene: {} });
    await h.flush();
    await h.tick(300);
    const results = h.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result");
    assert.equal(results.length, 2, "only markers from the session are available");
    results[index].props.onClick();
    await h.flush();
  };
  assert.equal(h.nodes(node => node.type === "native-player").length, 2);
  await choose("Search scenes for screen 3", 0);
  assert.equal(
    h.nodes(node => node.type === "native-player").length,
    3,
    "an empty split pane can choose a session marker",
  );
  await choose("Search scenes for screen 1", 1);
  let player = h.nodes(node => node.type === "native-player")[0];
  assert.equal(player.props.scene.id, "a");
  assert.equal(
    [...h.media.values()].find(value => value.video.isConnected).video.currentTime,
    5,
    "choosing a session marker preserves its own range",
  );
  player.props.onPrevious();
  await h.flush();
  player = h.nodes(node => node.type === "native-player")[0];
  assert.equal(player.props.scene.id, "a");
  assert.equal(h.playersOf(0)[0].video.currentTime, 2, "returning to the marker restores its range");
  await h.unmount();

  const pending = deferred();
  const paged = await start({
    scenes,
    launch: { source: "filter", filter: {}, sceneFilter: {} },
    graphql: (query, variables) => {
      if (query.includes("MultiscreenSceneSearch")) return { findScenes: { count: 1, scenes: [scenes[1]] } };
      if (variables.filter.page > 1) return pending.promise;
      return { findScenes: { count: 25, scenes: [scenes[0]] } };
    },
  });
  paged.nodes(node => node.type === "native-player")[0].props.onNext();
  await paged.flush();
  assert.match(paged.text(), /Loading next page/);
  paged.button("Search scenes for screen 1").props.onClick();
  await paged.flush();
  paged.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q: "b" }, scene: {} });
  await paged.flush();
  await paged.tick(300);
  paged.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result")[0].props.onClick();
  await paged.flush();
  assert.equal(
    paged.nodes(node => node.type === "native-player")[0].props.scene.id,
    "b",
    "a chosen scene plays at once while a queue page is still loading",
  );
  assert.doesNotMatch(paged.text(), /Loading next page/);
  pending.resolve({ findScenes: { count: 25, scenes: [scenes[1]] } });
  await paged.flush();
  assert.equal(
    paged.nodes(node => node.type === "native-player")[0].props.scene.id,
    "b",
    "a pending queue page cannot overwrite a chosen scene",
  );
  assert.doesNotMatch(paged.text(), /Loading next page/);
  await paged.unmount();
}

async function searchedQueueNavigation() {
  const scenes = Array.from({ length: 40 }, (_, index) => ({
    id: String(index),
    title: `Video (${index})`,
    paths: { stream: `/${index}` },
  }));
  let hold, fail;
  const options = {
    scenes,
    graphql: async (query, variables) => {
      if (query.includes("MultiscreenSceneSearch")) {
        const term = variables.filter.q;
        const matches = scenes.filter(scene => scene.title.includes(term));
        return { findScenes: { count: matches.length, scenes: matches } };
      }
      const { page, per_page: size } = variables.filter;
      if (size < 0) {
        if (hold) await hold.promise;
        if (fail) throw Error("Queue unavailable");
      }
      const rows = size < 0 ? scenes : scenes.slice((page - 1) * size, page * size);
      return { findScenes: { count: scenes.length, scenes: rows } };
    },
  };
  const h = await start({ ...options, launch: { source: "filter", filter: { sort: "title" }, sceneFilter: {} } });
  const players = () => h.nodes(node => node.type === "native-player");
  const choose = async id => {
    h.button("Search scenes for screen 1").props.onClick();
    await h.flush();
    h.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q: `Video (${id})` }, scene: {} });
    await h.flush();
    await h.tick(300);
    h.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result")[0].props.onClick();
    await h.flush();
  };
  const step = async direction => {
    players()[0].props[direction === 1 ? "onNext" : "onPrevious"]();
    await h.flush();
    return players()[0].props.scene.id;
  };
  const other = players()[1].props.scene.id;
  // Two screens load 24 scenes a page, so Video (24) is on the second page.
  hold = deferred();
  await choose(24);
  assert.equal(players()[0].props.scene.id, "24", "a result beyond the loaded page plays at once");
  assert.doesNotMatch(h.text(), /Loading next page|Finding/, "while its place in the queue is still looked up");
  hold.resolve();
  hold = null;
  await h.flush();
  assert.equal(players()[0].props.scene.id, "24", "and goes on playing once the place is known");
  assert.equal(await step(-1), "23", "previous is the scene before it in the queue");
  assert.equal(await step(1), "24");
  assert.equal(await step(1), "25", "next is the scene after it");
  await choose(4);
  assert.equal(players()[0].props.scene.id, "4", "an earlier page's result plays at its place too");
  assert.equal(await step(-1), "3");
  await choose(9);
  assert.equal(await step(-1), "8", "a result in the loaded page plays where it stands");
  hold = deferred();
  await choose(31);
  await choose(7);
  hold.resolve();
  hold = null;
  await h.flush();
  assert.equal(players()[0].props.scene.id, "7", "the newest choice plays");
  assert.equal(await step(-1), "6", "and a late lookup cannot move the screen away from it");
  fail = true;
  await choose(35);
  assert.equal(players()[0].props.scene.id, "35", "a result whose place cannot be found still plays");
  assert.equal(await step(-1), "6", "beside the scene the screen was playing");
  fail = false;
  assert.equal(players()[1].props.scene.id, other, "choosing and navigation leave other panes alone");
  await choose(30);
  await h.unmount();
  const reopened = await start({ ...options, localStorage: new Map(h.localStorage) });
  assert.equal(
    reopened.nodes(node => node.type === "native-player")[0].props.scene.id,
    "30",
    "reopening returns to a searched scene from beyond the saved page",
  );
  await reopened.unmount();

  const random = await start({
    scenes: scenes.slice(0, 20),
    launch: { source: "selection", selectedIds: scenes.slice(0, 20).map(scene => scene.id) },
    // Otherwise the next scene is skipped whenever the shuffle already put it on another screen.
    settings: { sceneOrder: "random", splitScenes: false, avoidDuplicates: false, skipSeen: false },
  });
  const queues = [...random.owners.values()]
    .flatMap(owner => owner.slots)
    .map(slot => slot?.state)
    .filter(state => state?.items);
  const order = queues[0].items.map(item => item.scene.id);
  random.button("Search scenes for screen 1").props.onClick();
  await random.flush();
  random
    .nodes(node => node.type === "NativeSceneFilter")[0]
    .props.onChange({ find: { q: `Video (${order[5]})` }, scene: {} });
  await random.flush();
  await random.tick(300);
  random.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result")[0].props.onClick();
  await random.flush();
  const first = () => random.nodes(node => node.type === "native-player")[0];
  assert.equal(first().props.scene.id, order[5]);
  first().props.onNext();
  await random.flush();
  assert.equal(first().props.scene.id, order[6], "next preserves the session's original random order");
  first().props.onPrevious();
  await random.flush();
  first().props.onPrevious();
  await random.flush();
  assert.equal(first().props.scene.id, order[4], "previous starts from the searched random position");
  await random.unmount();
}

/** Finding a choice's place in the queue never interrupts it, and a screen's own search queue has places as well. */
async function searchedPlaces() {
  const scenes = Array.from({ length: 30 }, (_, index) => ({
    id: String(index),
    title: `Video (${index})`,
    paths: { stream: `/${index}` },
  }));
  const markers = scenes.map((scene, index) => ({
    id: String(index),
    title: `Range ${index}`,
    seconds: 5,
    end_seconds: 50,
    primary_tag: { name: "Test" },
    scene,
  }));
  let hold;
  const answer = async (rows, { page, per_page: size, q }, criteria) => {
    if (size < 0 && hold) await hold.promise;
    // A search inside a searched queue matches titles by pattern.
    const pattern = new RegExp(criteria?.title?.value.replace("(?i)", "") ?? "");
    const matches = rows.filter(row => {
      const { title } = row.scene ?? row;
      return (!q || title.includes(q)) && pattern.test(title);
    });
    return { count: matches.length, rows: size < 0 ? matches : matches.slice((page - 1) * size, page * size) };
  };
  const open = async launch => {
    const h = await start({
      scenes,
      launch,
      settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: false },
      graphql: async (query, variables) => {
        const marker = query.includes("Marker");
        const { count, rows } = await answer(marker ? markers : scenes, variables.filter, variables.scene_filter);
        return marker ? { findSceneMarkers: { count, scene_markers: rows } } : { findScenes: { count, scenes: rows } };
      },
    });
    const player = () => h.nodes(node => node.type === "native-player")[0].props;
    const choose = async (q, ownQueue) => {
      h.button("Search scenes for screen 1").props.onClick();
      await h.flush();
      if (ownQueue)
        h.nodes(node => node.type === "SettingsToggle" && node.props.label === "Start a new queue")[0].props.onChange(
          true,
        );
      h.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q, sort: "title" }, scene: {} });
      await h.flush();
      await h.tick(300);
      h.nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result")[0].props.onClick();
      await h.flush();
      return player().scene.id;
    };
    const step = async direction => {
      player()[direction]();
      await h.flush();
      return player().scene.id;
    };
    return { h, choose, step };
  };

  const ranges = await open({ source: "marker-filter", filter: { sort: "title" }, markerFilter: {} });
  hold = deferred();
  assert.equal(await ranges.choose("Video (20)"), "20");
  const video = () => [...ranges.h.media.values()].find(pair => pair.video.isConnected).video;
  const playing = video();
  assert.equal(playing.currentTime, 5);
  playing.currentTime = 31;
  hold.resolve();
  hold = null;
  await ranges.h.flush();
  assert.equal(video(), playing);
  assert.equal(playing.currentTime, 31, "a marker keeps playing where it is when its place is found");
  assert.equal(await ranges.step("onPrevious"), "19");
  await ranges.h.unmount();

  const own = await open({ source: "filter", filter: { sort: "title" }, sceneFilter: {} });
  assert.equal(await own.choose("Video", true), "0");
  assert.equal(await own.choose("Video (25)"), "25");
  assert.equal(await own.step("onPrevious"), "24", "a screen's own queue keeps its order as well");
  assert.equal(await own.step("onNext"), "25");
  assert.equal(await own.step("onNext"), "26");
  await own.h.unmount();
}

async function performerNavigation() {
  const names = { p1: "Alex", p2: "Blair", p3: "Casey" };
  const scenes = [
    ["a", ["p1", "p2"]],
    ["b", ["p2", "p1"]],
    ["none", []],
    ["c", ["p1"]],
    ["d", ["p3"]],
    ["e", ["p1"]],
    ["outside", ["p1"]],
  ].map(([id, performers]) => ({
    id,
    title: id,
    performers: performers.map(id => ({
      id,
      name: names[id],
      image_path: id === "p3" ? null : `/performer/${id}/image`,
    })),
    paths: { stream: "/" + id },
  }));
  const h = await start({
    scenes,
    launch: { source: "selection", selectedIds: scenes.slice(0, -1).map(scene => scene.id) },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const button = name =>
    h.nodes(node => node.type === "Button" && node.props.ariaLabel === `Next scene featuring ${name} for screen 1`)[0];
  const step = async name => {
    button(name).props.onClick();
    await h.flush();
    return players()[0].props.scene.id;
  };
  const images = () => h.nodes(node => node.type === "img" && node.props.className === "ms-performer-image");
  assert.equal(images().length, 4, "both performers have portraits in each screen");
  assert.equal(images()[0].props.src, "/performer/p1/image");
  assert.equal(images()[1].props.src, "/performer/p2/image");
  assert.match(button("Blair").props.title, /Blair.*Wraps at the end.*other screens playing/);
  assert.equal(h.nodes(node => /Previous scene with|same first performer/.test(node.props?.ariaLabel || "")).length, 0);
  images()[0].props.onError();
  await h.flush();
  assert.equal(images().length, 3, "a failed portrait falls back without breaking navigation");
  assert(h.nodes(node => node.props?.className === "ms-performer-placeholder").length);
  assert.equal(await step("Alex"), "b", "the chosen performer can appear anywhere in the next scene's cast");
  assert.equal(await step("Alex"), "c");
  assert.equal(players()[1].props.scene.id, "a", "performer navigation leaves other screens alone");
  assert.equal(await step("Alex"), "e");
  assert.equal(await step("Alex"), "a", "next wraps without including scenes outside the session");
  assert.equal(await step("Blair"), "b", "a secondary performer has its own navigation button");
  assert.equal(await step("Blair"), "a", "navigation keeps the chosen performer when cast order changes");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "b", "native Next still follows the ordinary queue");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "none");
  assert.equal(button("Alex"), undefined, "a scene without performers has no performer navigation buttons");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(button("Blair"), undefined, "the cast buttons update when the scene changes");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "d");
  assert.equal(await step("Casey"), "d");
  assert.match(h.text(), /No other matching scenes featuring Casey/);
  await h.tick(1000);
  assert.doesNotMatch(h.text(), /No other matching scenes featuring/, "the message clears itself after a second");
  assert.equal(await step("Casey"), "d");
  assert.match(h.text(), /No other matching scenes featuring Casey/, "another click shows it again");
  players()[0].props.onNext();
  await h.flush();
  assert.doesNotMatch(h.text(), /No other matching scenes featuring/);
  assert.equal(h.calls.length, 1, "fixed session navigation never queries or expands the library");
  await h.unmount();

  const capture = await start({ scenes, capture: true });
  assert.equal(
    capture.nodes(node => node.type === "img" && node.props.className === "ms-performer-image").length,
    0,
    "documentation capture never loads performer photos",
  );
  assert(capture.nodes(node => node.props?.className === "ms-performer-placeholder").length);
  await capture.unmount();

  const duplicate = await start({
    scenes: [scenes[0], scenes[3]],
    settings: { rows: 1, columns: 2, sceneOrder: "list", avoidDuplicates: true },
  });
  duplicate
    .nodes(node => node.type === "Button" && node.props.ariaLabel === "Next scene featuring Alex for screen 1")[0]
    .props.onClick();
  await duplicate.flush();
  assert.deepEqual(
    duplicate.nodes(node => node.type === "native-player").map(node => node.props.scene.id),
    ["c", "c"],
    "explicit performer choices can play a matching scene that is already on another screen",
  );
  await duplicate.unmount();

  const markers = [
    ["m1", scenes[0], 2],
    ["m2", scenes[0], 5],
    ["m3", scenes[3], 8],
  ].map(([id, scene, seconds]) => ({
    id,
    scene,
    title: id,
    seconds,
    end_seconds: seconds + 1,
    primary_tag: { name: "Test" },
  }));
  const marker = await start({
    scenes,
    markers,
    launch: { source: "marker-selection", selectedIds: markers.map(marker => marker.id) },
    settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: false },
  });
  const clock = () => [...marker.media.values()].find(pair => pair.video.isConnected).video.currentTime;
  const nextMarker = () =>
    marker
      .nodes(node => node.type === "Button" && node.props.ariaLabel === "Next scene featuring Alex for screen 1")[0]
      .props.onClick();
  nextMarker();
  await marker.flush();
  assert.equal(marker.nodes(node => node.type === "native-player")[0].props.scene.id, "c");
  assert.equal(clock(), 8, "skipping other markers from the same scene preserves the destination range");
  nextMarker();
  await marker.flush();
  assert.equal(clock(), 2, "wrapping retains the matching scene's marker range");
  await marker.unmount();
}

async function performerNavigationFromPerformer() {
  const alex = { id: "p1", name: "Alex" },
    blair = { id: "p2", name: "Blair" };
  const scenes = [
    { id: "a", performers: [alex, blair], paths: { stream: "/a" } },
    { id: "b", performers: [alex], paths: { stream: "/b" } },
    { id: "c", performers: [blair], paths: { stream: "/c" } },
    { id: "d", performers: [alex, blair], paths: { stream: "/d" } },
  ];
  const h = await start({
    scenes,
    launch: { source: "performer-detail", performerId: alex.id },
    settings: { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, splitScenes: true },
    graphql: (_query, variables) => {
      const matches = (scene, filter) =>
        (!filter.performers || scene.performers.some(performer => filter.performers.value.includes(performer.id))) &&
        (!filter.AND || matches(scene, filter.AND));
      const selected = scenes.filter(scene => matches(scene, variables.scene_filter));
      return { findScenes: { count: selected.length, scenes: selected } };
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const playing = () => players().map(node => node.props.scene.id);
  const follow = async name => {
    h.nodes(
      node => node.type === "Button" && node.props.ariaLabel === `Next scene featuring ${name} for screen 1`,
    )[0].props.onClick();
    await h.flush();
  };
  assert.deepEqual(playing(), ["a", "b"], "the grid starts with the launch performer's scenes");
  await follow("Alex");
  assert.deepEqual(playing(), ["b", "b"]);
  players()[0].props.onPrevious();
  await h.flush();
  await follow("Blair");
  assert.deepEqual(playing(), ["d", "b"], "following a co-performer first finds the scenes in the queue");
  await follow("Blair");
  assert.deepEqual(playing(), ["c", "b"], "and then plays the scenes without the launch performer");
  await follow("Blair");
  assert.deepEqual(playing(), ["a", "b"], "the co-performer button still wraps through their scenes");
  await h.unmount();
}

/** A performer button goes to the scene's place in the queue, which stays as it is: Previous is the scene before it. */
async function performerNavigationKeepsTheQueue() {
  const alex = { id: "p1", name: "Alex" };
  const run = async (count, featured, options = {}) => {
    const scenes = Array.from({ length: count }, (_, index) => ({
      id: String(index),
      title: String(index),
      performers: featured.includes(index) ? [alex] : [],
      paths: { stream: "/" + index },
    }));
    const h = await start({
      scenes,
      launch: { source: "filter", filter: { sort: "title" }, sceneFilter: {} },
      graphql: async (_query, variables) => {
        const { page, per_page: size } = variables.filter;
        const matches = variables.scene_filter?.performers ? scenes.filter(scene => scene.performers.length) : scenes;
        return {
          findScenes: {
            count: matches.length,
            scenes: size < 0 ? matches : matches.slice((page - 1) * size, page * size),
          },
        };
      },
      ...options,
      settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: false, ...options.settings },
    });
    const player = () => h.nodes(node => node.type === "native-player")[0].props;
    const played = async (...steps) => {
      const ids = [];
      for (const step of steps) {
        if (step === "Alex")
          h.nodes(
            node => node.type === "Button" && node.props.ariaLabel === "Next scene featuring Alex for screen 1",
          )[0].props.onClick();
        else player()[step]();
        await h.flush();
        ids.push(player().scene.id);
      }
      return ids.join(" ");
    };
    return { h, played };
  };
  // One screen loads 12 scenes a page, so the queue's pages start at 0, 12, 24 and 36.
  const { h, played } = await run(40, [0, 5, 30]);
  const calls = h.calls.length;
  assert.equal(await played("Alex"), "5");
  assert.equal(h.calls.length, calls, "a scene ahead in the loaded page needs no request");
  assert.equal(await played("onPrevious", "onNext", "onNext"), "4 5 6", "Previous is the scene before it in the queue");
  assert.equal(await played("onPrevious", "Alex"), "5 30", "a scene beyond the loaded page plays at its own place too");
  assert.equal(await played("onPrevious", "onNext", "onNext"), "29 30 31", "between its neighbors there");
  assert.equal(await played("onPrevious", "Alex"), "30 0", "after the last one it wraps to the first");
  assert.equal(await played("onPrevious", "onNext", "onNext"), "39 0 1", "and the queue is still whole");
  await h.unmount();

  // In a shuffled queue the next scene is the next one in the order this screen plays.
  const shuffled = await run(12, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], { settings: { sceneOrder: "random" } });
  const order = (await shuffled.played(...Array(12).fill("onNext"))).split(" ");
  assert.equal(new Set(order).size, 12);
  assert.equal(await shuffled.played(...Array(12).fill("Alex")), order.join(" "));
  await shuffled.h.unmount();
}

async function studioNavigation() {
  const scenes = Array.from({ length: 40 }, (_, index) => ({
    id: String(index),
    title: `Scene ${index}`,
    paths: { stream: "/" + index },
    studio:
      index === 1
        ? null
        : [0, 5, 30].includes(index)
          ? { id: "s1", name: "North", image_path: "/studio/s1/image" }
          : { id: "s2", name: "South", image_path: "/studio/s2/image?default=true" },
  }));
  const h = await start({
    scenes,
    settings: { rows: 1, columns: 1, sceneOrder: "list", showStudioNavigation: true },
    launch: { source: "filter", filter: { sort: "title" }, sceneFilter: {} },
    graphql: async (_query, variables) => {
      const [studio] = variables.scene_filter?.studios?.value ?? [];
      const rows = studio ? scenes.filter(scene => scene.studio?.id === studio) : scenes;
      const { page, per_page: size } = variables.filter;
      return {
        findScenes: { count: rows.length, scenes: size < 0 ? rows : rows.slice((page - 1) * size, page * size) },
      };
    },
  });
  const player = () => h.nodes(node => node.type === "native-player")[0].props;
  const button = () =>
    h.nodes(node => node.type === "Button" && /^Next scene from/.test(node.props.ariaLabel ?? ""))[0];
  const step = async action => {
    action();
    await h.flush();
    return player().scene.id;
  };
  const next = () => step(() => button().props.onClick());
  assert.equal(button().props.ariaLabel, "Next scene from North for screen 1");
  assert.equal(await next(), "5");
  assert.equal(await next(), "30", "a scene beyond the loaded page plays at its own place");
  assert.equal(await step(player().onPrevious), "29", "Previous is the scene before it in the queue");
  assert.equal(await step(player().onNext), "30");
  assert.equal(await next(), "0", "after the last one it wraps to the first");
  const logos = () => h.nodes(node => node.props?.className === "ms-performer-image ms-studio-logo");
  assert.deepEqual(
    logos().map(node => node.props.src),
    ["/studio/s1/image"],
    "the button shows the studio's logo",
  );
  logos()[0].props.onError();
  await h.flush();
  assert.equal(logos().length, 0, "a logo that fails to load leaves the icon");
  assert.equal(await step(player().onNext), "1");
  assert.equal(button(), undefined, "a scene without a studio has no studio button");
  assert.equal(await step(player().onNext), "2");
  assert.equal(button().props.ariaLabel, "Next scene from South for screen 1");
  assert.equal(logos().length, 0, "Stash's placeholder picture is no logo");
  await h.unmount();
}

async function performerNavigationSetting() {
  const scenes = [
    {
      id: "a",
      title: "A",
      paths: { stream: "/a" },
      performers: [{ id: "p1", name: "Alex" }],
      studio: { id: "s1", name: "North" },
    },
  ];
  const portraits = h =>
    h.nodes(node => node.type === "Button" && /^Next scene featuring/.test(node.props.ariaLabel ?? "")).length;
  const header = h => ({
    link: h.nodes(node => /^Open scene page for/.test(node.props?.["aria-label"] ?? "")).length,
    portraits: portraits(h),
    studio: h.nodes(node => node.type === "Button" && node.props.ariaLabel === "Next scene from North for screen 1")
      .length,
    search: h.nodes(node => node.props?.ariaLabel === "Search scenes for screen 1").length,
    o: h.nodes(node => /^Add an O to the scene on screen 1/.test(node.props?.ariaLabel ?? "")).length,
    separator: h.nodes(node => node.props?.className === "ms-pane-separator").length,
  });
  const settings = { rows: 1, columns: 1 };
  const shown = await start({ scenes, settings });
  assert.deepEqual(
    header(shown),
    { link: 1, portraits: 1, studio: 0, search: 1, o: 1, separator: 1 },
    "every button but the studio's by default",
  );
  await shown.unmount();
  const hidden = await start({
    scenes,
    settings: { ...settings, showPerformerNavigation: false, showStudioNavigation: true },
  });
  assert.deepEqual(
    header(hidden),
    { link: 1, portraits: 0, studio: 1, search: 1, o: 1, separator: 1 },
    "the studio button without the portraits",
  );
  await hidden.unmount();
  const each = await start({
    scenes,
    settings: { ...settings, showSceneLink: false, showSceneSearch: false },
  });
  assert.deepEqual(
    header(each),
    { link: 0, portraits: 1, studio: 0, search: 0, o: 1, separator: 1 },
    "each button has its own",
  );
  await each.unmount();
  const onlyO = await start({
    scenes,
    settings: {
      ...settings,
      showSceneLink: false,
      showPerformerNavigation: false,
      showSceneSearch: false,
    },
  });
  assert.deepEqual(
    header(onlyO),
    { link: 0, portraits: 0, studio: 0, search: 0, o: 1, separator: 0 },
    "no separator before O alone",
  );
  await onlyO.unmount();
  const noO = await start({ scenes, settings: { ...settings, showOCounter: false } });
  assert.deepEqual(
    header(noO),
    { link: 1, portraits: 1, studio: 0, search: 1, o: 0, separator: 0 },
    "nor after the last button",
  );
  await noO.unmount();
}

async function screenButtonsControl() {
  // Five buttons side by side, 80 pixels each, in the order the page has them.
  const places = [];
  const buttonRow = {
    querySelector: selector => ({ focus: () => focused.push(selector) }),
    querySelectorAll: () =>
      places.map((msButton, index) => ({
        dataset: { msButton },
        getBoundingClientRect: () => ({ left: index * 80, top: 0, width: 80, height: 60 }),
      })),
  };
  const focused = [];
  const h = await start({ buttonRow });
  assert.deepEqual(
    h.settingControls.map(({ id, settings }) => [id, Array.from(settings)]),
    [
      [
        "multiscreen",
        [
          "showSceneLink",
          "showPerformerNavigation",
          "showStudioNavigation",
          "showSceneSearch",
          "showOCounter",
          "screenButtonOrder",
        ],
      ],
      ["multiscreen", ["showVisibleOCounter", "showMainMenu", "showPauseAll", "showClose", "cornerButtonOrder"]],
    ],
    "the settings tab draws each row of buttons as one control",
  );
  const changes = [];
  let values, view;
  const render = (control, initial, shown = control.settings) => {
    values = initial;
    changes.length = 0;
    view = () =>
      h.React.createElement(control.component, {
        plugin: { id: "multiscreen" },
        settings: shown.map(name => ({ name, type: "BOOLEAN", description: name + " help" })),
        values,
        onChange: (name, value) => {
          changes.push([name, value]);
          if (keep) values = { ...values, [name]: value };
        },
      });
    return h.show(view);
  };
  let keep = false;
  const buttons = () => h.nodes(node => node.type === "button");
  const choices = () => buttons().map(node => [text(node), node.props["aria-pressed"]]);
  /** The buttons as people see them, with a | for each line. */
  const seen = () =>
    h
      .nodes(node => node.props.style?.order !== undefined)
      .sort((one, other) => one.props.style.order - other.props.style.order)
      .map(node => (node.type === "button" ? node.props["data-ms-button"] : "|"))
      .join(" ");
  const [screen, corner] = h.settingControls;
  await render(screen, { showSceneLink: true, showPerformerNavigation: false, showOCounter: "false" });
  assert.deepEqual(
    choices(),
    [
      ["Scene page", true],
      ["Performers", false],
      ["Studio", false],
      ["Search", true],
      ["O counter", false],
    ],
    "each button shows whether screens show it, unsaved values and defaults included",
  );
  for (const button of buttons()) button.props.onClick();
  assert.deepEqual(changes, [
    ["showSceneLink", false],
    ["showPerformerNavigation", true],
    ["showStudioNavigation", true],
    ["showSceneSearch", false],
    ["showOCounter", true],
  ]);
  await render(screen, {}, ["showSceneSearch"]);
  assert.deepEqual(choices(), [["Search", true]], "only the settings the tab shows");

  // Dragging a button moves it between the others at once, and the drop saves the order.
  keep = true;
  await render(screen, {});
  const button = key => buttons().find(node => node.props["data-ms-button"] === key).props;
  let captured = 0;
  const pointer = (clientX, more) => ({
    button: 0,
    pointerId: 1,
    clientX,
    clientY: 30,
    currentTarget: { setPointerCapture: () => captured++ },
    ...more,
  });
  const drag = async (key, ...stops) => {
    // The page keeps its order until the drop, but people see the new one.
    const lay = () =>
      places.splice(
        0,
        5,
        ...seen()
          .split(" ")
          .filter(name => name !== "|"),
      );
    lay();
    button(key).onPointerDown(pointer(places.indexOf(key) * 80 + 40));
    for (const stop of stops) {
      button(key).onPointerMove(pointer(stop));
      await h.flush();
      lay();
    }
  };
  assert.equal(seen(), "sceneLink performers studio search | oCounter");
  await drag("oCounter", 357);
  button("oCounter").onPointerUp(pointer(357));
  button("oCounter").onClick();
  await h.flush();
  assert.deepEqual(changes.splice(0), [["showOCounter", false]], "a press that hardly moves is a click");
  await drag("oCounter", 240, 120);
  assert.equal(seen(), "sceneLink | oCounter | performers studio search", "the others make room during the drag");
  assert.deepEqual(changes, [], "nothing is saved before the drop");
  button("oCounter").onPointerUp(pointer(120));
  button("oCounter").onLostPointerCapture(pointer(120));
  button("oCounter").onClick();
  await h.flush();
  assert.deepEqual(changes.splice(0), [["screenButtonOrder", "sceneLink,oCounter,performers,studio,search"]]);
  assert.equal(seen(), "sceneLink | oCounter | performers studio search");
  assert.deepEqual(
    buttons().map(node => node.props["data-ms-button"]),
    ["sceneLink", "oCounter", "performers", "studio", "search"],
    "the page takes the new order, so the keyboard follows it",
  );
  await h.tick(0);
  button("oCounter").onClick();
  assert.deepEqual(changes.splice(0), [["showOCounter", true]], "a later click counts again");
  await h.flush();
  await drag("search", 40);
  assert.equal(seen(), "search sceneLink | oCounter | performers studio");
  button("search").onPointerUp(pointer(40, { pointerId: 2 }));
  await h.flush();
  assert.equal(seen(), "search sceneLink | oCounter | performers studio", "another finger does not end the drag");
  button("search").onPointerCancel(pointer(40));
  await h.flush();
  assert.equal(seen(), "sceneLink | oCounter | performers studio search", "a drag taken away changes nothing");
  assert.deepEqual(changes, []);
  await h.tick(0);
  const arrow = async (key, name) => {
    button(key).onKeyDown({ key: name, preventDefault() {} });
    await h.show(view);
  };
  await drag("search");
  button("search").onPointerMove(pointer(290));
  button("search").onPointerMove(pointer(288));
  await h.flush();
  assert.equal(seen(), "sceneLink | oCounter | performers search studio", "two moves before a redraw count once");
  button("search").onPointerCancel(pointer(288));
  await h.flush();
  await h.tick(0);
  await arrow("sceneLink", "ArrowLeft");
  assert.deepEqual(changes, [], "the first button has no place before it");
  await arrow("sceneLink", "ArrowRight");
  assert.deepEqual(changes.splice(0), [["screenButtonOrder", "oCounter,sceneLink,performers,studio,search"]]);
  assert.equal(focused.pop(), '[data-ms-button="sceneLink"]', "the moved button keeps the keyboard");

  await render(corner, { showVisibleOCounter: false, cornerButtonOrder: "close,menu" });
  assert.deepEqual(choices(), [
    ["Close", true],
    ["Menu", true],
    ["O for all", false],
    ["Pause all", true],
  ]);
  assert.equal(seen(), "close menu oCounter pause");
  assert.deepEqual(h.errors, []);
  await h.show(null);
  h.load();
  assert.equal(h.settingControls.length, 2, "a reloaded bundle registers them once");
  await h.unmount();
}

/** The player shows both rows in the order the settings give. */
async function buttonOrders() {
  const scenes = [{ id: "a", title: "A", paths: { stream: "/a" }, files: [{ duration: 100 }] }];
  const settings = { rows: 1, columns: 1 };
  const h = await start({
    scenes,
    settings: {
      ...settings,
      screenButtonOrder: "search,oCounter,sceneLink",
      cornerButtonOrder: "close,pause,menu,oCounter",
      showMainMenu: false,
    },
  });
  const row = name =>
    findAll(
      h.nodes(node => node.props.className?.startsWith(name))[0],
      node => /^(IconButton|NavLink)$/.test(node.type) || node.props?.className === "ms-pane-separator",
    ).map(node => node.props.ariaLabel ?? node.props["aria-label"] ?? "|");
  assert.deepEqual(row("ms-pane-navigation"), [
    "Search scenes for screen 1",
    "|",
    "Add an O to the scene on screen 1",
    "|",
    "Open scene page for A",
  ]);
  assert.deepEqual(row("ms-floating"), [
    "Close DirtyMultiscreen",
    "Pause all screens",
    "Increase O counter for 1 visible scene",
  ]);
  assert.equal(h.nodes(node => node.type === "ActionMenu").length, 0, "a hidden menu is not there");
  await h.unmount();
}

async function pagedPerformerNavigation() {
  const scenes = Array.from({ length: 75 }, (_, index) => ({
    id: String(index),
    title: `Scene ${index}`,
    paths: { stream: "/" + index },
    performers: [{ id: [0, 3, 50, 74].includes(index) ? "p1" : index === 2 ? "unique" : "p2" }],
  }));
  let fail = false,
    hold;
  const signals = [];
  const h = await start({
    scenes,
    launch: { source: "filter", filter: { sort: "title", q: "session" }, sceneFilter: { organized: true } },
    graphql: async (_query, variables, options) => {
      const matching = variables.scene_filter.performers;
      if (matching) {
        if (hold) {
          signals.push(options.signal);
          await hold.promise;
        }
        if (fail) throw Error("Performer queue unavailable");
        const [performer] = matching.value;
        const matches = scenes.filter(scene => scene.performers.some(({ id }) => id === performer));
        return { findScenes: { count: matches.length, scenes: matches } };
      }
      const { page, per_page: size } = variables.filter;
      const rows = size < 0 ? scenes : scenes.slice((page - 1) * size, page * size);
      return { findScenes: { count: scenes.length, scenes: rows } };
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const button = (id = "p1") =>
    h.nodes(
      node => node.type === "Button" && node.props.ariaLabel === `Next scene featuring Performer ${id} for screen 1`,
    )[0];
  const step = async (id = "p1") => {
    button(id).props.onClick();
    await h.flush();
    return players()[0].props.scene.id;
  };
  const loaded = h.calls.length;
  assert.equal(await step(), "3");
  assert.equal(h.calls.length, loaded, "a scene ahead in the loaded page needs no request");
  fail = true;
  assert.equal(await step(), "3", "a failed lookup keeps the playing scene and queue position");
  const lookup = h.calls.slice(loaded);
  assert.deepEqual(
    lookup.map(call => [call.query.includes("MultiscreenSceneIds"), call.variables.filter.per_page]),
    [
      [true, -1],
      [true, -1],
    ],
    "one lookup asks for the performer's IDs and the queue's",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(lookup[0].variables.scene_filter.performers)), {
    value: ["p1"],
    modifier: "INCLUDES",
  });
  assert.match(h.text(), /Performer queue unavailable/);
  fail = false;
  h.nodes(node => node.type === "button" && node.props.className?.includes("dirty-ui-button"))[0].props.onClick();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "50", "retry retains the chosen performer navigation request");
  assert.equal(await step(), "74");
  assert.equal(await step(), "0", "performer navigation wraps across the whole session");
  assert.deepEqual(
    h.calls
      .slice(loaded)
      .map(call => call.variables.filter)
      .filter(filter => filter.per_page > 0)
      .map(filter => filter.page),
    [3, 4],
    "only the pages that hold a scene of the performer load, and the first one is at hand",
  );
  assert.equal(await step(), "3");
  assert.equal(players()[1].props.scene.id, "0");
  hold = deferred();
  await step();
  assert.equal(players()[0].props.scene.id, "3", "the scene stays visible while finding another match");
  assert(button().props.disabled);
  assert.match(h.text(), /Finding next scene featuring this performer/);
  const pendingCalls = h.calls.length;
  button().props.onClick();
  await h.flush();
  assert.equal(h.calls.length, pendingCalls, "a pending performer navigation cannot be started twice");
  players()[0].props.onPrevious();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "2");
  hold.resolve();
  hold = null;
  await h.flush();
  assert.equal(players()[0].props.scene.id, "2", "a late performer lookup cannot overwrite newer navigation");
  assert.equal(await step("unique"), "2");
  assert.match(h.text(), /No other matching scenes featuring Performer unique/);
  for (const call of h.calls) {
    assert(call.variables.filter.per_page <= 240);
    assert.equal(call.variables.filter.q, "session", "every query preserves the session's text search");
    assert.equal(call.variables.filter.sort, "title", "every query preserves the session's sort");
    const scope = call.variables.scene_filter.AND ?? call.variables.scene_filter;
    assert.equal(scope.organized, true, "every query preserves all session filters");
  }
  players()[0].props.onNext();
  await h.flush();
  hold = deferred();
  await step();
  await h.unmount();
  assert(signals.at(-1).aborted, "leaving playback aborts a pending performer lookup");
  hold.resolve();
  await h.flush();
  assert.equal(players().length, 0);
}

async function performerNavigationAcrossPagesAndReopen() {
  const SESSION = "multiscreen.session";
  const scenes = Array.from({ length: 75 }, (_, index) => ({
    id: String(index),
    title: `Scene ${index}`,
    paths: { stream: "/" + index },
    performers: [{ id: [0, 50].includes(index) ? "p1" : "p2" }],
  }));
  const options = {
    scenes,
    settings: {
      rows: 1,
      columns: 1,
      sceneOrder: "list",
      randomStart: false,
      loopScenes: false,
    },
    graphql: async (_query, variables) => {
      if (variables.scene_filter?.performers) {
        const [performer] = variables.scene_filter.performers.value;
        const matches = scenes.filter(scene => scene.performers.some(({ id }) => id === performer));
        return { findScenes: { count: matches.length, scenes: matches } };
      }
      const { page, per_page: size } = variables.filter;
      const rows = size < 0 ? scenes : scenes.slice((page - 1) * size, page * size);
      return { findScenes: { count: scenes.length, scenes: rows } };
    },
  };
  const playing = h => h.nodes(node => node.type === "native-player")[0].props.scene.id;
  const first = await start({ ...options, launch: { source: "filter", filter: { sort: "title" }, sceneFilter: {} } });
  first
    .nodes(
      node => node.type === "Button" && node.props.ariaLabel === "Next scene featuring Performer p1 for screen 1",
    )[0]
    .props.onClick();
  await first.flush();
  assert.equal(playing(first), "50");
  await first.tick(5000);
  // One screen loads 12 scenes a page.
  const pane = JSON.parse(first.localStorage.get(SESSION)).panes[0];
  assert.equal(pane.page, 5, "the screen is at the scene's place in the queue");
  assert.equal(pane.item, undefined, "so the session needs no copy of it");
  await first.unmount();

  const reopened = await start({ ...options, localStorage: new Map(first.localStorage) });
  assert.equal(playing(reopened), "50", "reopening returns to the performer's scene");
  const calls = reopened.calls.length;
  reopened.nodes(node => node.type === "native-player")[0].props.onNext();
  await reopened.flush();
  assert.equal(playing(reopened), "51", "Next continues the queue from there");
  assert.equal(reopened.calls.length, calls);
  await reopened.unmount();

  const moved = JSON.parse(first.localStorage.get(SESSION));
  const onPage = await start({
    ...options,
    localStorage: new Map([
      [SESSION, JSON.stringify({ ...moved, panes: [{ ...moved.panes[0], page: 7, itemId: "74", item: undefined }] })],
    ]),
  });
  assert.equal(playing(onPage), "74", "a scene on its saved page needs no stored copy");
  await onPage.unmount();
}

async function searchFocusAfterClosing() {
  const h = await start({ scenes: [{ id: "a", title: "A", paths: { stream: "/a" } }] });
  const blurred = [];
  const openAndClose = async focusRing => {
    const opener = h.button("Search scenes for screen 1");
    opener.props.buttonRef.current = { matches: () => focusRing, blur: () => blurred.push(focusRing) };
    opener.props.onClick();
    await h.flush();
    h.nodes(node => node.type === "Dialog")[0].props.onClose();
    await h.flush();
  };
  await openAndClose(true);
  assert.deepEqual(blurred, [], "keyboard users keep their place on the opener");
  await openAndClose(false);
  assert.deepEqual(blurred, [false], "a mouse user's returned focus cannot keep the controls showing");
  await h.unmount();
}

async function unscopedLibraryPaging() {
  const scenes = Array.from({ length: 30 }, (_, index) => ({
    id: String(index),
    title: "Scene " + index,
    paths: { stream: "/" + index },
  }));
  const requests = [];
  const h = await start({
    scenes,
    settings: { rows: 1, columns: 1, sceneOrder: "newest" },
    graphql: async (_query, variables) => {
      requests.push(variables.filter);
      const { page, per_page: size } = variables.filter;
      return { findScenes: { count: scenes.length, scenes: scenes.slice((page - 1) * size, page * size) } };
    },
  });
  const player = () => h.nodes(node => node.type === "native-player")[0];
  const size = requests[0].per_page;
  assert.equal(requests[0].sort, "created_at");
  const seen = new Set([player().props.scene.id]);
  for (let i = 1; i < scenes.length; i++) {
    player().props.onNext();
    await h.flush();
    seen.add(player().props.scene.id);
  }
  assert(requests.length > 1 && requests.every(filter => filter.sort === "created_at"));
  assert.equal(seen.size, scenes.length, "a launch without a list context continues through the whole library");
  assert(size < scenes.length);
  await h.unmount();
}

async function avoidsDuplicateScenes() {
  const scenes = ["a", "b", "c", "d"].map(id => ({ id, title: id, paths: { stream: "/" + id } }));
  const h = await start({
    scenes,
    settings: { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, skipSeen: false },
  });
  const playing = () => h.nodes(node => node.type === "native-player").map(node => node.props.scene.id);
  const pane = index => h.nodes(node => node.type === "native-player")[index].props;
  assert.deepEqual(playing(), ["a", "b"], "screens start on different scenes");
  pane(0).onNext();
  await h.flush();
  assert.deepEqual(playing(), ["c", "b"], "going forward skips the scene the other screen is playing");
  pane(0).onPrevious();
  await h.flush();
  assert.deepEqual(playing(), ["b", "b"], "going back never skips, so a scene can play on both screens");
  pane(1).onNext();
  await h.flush();
  assert.deepEqual(playing(), ["b", "a"]);
  for (const expected of ["c", "d", "b"]) {
    pane(0).onNext();
    await h.flush();
    assert.equal(playing()[0], expected, "wrapping around also skips the other screen's scene");
  }
  await h.unmount();
  const tiny = await start({
    scenes: scenes.slice(0, 1),
    settings: { rows: 1, columns: 2, sceneOrder: "list" },
  });
  assert.deepEqual(
    tiny.nodes(node => node.type === "native-player").map(node => node.props.scene.id),
    ["a", "a"],
    "a pool smaller than the grid still fills every screen",
  );
  await tiny.unmount();
  // With every other scene on a screen, Next still moves on and repeats one.
  const crowded = await start({
    scenes: scenes.slice(0, 3),
    settings: { rows: 2, columns: 2, sceneOrder: "list", randomStart: false },
  });
  const crowdedPlayers = () => crowded.nodes(node => node.type === "native-player");
  const crowdedPlaying = () => crowdedPlayers().map(node => node.props.scene.id);
  assert.deepEqual(crowdedPlaying(), ["a", "b", "c", "a"]);
  crowdedPlayers()[0].props.onNext();
  await crowded.flush();
  assert.deepEqual(crowdedPlaying(), ["b", "b", "c", "a"], "Next repeats a scene when none is free");
  crowdedPlayers()[2].props.onNext();
  await crowded.flush();
  assert.equal(crowdedPlaying()[2], "a", "even when the screen's own scene is the only free one");
  await crowded.unmount();
}

async function skipsSeenVideos() {
  const SESSION = "multiscreen.session";
  const videos = count =>
    Array.from({ length: count }, (_, index) => ({ id: String(index), title: "", paths: { stream: "/" + index } }));
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const step = async (h, index, action = "onNext") => {
    players(h)[index].props[action]();
    await h.flush();
    return playing(h)[index];
  };
  const toggle = async h => {
    menuItem(h, "playback")
      .items.find(item => item.key === "skipSeen")
      .onSelect();
    await h.flush();
  };

  const h = await start({ scenes: videos(7), settings });
  assert.deepEqual(playing(h), ["0", "1"]);
  assert.equal(await step(h, 1), "2");
  assert.equal(await step(h, 1), "3");
  assert.equal(await step(h, 0), "4", "a screen skips what the other one has played, not only what it is playing");
  assert.equal(await step(h, 0, "onPrevious"), "0", "Previous returns to the video this screen played");
  assert.equal(await step(h, 0), "4", "and Next to the one it came back from");

  // Reloading keeps the session, and what it has seen with it.
  h.window.emit("pagehide");
  const reloaded = await start({ scenes: videos(7), settings, localStorage: new Map(h.localStorage) });
  assert.deepEqual(playing(reloaded), ["4", "3"]);
  assert.equal(await step(reloaded, 0, "onPrevious"), "0");
  assert.equal(await step(reloaded, 1), "5", "the other screen had played 4 before the reload");
  assert.equal(await step(reloaded, 0), "4");
  await reloaded.unmount();

  // A screen at the end of its list starts over with all of it, except what is on the other screen.
  assert.equal(await step(h, 0, "onComplete"), "5", "a video that ends moves on the same way");
  assert.equal(await step(h, 0), "6");
  for (const expected of ["0", "1", "2", "4"]) assert.equal(await step(h, 0), expected);
  assert.equal(await step(h, 0, "onPrevious"), "2", "the skipped 3 is passed over");

  // Off, Next takes the list as it comes; what played meanwhile still counts once the option is on again.
  await toggle(h);
  assert.equal(h.saved.at(-1).settings.skipSeen, false);
  assert.equal(await step(h, 1), "4");
  assert.equal(await step(h, 1), "5", "the other screen has played it");
  assert.equal(await step(h, 0, "onPrevious"), "1");
  await toggle(h);
  assert.equal(h.saved.at(-1).settings.skipSeen, true);

  // Reloading keeps where each screen started over: the other screen played 3 before this one did.
  h.window.emit("pagehide");
  const restarted = await start({ scenes: videos(7), settings, localStorage: new Map(h.localStorage) });
  assert.deepEqual(playing(restarted), ["1", "5"]);
  for (const expected of ["2", "3", "6"]) assert.equal(await step(restarted, 0), expected);
  await restarted.unmount();

  assert.equal(await step(h, 0), "2");
  assert.equal(await step(h, 0), "3");
  assert.equal(await step(h, 0), "6", "the other screen has played 4 and 5 since this one started over");

  // Reshuffling starts a new session, with nothing seen.
  shuffleWith(h, "list");
  await h.flush();
  h.window.emit("pagehide");
  assert.deepEqual(JSON.parse(h.localStorage.get(SESSION)).seen, [
    ["0", 0],
    ["1", 1],
  ]);
  await h.unmount();

  // An added screen starts on a video no screen has played, on its own page or a later one.
  const growing = await start({ scenes: videos(8), settings });
  for (const expected of ["2", "3", "4"]) assert.equal(await step(growing, 0), expected);
  activate(growing, "Add a screen");
  await growing.flush();
  assert.deepEqual(playing(growing), ["4", "1", "5"]);
  for (const expected of ["6", "7"]) assert.equal(await step(growing, 1), expected);
  activate(growing, "Add a screen");
  await growing.flush();
  assert.deepEqual(playing(growing).slice(0, 3), ["4", "7", "5"]);
  assert.ok(!["4", "7", "5"].includes(playing(growing)[3]), "with every video seen, it repeats one not on show");
  await growing.unmount();

  const scenes = videos(60);
  const paged = await start({
    scenes,
    settings,
    launch: { source: "filter", filter: { sort: "title" }, sceneFilter: {} },
    graphql: async (_query, variables) => {
      const { page, per_page: size } = variables.filter;
      return { findScenes: { count: scenes.length, scenes: scenes.slice((page - 1) * size, page * size) } };
    },
  });
  const size = paged.calls[0].variables.filter.per_page;
  assert.equal(size, 24);
  // The first screen plays the rest of its page, all of the second one and the start of the third.
  for (let index = 2; index <= size * 2; index++) assert.equal(await step(paged, 0), String(index));
  activate(paged, "Add a screen");
  await paged.flush();
  assert.equal(playing(paged)[2], String(size * 2 + 2), "pages with nothing new are passed over");
  assert.equal(await step(paged, 1), String(size * 2 + 1));
  assert.equal(await step(paged, 1, "onPrevious"), "1", "Previous passes over them too");
  // Past the last page a screen starts over.
  for (let index = size * 2 + 3; index < scenes.length; index++) assert.equal(await step(paged, 0), String(index));
  assert.equal(await step(paged, 0), "0");
  assert.equal(await step(paged, 0), "2", "only the videos on show are skipped");
  await paged.unmount();
}

async function reshuffleMenu() {
  const scenes = ["a", "b", "c", "d"].map(id => ({ id, title: id, paths: { stream: "/" + id } }));
  const h = await start({
    scenes,
    settings: { rows: 1, columns: 2, sceneOrder: "random", startMuted: true },
  });
  const menu = () => mainMenu(h);
  const choose = key => shuffleWith(h, key);
  const sceneQueries = () => h.calls.filter(call => call.query.includes("MultiscreenScenes"));
  assert.equal(menu().ariaLabel, "Menu");
  assert.deepEqual(
    [...menu().items.map(item => item.key)],
    ["edit", "grid", "fit", "add", "saved", "screenshot", "present", "reshuffle", "playback"],
    "the menu holds edit mode, Grid, Fit videos, +, saved grids, Screenshot, Presentation mode, Reshuffle and Playback",
  );
  assert.equal(menuItem(h, "reshuffle").onSelect, undefined, "Reshuffle only opens its submenu");
  assert.deepEqual(
    [...orderItems(h).map(item => item.key)],
    ["random", "fresh", "unwatched", "favorites", "newest", "mix", "list"],
    "Reshuffle's submenu lists the scene orders",
  );
  const checked = () => checkedOrder(h);
  assert.equal(checked(), "random", "the current order is checked");
  const before = sceneQueries().length;
  choose("random");
  await h.flush();
  assert.equal(sceneQueries().length, before + 1, "the current order reloads a fresh sample");
  assert.notEqual(sceneQueries().at(-1).variables.filter.sort, sceneQueries().at(-2).variables.filter.sort);
  assert.equal(h.saved.length, 0, "reshuffling with the same order saves nothing");
  choose("newest");
  await h.flush();
  assert.equal(sceneQueries().at(-1).variables.filter.sort, "created_at", "another order reloads with its sort");
  assert.deepEqual(JSON.parse(JSON.stringify(h.saved.at(-1))), {
    id: "multiscreen",
    settings: { rows: 1, columns: 2, sceneOrder: "newest", startMuted: true },
  });
  assert.equal(checked(), "newest");
  await h.unmount();

  const unsaved = await start({ scenes, saveFails: true, settings: { sceneOrder: "random" } });
  shuffleWith(unsaved, "list");
  await unsaved.flush();
  assert.equal(unsaved.notices.length, 1, "a failed save is reported");
  assert.equal(unsaved.notices[0].tone, "error");
  assert.equal(
    unsaved.calls.filter(call => call.query.includes("MultiscreenScenes")).at(-1).variables.filter.sort,
    "title",
    "the session still uses the chosen order",
  );
  await unsaved.unmount();
}

async function playbackMenu() {
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 10 }],
  }));
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const looping = h => players(h).map(node => node.props.permitLoop);
  const muted = h => [...h.media].filter(([, pair]) => pair.video.isConnected).map(([, pair]) => pair.player.muted());
  const sceneQueries = h => h.calls.filter(call => call.query.includes("MultiscreenScenes")).length;
  const option = (h, key) => menuItem(h, "playback").items.find(item => item.key === key);
  const state = (h, key) => {
    const label = JSON.stringify(option(h, key).label);
    return label.includes("(on)") ? "on" : label.includes("(mixed)") ? "mixed" : "off";
  };
  const choose = async (h, key) => {
    option(h, key).onSelect();
    await h.flush();
  };
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const h = await start({ scenes, settings });
  const [first, second] = playing(h);
  const queries = sceneQueries(h);
  assert.equal(menuItem(h, "playback").onSelect, undefined, "Playback only opens its submenu");
  assert.deepEqual(
    [...menuItem(h, "playback").items.map(item => item.key)],
    ["startMuted", "oneAudio", "randomStart", "loop", "skipSeen", "pauseWhenHidden", "tvMode"],
  );
  assert.deepEqual(
    ["startMuted", "oneAudio", "randomStart", "loop", "skipSeen", "pauseWhenHidden", "tvMode"].map(key =>
      state(h, key),
    ),
    ["on", "off", "off", "off", "on", "on", "off"],
    "each option shows its setting",
  );

  // An option saves its setting and applies to the playing screens without reloading them.
  assert.deepEqual(muted(h), [true, true]);
  await choose(h, "startMuted");
  assert.equal(h.saved.at(-1).settings.startMuted, false);
  assert.equal(state(h, "startMuted"), "off");
  assert.deepEqual(muted(h), [false, false]);
  await choose(h, "pauseWhenHidden");
  assert.equal(h.saved.at(-1).settings.pauseWhenHidden, false);
  assert.equal(state(h, "pauseWhenHidden"), "off");
  await choose(h, "tvMode");
  assert.equal(h.saved.at(-1).settings.tvMode, true);
  assert.equal(state(h, "tvMode"), "on");
  assert.equal(sceneQueries(h), queries, "playback settings never reload the queues");
  assert.deepEqual(playing(h), [first, second]);

  // Loop scenes is mixed while a screen loops on its own; choosing it then makes every screen loop.
  await press(h, "Edit screens");
  await press(h, "Loop the scene on screen 1");
  assert.deepEqual(looping(h), [true, false]);
  assert.equal(state(h, "loop"), "mixed");
  await choose(h, "loop");
  assert.equal(h.saved.at(-1).settings.loopScenes, true);
  assert.equal(state(h, "loop"), "on");
  assert.deepEqual(looping(h), [true, true]);
  assert.equal(h.button("Loop the scene on screen 2").props.pressed, true);
  players(h)[1].props.onComplete();
  await h.flush();
  assert.equal(playing(h)[1], second, "the other screen now repeats its scene");

  // Mixed again turns every screen on; on then stops them all and forgets the screens' own loops.
  await press(h, "Loop the scene on screen 2");
  assert.equal(state(h, "loop"), "mixed");
  await choose(h, "loop");
  assert.equal(state(h, "loop"), "on");
  assert.deepEqual(looping(h), [true, true]);
  await choose(h, "loop");
  assert.equal(h.saved.at(-1).settings.loopScenes, false);
  assert.equal(state(h, "loop"), "off");
  assert.deepEqual(looping(h), [false, false]);
  assert.equal(h.button("Loop the scene on screen 1").props.pressed, false);
  h.window.emit("pagehide");
  const panes = JSON.parse(h.localStorage.get("multiscreen.session")).panes;
  assert.ok(
    panes.every(pane => pane.view?.loop === undefined),
    "the saved screens follow the setting again",
  );
  assert.equal(sceneQueries(h), queries);
  await h.unmount();

  // A choice made while the previous one is still saving waits for it, so it carries the newer revision.
  const held = await start({ scenes, settings, holdSaves: true });
  await choose(held, "startMuted");
  await choose(held, "tvMode");
  assert.equal(held.saved.length, 1, "the second save waits for the first");
  assert.deepEqual(
    ["startMuted", "tvMode"].map(key => state(held, key)),
    ["off", "on"],
    "both choices apply at once",
  );
  held.heldSaves.shift()();
  await held.flush();
  assert.equal(held.saved.length, 2);
  assert.equal(held.saved[1].settings.startMuted, false, "the later save keeps the earlier choice");
  assert.equal(held.saved[1].settings.tvMode, true);
  held.heldSaves.shift()();
  await held.flush();
  assert.equal(held.notices.length, 0);
  await held.unmount();
}

async function tvModePlayback() {
  const h = await start({
    settings: { rows: 1, columns: 1, sceneOrder: "list", randomStart: false, loopScenes: true, tvModeDuration: 10 },
  });
  const player = () => h.nodes(node => node.type === "native-player")[0].props;
  const active = () => [...h.media.values()].find(pair => pair.video.isConnected);
  const toggle = async () => {
    menuItem(h, "playback")
      .items.find(item => item.key === "tvMode")
      .onSelect();
    await h.flush();
  };
  // Each item plays up to 10% shorter or longer; the middle of that range is the set duration.
  h.context.Math = Object.create(Math);
  h.context.Math.random = () => 0.5;
  assert.equal(player().scene.id, "a");
  await h.advanceTime(10_000);
  assert.equal(player().scene.id, "a", "TV mode is off by default");
  await toggle();
  const first = active();
  await h.advanceTime(3_000);
  player().onComplete();
  assert.equal(player().scene.id, "a", "looping keeps playing until the TV limit");
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  await h.advanceTime(20_000);
  assert.equal(player().scene.id, "a", "a paused pane does not advance");
  h.document.hidden = false;
  h.document.emit("visibilitychange");
  await h.advanceTime(2_000);
  first.video.readyState = 2;
  first.tile.emit("waiting", { target: first.video });
  await h.advanceTime(20_000);
  assert.equal(player().scene.id, "a", "buffering does not count as playback");
  first.video.readyState = 4;
  first.tile.emit("playing", { target: first.video });
  await h.advanceTime(4_999);
  assert.equal(player().scene.id, "a");
  await h.advanceTime(1);
  assert.equal(player().scene.id, "b", "the normal queue advances after 10 seconds of playback");
  assert.equal(first.tile.handlers.get("playing").size, 0, "leaving a scene removes its timer listeners");
  await h.advanceTime(5_000);
  player().onPrevious();
  await h.flush();
  await h.advanceTime(5_000);
  assert.equal(player().scene.id, "a", "manual navigation gives the new video a full interval");
  await toggle();
  await h.advanceTime(10_000);
  assert.equal(player().scene.id, "a", "turning TV mode off cancels the current timer");
  h.context.Math.random = () => 0;
  await toggle();
  // The next item draws its own time when it starts.
  h.context.Math.random = () => 0.75;
  await h.advanceTime(8_999);
  assert.equal(player().scene.id, "a");
  await h.advanceTime(1);
  assert.equal(player().scene.id, "b", "an item can play 10% shorter than the duration");
  await h.advanceTime(10_499);
  assert.equal(player().scene.id, "b");
  await h.advanceTime(1);
  assert.notEqual(player().scene.id, "b", "and the next one longer, here by 5%");
  await h.unmount();
  assert.equal(h.timers.size, 0);
}

async function pagedPlayback() {
  const scenes = Array.from({ length: 1001 }, (_, index) => ({
    id: String(index),
    title: "Scene " + index,
    paths: { stream: "/" + index },
  }));
  const pageRequests = [];
  let hold,
    fail = false;
  const h = await start({
    scenes,
    launch: { source: "filter", filter: { sort: "title" }, sceneFilter: {} },
    graphql: async (_query, variables) => {
      pageRequests.push(variables.filter);
      if (hold) await hold.promise;
      if (fail) throw new Error("Queue unavailable");
      const { page, per_page: size } = variables.filter;
      return { findScenes: { count: scenes.length, scenes: scenes.slice((page - 1) * size, page * size) } };
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  assert.equal(pageRequests.length, 1);
  assert(pageRequests[0].per_page <= 240);
  const size = pageRequests[0].per_page;
  for (let i = 0; i < size - 1; i++) {
    players().forEach(player => player.props.onNext());
    await h.flush();
  }
  hold = deferred();
  players().forEach(player => player.props.onNext());
  await h.flush();
  assert.equal(pageRequests.length, 2, "panes share an in-flight page request");
  assert(
    players().every(player => player.props.scene.id === String(size - 1)),
    "current videos remain while the next page loads",
  );
  hold.resolve();
  hold = null;
  await h.flush();
  assert(players().every(player => player.props.scene.id === String(size)));
  players()[0].props.onPrevious();
  await h.flush();
  assert.equal(players()[0].props.scene.id, String(size - 1));
  assert.equal(players()[1].props.scene.id, String(size), "a pane advances independently");
  fail = true;
  players()[0].props.onNext();
  await h.flush();
  assert.match(h.text(), /Queue unavailable/);
  assert.equal(players()[0].props.scene.id, String(size - 1));
  fail = false;
  h.nodes(node => node.type === "button" && /Retry/.test(text(node)))
    .at(-1)
    .props.onClick();
  await h.flush();
  assert.equal(players()[0].props.scene.id, String(size));
  // Advance one pane through every selected scene; retained queues stay bounded.
  const seen = new Set(Array.from({ length: size + 1 }, (_, i) => String(i)));
  for (let i = size + 1; i < scenes.length; i++) {
    players()[0].props.onNext();
    await h.flush();
    seen.add(players()[0].props.scene.id);
    const queueStates = [...h.owners.values()]
      .flatMap(owner => owner.slots)
      .map(slot => slot?.state)
      .filter(state => state?.items);
    assert.equal(queueStates.length, 2, "each pane owns one current queue");
    assert(queueStates.every(slot => slot.items.length <= size));
  }
  assert.equal(seen.size, scenes.length, "continuation reaches the complete contextual library");
  players()[0].props.onNext();
  await h.flush();
  assert.equal(players()[0].props.scene.id, "0", "the final page wraps to the start");
  await h.unmount();

  const selection = await start({
    scenes,
    settings: { rows: 1, columns: 2, sceneOrder: "random", avoidDuplicates: false, skipSeen: false },
    launch: { source: "selection", selectedIds: scenes.map(scene => scene.id) },
  });
  assert.equal(
    selection.calls.filter(call => call.query.includes("MultiscreenScenes")).length,
    1,
    "explicit selections remain one complete source",
  );
  const selectedSeen = new Set();
  for (let i = 0; i < scenes.length; i++) {
    const player = selection.nodes(node => node.type === "native-player")[0];
    selectedSeen.add(player.props.scene.id);
    player.props.onNext();
    await selection.flush();
  }
  assert.equal(selectedSeen.size, scenes.length, "bounded independent permutations retain every off-page selection");
  await selection.unmount();

  const empty = await start({
    scenes,
    launch: { source: "filter", filter: {}, sceneFilter: {} },
    graphql: async (_query, variables) => ({
      findScenes: { count: 60, scenes: variables.filter.page === 1 ? [{ id: "unplayable" }] : scenes.slice(24, 48) },
    }),
  });
  assert.equal(empty.calls.length, 2, "an unplayable initial page does not hide later playable scenes");
  assert.equal(empty.nodes(node => node.type === "native-player")[0].props.scene.id, "24");
  await empty.unmount();

  const pending = deferred(),
    signals = [];
  const late = await start({
    scenes,
    launch: { source: "filter", filter: {}, sceneFilter: {} },
    graphql: async (_query, variables, options) => {
      if (variables.filter.page > 1) {
        signals.push(options.signal);
        await pending.promise;
      }
      return {
        findScenes: { count: 1001, scenes: scenes.slice((variables.filter.page - 1) * 24, variables.filter.page * 24) },
      };
    },
  });
  for (let i = 0; i < 24; i++) {
    late.nodes(node => node.type === "native-player")[0].props.onNext();
    await late.flush();
  }
  await late.unmount();
  assert(signals[0].aborted, "leaving playback aborts pending continuation");
  pending.resolve();
  await late.flush();
  assert.equal(late.nodes(node => node.type === "native-player").length, 0);
}
async function navigationSetting() {
  const stored = { showInMenu: false };
  const h = await start({ mode: "nav", loadSettings: () => ({ ...stored }) });
  const button = () => h.nodes(node => node.type === "NavAction")[0];
  const changed = async pluginId => {
    h.window.emit("dirty-plugins:configuration-changed", { detail: { pluginId } });
    await h.flush();
  };
  assert.equal(h.tree.children[0].type, "original-nav", "native items stay first");
  assert.equal(button(), undefined, "the stored setting hides the button");
  h.patches.get("SceneList")({
    filter: { makeFindFilter: () => ({ sort: "title" }), makeFilter: () => ({}) },
    selectedIds: new Set(),
  });
  await h.tick();
  assert.equal(h.calls.length, 0, "a hidden button counts no scenes");
  stored.showInMenu = true;
  await changed("dirtyStats");
  assert.equal(button(), undefined, "other plugins' changes do not apply Multiscreen settings");
  await changed("multiscreen");
  assert.equal(button().props.to, "/plugins/multiscreen", "turning it on shows the button");
  stored.showInMenu = false;
  await changed("multiscreen");
  assert.equal(button(), undefined, "turning it off hides the button again");
  await h.unmount();
  assert.equal(h.window.handlers.get("dirty-plugins:configuration-changed")?.size || 0, 0);
}
async function sessionRestore() {
  const SESSION = "multiscreen.session";
  const scenes = Array.from({ length: 60 }, (_, index) => ({
    id: String(index),
    title: "Scene " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "random",
    splitScenes: true,
    startMuted: true,
    randomStart: false,
    loopScenes: false,
  };
  const launch = { source: "filter", filter: { sort: "title" }, sceneFilter: { organized: true } };
  const graphql = async (query, variables) => {
    const { page, per_page: size } = variables.filter;
    return { findScenes: { count: scenes.length, scenes: scenes.slice((page - 1) * size, page * size) } };
  };
  const options = { scenes, settings, graphql };
  const saved = h => JSON.parse(h.localStorage.get(SESSION));
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const sort = h => h.calls.find(call => call.query.includes("MultiscreenScenes")).variables.filter.sort;
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const reopen = (from, extra) => start({ ...options, localStorage: new Map(from.localStorage), ...extra });
  const sessionTimers = h => [...h.timers.values()].filter(timer => timer.delay === 5000).length;

  // Nothing is written while a launch starts; its first save ends the launch.
  const first = await start({ ...options, launch });
  assert.equal(first.localStorage.has(SESSION), false);
  assert.equal(first.storage.has("multiscreen.launchContext"), true);
  await first.tick(5000);
  assert.deepEqual(saved(first).context, launch);
  assert.equal(saved(first).sort, sort(first));
  assert.match(sort(first), /^random_\d+$/);
  assert.deepEqual(
    saved(first).panes.map(entry => entry.itemId),
    playing(first),
  );
  assert.equal(first.storage.has("multiscreen.launchContext"), false, "a reload resumes instead of launching again");

  // Later changes wait for the interval, but never outlive the page.
  const openedOn = playing(first)[0];
  players(first)[0].props.onNext();
  await first.flush();
  assert.notEqual(playing(first)[0], openedOn);
  await first.tick(5000);
  assert.equal(saved(first).panes[0].itemId, playing(first)[0]);
  pane(first, 0).video.currentTime = 7;
  pane(first, 0).player.emit("timeupdate");
  pane(first, 1).player.volume(0.25);
  pane(first, 1).player.muted(false);
  // Stash's L key sets A, then B, which turns the loop on.
  pane(first, 0).player.abLoopPlugin.setOptions({ start: 2 });
  pane(first, 0).player.abLoopPlugin.setOptions({ end: 8.5, enabled: true });
  pane(first, 1).player.abLoopPlugin.setOptions({ start: 4 });
  assert.equal(saved(first).panes[0].time, undefined, "playback does not write on every timeupdate");
  assert.equal(sessionTimers(first), 1, "one save is pending however many panes changed");
  first.window.emit("pagehide");
  assert.equal(
    [...first.timers.values()].filter(timer => timer.delay !== 3000).length,
    0,
    "leaving the page also saves the recent grid",
  );
  assert.equal(saved(first).panes[0].time, 7);
  assert.deepEqual(saved(first).panes[1].audio, { muted: false, volume: 0.25 });
  assert.deepEqual(saved(first).panes[0].abLoop, { start: 2, end: 8.5, enabled: true });
  assert.deepEqual(saved(first).panes[1].abLoop, { start: 4, enabled: false }, "an A without a B is kept too");

  // A reopened tab deals the same queue and returns each pane to its scene, time, loop and audio.
  const second = await reopen(first);
  const secondQuery = second.calls.find(call => call.query.includes("MultiscreenScenes")).variables;
  assert.equal(secondQuery.filter.sort, sort(first), "Stash is asked for the original random order");
  assert.equal(secondQuery.scene_filter.organized, true, "the scope comes back without a launch context");
  assert.deepEqual(playing(second), playing(first));
  assert.deepEqual(
    new Set(second.nativeCalls.map(call => call.scene.id)),
    new Set(playing(second)),
    "the queue's first scene never starts on the way back",
  );
  assert.equal(pane(second, 0).video.currentTime, 7);
  assert.deepEqual(pane(second, 0).player.abLoopPlugin.getOptions(), { start: 2, end: 8.5, enabled: true });
  assert.deepEqual(pane(second, 1).player.abLoopPlugin.getOptions(), { start: 4, end: false, enabled: false });
  assert.equal(pane(second, 1).player.volume(), 0.25);
  assert.equal(pane(second, 1).player.muted(), false, "the pane's own audio beats the start-muted setting");
  assert.equal(pane(second, 0).player.muted(), true, "a pane nobody unmuted follows the setting");
  second.window.emit("pagehide");
  assert.equal(saved(second).seed, saved(first).seed);
  assert.equal(saved(second).now, saved(first).now);

  // The saved time belongs to one visit of that scene.
  const restored = playing(second)[0];
  players(second)[0].props.onNext();
  await second.flush();
  assert.notEqual(playing(second)[0], restored);
  players(second)[0].props.onPrevious();
  await second.flush();
  assert.equal(playing(second)[0], restored);
  assert.equal(pane(second, 0).video.currentTime, 0, "coming back later is an ordinary start");
  assert.deepEqual(pane(second, 0).player.abLoopPlugin.getOptions(), { start: 0, end: false, enabled: false });
  assert.equal(pane(second, 1).player.volume(), 0.25, "the pane keeps its audio across scenes");

  // Leaving the route saves too, so the header button can return to it.
  pane(second, 0).video.currentTime = 9;
  pane(second, 0).player.emit("timeupdate");
  pane(second, 0).player.abLoopPlugin.setOptions({ start: 3, end: 6, enabled: true });
  // A third L clears the loop.
  pane(second, 1).player.abLoopPlugin.setOptions({ start: 0, end: 0, enabled: false });
  await second.unmount();
  assert.equal(saved(second).panes[0].time, 9);
  assert.deepEqual(saved(second).panes[0].abLoop, { start: 3, end: 6, enabled: true });
  assert.equal(saved(second).panes[1].abLoop, undefined);

  // Moving to another scene forgets the time and loop until the new one reports.
  const third = await reopen(second);
  assert.equal(pane(third, 0).video.currentTime, 9);
  assert.deepEqual(pane(third, 0).player.abLoopPlugin.getOptions(), { start: 3, end: 6, enabled: true });
  players(third)[0].props.onNext();
  await third.flush();
  await third.tick(5000);
  assert.equal(saved(third).panes[0].time, undefined);
  assert.equal(saved(third).panes[0].abLoop, undefined);
  await third.unmount();

  // The header button replaces the saved session; its scope wins over the saved one.
  const otherScope = { source: "filter", filter: { sort: "date" }, sceneFilter: { favorite: true } };
  const launched = await reopen(first, { launch: otherScope });
  assert.notEqual(sort(launched), sort(first));
  await launched.unmount();
  assert.deepEqual(saved(launched).context, otherScope);

  // Another queue setting keeps the scope and deals a new queue.
  for (const change of [
    { sceneOrder: "fresh" },
    { splitScenes: false },
    { spreadScenes: false },
    { avoidDuplicates: false },
  ]) {
    const changed = await reopen(first, { settings: { ...settings, ...change } });
    await changed.unmount();
    assert.notEqual(saved(changed).seed, saved(first).seed, JSON.stringify(change));
    assert.notEqual(sort(changed), sort(first), JSON.stringify(change));
    assert.deepEqual(saved(changed).context, launch);
  }
  // The session goes on in its own grid, whatever grid was chosen since.
  for (const grid of [{ columns: 1 }, { rows: 2, columns: 1 }]) {
    const sameScreens = await reopen(first, { settings: { ...settings, ...grid } });
    assert.equal(sort(sameScreens), sort(first));
    assert.deepEqual(playing(sameScreens), playing(first));
    sameScreens.window.emit("pagehide");
    assert.deepEqual(saved(sameScreens).grid, { rows: 1, columns: 2 });
    await sameScreens.unmount();
  }

  // Shuffle starts over and becomes what a reopened tab returns to.
  const shuffling = await reopen(first);
  shuffleWith(shuffling, "random");
  await shuffling.flush();
  shuffling.window.emit("pagehide");
  const shuffledQuery = shuffling.calls.filter(call => call.query.includes("MultiscreenScenes")).at(-1);
  assert.equal(saved(shuffling).sort, shuffledQuery.variables.filter.sort);
  assert.notEqual(saved(shuffling).sort, sort(first));
  assert.notEqual(saved(shuffling).seed, saved(first).seed);
  assert.deepEqual(
    saved(shuffling).panes.map(entry => entry.itemId),
    playing(shuffling),
  );
  assert.equal(pane(shuffling, 0).video.currentTime, 0, "a shuffled pane starts its new scene normally");
  await shuffling.unmount();

  // A saved page is loaded before anything plays, and its scene may sit in another lane.
  const record = saved(first);
  const atPage = (page, itemId, extra) => ({
    localStorage: new Map([[SESSION, JSON.stringify({ ...record, panes: [{ page, itemId, ...extra }, null] })]]),
  });
  const hold = deferred();
  const later = await start({
    ...options,
    ...atPage(2, "30", { time: 4 }),
    graphql: async (query, variables) => {
      if (variables.filter.page === 2) await hold.promise;
      return graphql(query, variables);
    },
  });
  assert.equal(players(later).length, 1, "only the pane without a saved page has started");
  assert.match(later.text(), /Restoring session/);
  hold.resolve();
  await later.flush();
  assert.equal(playing(later)[0], "30");
  assert.doesNotMatch(later.text(), /Restoring session/);
  assert.equal(pane(later, 0).video.currentTime, 4);
  await later.unmount();
  assert.equal(saved(later).panes[0].page, 2);

  // A scene the library no longer has leaves the pane at the top of its saved page.
  const missing = await start({ ...options, ...atPage(2, "deleted", { time: 4 }) });
  assert(
    scenes
      .slice(16, 32)
      .map(scene => scene.id)
      .includes(playing(missing)[0]),
  );
  assert.equal(pane(missing, 0).video.currentTime, 0, "the saved time belonged to the missing scene");
  await missing.unmount();

  // A page beyond a smaller library is clamped to the last one.
  const beyond = await start({ ...options, ...atPage(99, "50") });
  assert.equal(playing(beyond)[0], "50");
  await beyond.unmount();
  assert.equal(saved(beyond).panes[0].page, 4);

  // A page that cannot load falls back to the session's first page without an error.
  const broken = await start({
    ...options,
    ...atPage(2, "30"),
    graphql: async (query, variables) => {
      if (variables.filter.page === 2) throw new Error("offline");
      return graphql(query, variables);
    },
  });
  assert.equal(players(broken).length, 2);
  assert.doesNotMatch(broken.text(), /offline/);
  await broken.unmount();

  // Search can take over from a restore still in flight.
  const waiting = deferred();
  const searching = await start({
    ...options,
    ...atPage(2, "30"),
    graphql: async (query, variables) => {
      if (query.includes("MultiscreenSceneSearch")) return { findScenes: { count: 1, scenes: [scenes[1]] } };
      if (variables.filter.page === 2) await waiting.promise;
      return graphql(query, variables);
    },
  });
  searching.button("Search scenes for screen 1").props.onClick();
  await searching.flush();
  searching.nodes(node => node.type === "NativeSceneFilter")[0].props.onChange({ find: { q: "Scene 1" }, scene: {} });
  await searching.flush();
  await searching.tick(300);
  searching
    .nodes(node => node.type === "Button" && node.props.className === "ms-scene-search-result")[0]
    .props.onClick();
  waiting.resolve();
  await searching.flush();
  assert.equal(playing(searching)[0], "1", "the late restore does not replace the search choice");
  await searching.unmount();

  // Selections and unscoped launches come back too.
  const listSettings = { ...settings, sceneOrder: "list", splitScenes: false };
  const byIds = async (_query, variables) => {
    const rows = scenes.filter(scene => !variables.ids || variables.ids.includes(scene.id));
    return { findScenes: { count: rows.length, scenes: rows } };
  };
  const selection = { scenes, settings: listSettings, graphql: byIds };
  const selected = await start({ ...selection, launch: { source: "selection", selectedIds: ["5", "6", "7", "8"] } });
  players(selected)[1].props.onNext();
  await selected.flush();
  await selected.unmount();
  assert.equal(saved(selected).sort, undefined);
  const reselected = await start({ ...selection, localStorage: selected.localStorage });
  assert.deepEqual(
    [...reselected.calls.find(call => call.query.includes("MultiscreenScenes")).variables.ids],
    ["5", "6", "7", "8"],
  );
  assert.deepEqual(playing(reselected), ["5", "7"]);
  await reselected.unmount();

  const library = await start(options);
  const libraryPlaying = playing(library);
  await library.unmount();
  assert.equal(saved(library).context, null);
  const reopenedLibrary = await reopen(library);
  assert.deepEqual(playing(reopenedLibrary), libraryPlaying);
  assert.equal(sort(reopenedLibrary), sort(library));
  await reopenedLibrary.unmount();

  // Markers resume inside their range, not at its start.
  const marker = {
    id: "m",
    title: "Range",
    seconds: 2,
    end_seconds: 40,
    primary_tag: { name: "Test" },
    scene: scenes[0],
  };
  const markerOptions = {
    scenes,
    markers: [marker],
    settings: { ...listSettings, columns: 1 },
  };
  const markers = await start({ ...markerOptions, launch: { source: "marker-selection", selectedIds: ["m"] } });
  assert.equal(pane(markers, 0).video.currentTime, 2);
  pane(markers, 0).video.currentTime = 11;
  pane(markers, 0).player.emit("timeupdate");
  await markers.unmount();
  assert.equal(saved(markers).panes[0].itemId, "marker-m");
  const reopenedMarkers = await start({ ...markerOptions, localStorage: markers.localStorage });
  assert.equal(pane(reopenedMarkers, 0).video.currentTime, 11);
  await reopenedMarkers.unmount();

  // Anything unusable is the same as no saved session.
  for (const value of [
    "{not json",
    "null",
    "[]",
    JSON.stringify({ ...record, context: { source: "nope" } }),
    JSON.stringify({ ...record, seed: "1" }),
    JSON.stringify({ ...record, panes: [{ page: 0, itemId: "1" }] }),
    JSON.stringify({ ...record, panes: [{ page: 1, itemId: "1", time: -1 }] }),
    JSON.stringify({ ...record, panes: [{ page: 1, itemId: "1", abLoop: { start: 5, end: 2, enabled: true } }] }),
    JSON.stringify({ ...record, panes: [{ page: 1, itemId: "1", abLoop: { start: 1 } }] }),
    JSON.stringify({ ...record, panes: [{ page: 1, itemId: "1", audio: { muted: "no", volume: 1 } }] }),
  ]) {
    const unusable = await start({ ...options, localStorage: new Map([[SESSION, value]]) });
    assert.equal(players(unusable).length, 2, value);
    await unusable.unmount();
    assert.equal(saved(unusable).context, null, value);
  }

  // Storage that refuses reads or writes never stops playback.
  const denied = () => {
    throw new Error("denied");
  };
  for (const everywhere of [false, true]) {
    const refusing = createMultiscreenHarness({ ...options, launch });
    refusing.window.localStorage = { getItem: denied, setItem: denied };
    if (everywhere) refusing.window.sessionStorage.setItem = denied;
    refusing.load();
    await refusing.flush();
    assert.equal(players(refusing).length, 2);
    await refusing.unmount();
    assert.equal(refusing.storage.has(SESSION), !everywhere, "the tab's own copy is enough to reload");
    assert.equal(
      refusing.storage.has("multiscreen.launchContext"),
      everywhere,
      "without any copy, a reload can still launch the same scope",
    );
  }
}
async function pluginLists() {
  const scenes = Array.from({ length: 300 }, (_, index) => ({
    id: String(index + 1),
    title: "Scene " + (index + 1),
    paths: { stream: "/" + index },
    performers: (index + 1) % 100 === 0 ? [{ id: "p", name: "Alex" }] : [],
  }));
  const settings = { rows: 1, columns: 2, sceneOrder: "random", avoidDuplicates: true, randomStart: false };
  const announcement = {
    version: 1,
    source: "cherrypick",
    path: "/plugins/cherrypick",
    kind: "scenes",
    keepOrder: true,
    label: "For you",
  };
  const ids = scenes.map(scene => scene.id).reverse();
  const announce = (h, detail) => h.document.dispatchEvent({ type: "stash-scenes:context", detail });
  const settle = async h => {
    for (let round = 0; round < 3; round++) await h.tick();
  };
  const link = h => h.nodes(node => node.type === "NavAction")[0];

  // The badge counts exactly what a click launches, without a query.
  const nav = await start({ mode: "nav", path: "/plugins/cherrypick", scenes, settings });
  announce(nav, { ...announcement, ids });
  await settle(nav);
  assert.equal(link(nav).props.label, "DirtyMultiscreen (300 scenes)");
  assert.equal(nav.calls.length, 0, "an announced list is counted without a query");
  link(nav).props.onClick();
  assert.deepEqual(JSON.parse(nav.storage.get("multiscreen.launchContext")), {
    source: "plugin-list",
    kind: "scenes",
    ids,
    keepOrder: true,
    label: "For you",
  });
  announce(nav, { ...announcement, ids: null });
  await settle(nav);
  assert.equal(link(nav).props.label, "DirtyMultiscreen", "after a withdrawal the button behaves as before");
  link(nav).props.onClick();
  assert.equal(nav.storage.has("multiscreen.launchContext"), false);
  await nav.unmount();

  // A list announced before the settings load counts once the button shows, whichever plugin sent it.
  const gate = deferred();
  const early = await start({
    mode: "nav",
    path: "/plugins/someplugin",
    scenes,
    loadSettings: () => gate.promise.then(() => ({})),
  });
  announce(early, { ...announcement, source: "someplugin", path: "/plugins/someplugin", ids: ["1", "2"] });
  await settle(early);
  assert.equal(early.nodes(node => node.type === "NavAction").length, 0, "the button waits for the settings");
  gate.resolve();
  await settle(early);
  assert.equal(link(early).props.label, "DirtyMultiscreen (2 scenes)");
  await early.unmount();

  // A launch loads one page of IDs at a time, in the list's order whatever the Scene order says.
  const launchIds = ["9999", ...ids];
  const graphql = async (query, variables) => {
    if (query.includes("MultiscreenSceneIds")) {
      const [performer] = variables.scene_filter.performers.value;
      const rows = scenes.filter(scene => scene.performers.some(({ id }) => id === performer));
      return { findScenes: { scenes: rows.map(({ id }) => ({ id })) } };
    }
    if (variables.ids.includes("9999")) throw new Error("scene with id 9999 not found");
    const rows = variables.ids.map(id => scenes.find(scene => scene.id === id));
    return { findScenes: { count: rows.length, scenes: rows } };
  };
  const launch = { source: "plugin-list", kind: "scenes", ids: launchIds, keepOrder: true, label: "For you" };
  const playing = h => h.nodes(node => node.type === "native-player").map(node => node.props.scene.id);
  const route = await start({ scenes, settings, graphql, launch });
  assert.deepEqual(playing(route), ["300", "299"], "the list order wins and a deleted item is skipped");
  const size = route.calls[0].variables.ids.length;
  assert.equal(size, 24, "IDs load one page at a time");
  assert.deepEqual([...route.calls[1].variables.ids], launchIds.slice(1, size));
  const checked = checkedOrder;
  assert.equal(checked(route), "list");
  await route.tick(5000);
  const launched = new Map(route.localStorage);
  const session = JSON.parse(launched.get("multiscreen.session"));
  assert.deepEqual(session.context, launch);
  assert.equal(JSON.parse(session.queue)[0], "list", "the saved session records the order it plays");
  assert.equal(route.storage.has("multiscreen.launchContext"), false);

  // A later announcement leaves the running session alone.
  const calls = route.calls.length;
  announce(route, { ...announcement, ids: ["1"] });
  await route.flush();
  assert.equal(route.calls.length, calls);
  assert.deepEqual(playing(route), ["300", "299"]);

  // Performer buttons and Next reach items beyond the first page.
  route
    .nodes(node => node.type === "Button" && node.props.ariaLabel === "Next scene featuring Alex for screen 1")[0]
    .props.onClick();
  await route.flush();
  assert.deepEqual(playing(route), ["200", "299"], "the performer's next scene in list order");
  assert(launchIds.slice(0, size).every(id => !route.calls.at(-1).variables.ids.includes(id)));
  assert.equal(route.calls.at(-1).variables.ids.length, size, "only the page that holds it loads");
  route.nodes(node => node.type === "native-player")[0].props.onPrevious();
  await route.flush();
  assert.deepEqual(playing(route), ["201", "299"], "Previous is the scene before it in the list");
  for (let press = 0; press < size; press++) {
    route.nodes(node => node.type === "native-player")[1].props.onNext();
    await route.flush();
  }
  assert(launchIds.slice(size, 2 * size).includes(playing(route)[1]), "Next continues into the next page of IDs");

  // Another order ends the list's own order and becomes the Scene order setting.
  shuffleWith(route, "random");
  await route.flush();
  assert.equal(route.saved.at(-1).settings.sceneOrder, "random");
  assert.equal(checked(route), "random");
  await route.tick(5000);
  assert.equal(JSON.parse(route.localStorage.get("multiscreen.session")).context.keepOrder, false);
  await route.unmount();

  // A reload resumes in the list's order.
  const resumed = await start({ scenes, settings, graphql, localStorage: new Map(launched) });
  assert.deepEqual(playing(resumed), ["300", "299"]);
  assert.equal(checked(resumed), "list");
  await resumed.unmount();

  // An empty list is shown once, and the saved session stays for the next launch.
  const kept = new Map(launched);
  for (const [kind, label, title] of [
    ["scenes", "For you", "No scenes in For you"],
    ["markers", "", "No markers"],
  ]) {
    const empty = await start({
      scenes,
      settings,
      graphql,
      localStorage: kept,
      launch: { source: "plugin-list", kind, ids: [], keepOrder: false, label },
    });
    assert.equal(empty.nodes(node => node.type === "StateView")[0].props.title, title);
    assert.equal(empty.calls.length, 0);
    assert.equal(empty.storage.has("multiscreen.launchContext"), false, "an empty launch is used once");
    await empty.unmount();
  }
  assert.equal(kept.get("multiscreen.session"), launched.get("multiscreen.session"));
  const later = await start({ scenes, settings, graphql, localStorage: kept });
  assert.deepEqual(playing(later), ["300", "299"], "a later launch resumes the previous session");
  await later.unmount();
}
/** A filter another plugin adds to Stash's scene list, which Stash refuses and the plugin answers in the page. */
async function foreignFilters() {
  const scenes = Array.from({ length: 60 }, (_, index) => ({
    id: String(index + 1),
    title: "Scene " + (index + 1),
    paths: { stream: "/" + index },
    performers: (index + 1) % 20 === 0 ? [{ id: "p", name: "Alex" }] : [],
  }));
  const settings = { rows: 1, columns: 2, sceneOrder: "list", avoidDuplicates: true, randomStart: false };
  const lane = { curator_lane: { modifier: "EQUALS", value: "dormant" } };
  const launch = { source: "filter", filter: { sort: "curator_lane_rank", direction: "DESC" }, sceneFilter: lane };
  const ids = scenes.map(scene => scene.id).reverse();
  const refused = [];
  const graphql = async (query, variables) => {
    if (variables.scene_filter?.curator_lane || variables.filter.sort?.startsWith("curator_")) {
      refused.push(variables);
      throw new Error("Stash returned HTTP 400");
    }
    if (query.includes("MultiscreenSceneIds"))
      return { findScenes: { scenes: scenes.filter(scene => scene.performers.length).map(({ id }) => ({ id })) } };
    const rows = variables.ids.map(id => scenes.find(scene => scene.id === id));
    return { findScenes: { count: rows.length, scenes: rows } };
  };
  const asked = [];
  const nativeQuery = async ({ query, variables, fetchPolicy }) => {
    asked.push(variables);
    assert.match(query, /^query FindScenes\(.*\$scene_ids:\[Int!\]/, "the only request such a plugin answers");
    assert.equal(fetchPolicy, "no-cache");
    const { per_page: size } = variables.filter;
    return { findScenes: { count: ids.length, scenes: size < 0 ? ids.map(id => ({ id })) : [] } };
  };
  const options = { scenes, settings, graphql, nativeQuery };
  const playing = h => h.nodes(node => node.type === "native-player").map(node => node.props.scene.id);

  const route = await start({ ...options, launch });
  assert.deepEqual(playing(route), ["60", "59"], "the plugin's own order plays");
  assert.equal(refused.length, 1, "Stash is asked once");
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), [
    { filter: { sort: "curator_lane_rank", direction: "DESC", page: 1, per_page: -1 }, scene_filter: lane },
  ]);
  const size = route.calls.at(-1).variables.ids.length;
  assert.deepEqual([...route.calls.at(-1).variables.ids], ids.slice(0, size), "one page of the list loads");
  for (let press = 0; press < size; press++) {
    route.nodes(node => node.type === "native-player")[1].props.onNext();
    await route.flush();
  }
  assert(ids.slice(size, 2 * size).includes(playing(route)[1]), "Next continues into the next page");
  assert.equal(refused.length, 1, "later pages come from the list");
  assert.equal(asked.length, 1);
  await route.tick(5000);
  const stored = new Map(route.localStorage);
  assert.deepEqual(JSON.parse(stored.get("multiscreen.session")).context, launch, "the session keeps its filter");
  await route.unmount();

  // A resumed random order asks for the seed it was dealt with.
  const random = { ...options, settings: { ...settings, sceneOrder: "random" } };
  const shuffled = await start({ ...random, launch });
  const seed = asked.at(-1).filter.sort;
  assert.match(seed, /^random_\d+$/);
  await shuffled.tick(5000);
  const reopened = await start({ ...random, localStorage: new Map(shuffled.localStorage) });
  assert.equal(asked.at(-1).filter.sort, seed);
  assert.deepEqual(playing(reopened), playing(shuffled));
  await shuffled.unmount();
  await reopened.unmount();

  // Without the plugin the launch fails as before, and other lists never ask Stash's client.
  const failed = h => h.nodes(node => node.type === "StateView")[0]?.props.title;
  const removed = await start({ ...options, nativeQuery: undefined, launch });
  assert.equal(failed(removed), "Could not load DirtyMultiscreen");
  await removed.unmount();
  const before = asked.length;
  const down = await start({
    ...options,
    graphql: () => Promise.reject(new Error("Stash is restarting")),
    launch: { source: "studio-detail", studioId: "9" },
  });
  assert.equal(failed(down), "Could not load DirtyMultiscreen");
  await down.unmount();
  // A failure a retry can mend is no refusal, so the list keeps its filter.
  const busy = await start({ ...options, graphql: () => Promise.reject(new Error("Stash returned HTTP 503")), launch });
  assert.equal(failed(busy), "Could not load DirtyMultiscreen");
  assert.equal(asked.length, before);
  await busy.unmount();

  // Stash words an unknown sort differently from an unknown filter.
  const sorted = await start({
    ...options,
    graphql: async (query, variables) => {
      if (variables.filter.sort === "curator_appeal") throw new Error("invalid sort: curator_appeal");
      return graphql(query, variables);
    },
    launch: { source: "filter", filter: { sort: "curator_appeal" }, sceneFilter: {} },
  });
  assert.deepEqual(playing(sorted), ["60", "59"]);
  await sorted.unmount();

  // Reshuffling twice while the plugin still answers: the first answer is dropped and only the second one plays.
  const answers = [];
  const reshuffled = { ...random, launch };
  const twice = await start(reshuffled);
  reshuffled.nativeQuery = () => {
    const answer = deferred();
    answers.push(answer);
    return answer.promise;
  };
  const answered = list => ({ findScenes: { count: list.length, scenes: list.map(id => ({ id })) } });
  const asking = refused.length;
  shuffleWith(twice, "random");
  await twice.flush();
  shuffleWith(twice, "random");
  await twice.flush();
  assert.equal(refused.length, asking + 2);
  answers[0].resolve(answered(["1", "2"]));
  await twice.flush();
  assert.equal(refused.length, asking + 2, "a replaced answer loads nothing");
  answers[1].resolve(answered(["8", "9"]));
  await twice.flush();
  assert.deepEqual(playing(twice).sort(), ["8", "9"]);
  await twice.unmount();

  // The badge counts what a click launches.
  const nav = await start({ ...options, mode: "nav", path: "/scenes" });
  nav.patches.get("SceneList")({
    filter: { makeFindFilter: () => ({ ...launch.filter, page: 2, per_page: 40 }), makeFilter: () => lane },
    selectedIds: new Set(),
  });
  await nav.tick();
  await nav.tick(300);
  await nav.flush();
  assert.equal(nav.nodes(node => node.type === "NavAction")[0].props.label, "DirtyMultiscreen (60 scenes)");
  assert.equal(asked.at(-1).filter.per_page, 0, "without loading a scene");
  await nav.unmount();
}
async function editMode() {
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 10 }],
  }));
  // Each screen's own fill applies outside Fit videos.
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? "")).map(node => node.props.className);
  const button = (h, label) => h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === label)[0];
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const h = await start({ scenes, settings });
  const [first, second] = playing(h);

  // Outside edit mode the screens show no picture controls.
  assert.equal(menuChecked(h, "edit"), false);
  assert.equal(h.nodes(node => node.props.className === "ms-screen-controls").length, 0);
  pane(h, 0).video.currentTime = 5;
  await press(h, "Edit screens");
  assert.equal(
    menuChecked(h, "edit"),
    true,
    "the menu's Edit screens stays checked while the screens offer a finish button",
  );
  assert.equal(h.nodes(node => node.props.className === "ms-screen-controls").length, 2);
  assert.deepEqual(playing(h), [first, second], "entering edit mode changes no screen");
  assert.equal(pane(h, 0).video.pauseCount, 0, "videos keep playing in edit mode");
  assert.equal(pane(h, 0).video.currentTime, 5);

  // Each control changes only its own screen and shows its state.
  await press(h, "Flip screen 1 horizontally");
  assert.deepEqual(cells(h), ["ms-cell ms-flip-x", "ms-cell"]);
  assert.equal(button(h, "Flip screen 1 horizontally").props.pressed, true);
  assert.equal(button(h, "Flip screen 2 horizontally").props.pressed, false);
  await press(h, "Flip screen 1 vertically");
  await press(h, "Fill screen 1 with the picture");
  assert.deepEqual(cells(h), ["ms-cell ms-fill ms-flip-x ms-flip-y", "ms-cell"]);

  // A screen's loop overrides the Loop scenes setting without seeking the video or reattaching its player.
  assert.equal(button(h, "Loop the scene on screen 1").props.pressed, false, "the icon starts from the setting");
  await press(h, "Loop the scene on screen 1");
  assert.equal(button(h, "Loop the scene on screen 1").props.pressed, true);
  assert.equal(pane(h, 0).video.currentTime, 5, "switching the loop does not seek");
  assert.equal(pane(h, 0).player.handlers.get("timeupdate").size, 1);
  players(h)[0].props.onComplete();
  await h.flush();
  assert.deepEqual(playing(h), [first, second], "the looping screen repeats its scene");
  assert.equal(pane(h, 0).video.currentTime, 0);
  players(h)[1].props.onComplete();
  await h.flush();
  assert.notEqual(playing(h)[1], second, "the other screen still follows the setting");

  // A flip belongs to its video; fill and loop stay with the screen.
  players(h)[0].props.onNext();
  await h.flush();
  assert.notEqual(playing(h)[0], first);
  assert.equal(cells(h)[0], "ms-cell ms-fill");
  assert.equal(button(h, "Flip screen 1 horizontally").props.pressed, false);
  assert.equal(button(h, "Loop the scene on screen 1").props.pressed, true);
  players(h)[0].props.onPrevious();
  await h.flush();
  assert.equal(playing(h)[0], first);
  assert.equal(cells(h)[0], "ms-cell ms-fill ms-flip-x ms-flip-y", "the flip returns with its video");

  // The × on any screen's controls leaves edit mode for all of them and keeps the picture.
  const finishButtons = h.nodes(
    node => node.type === "IconButton" && node.props.className === "ms-button ms-finish-editing",
  );
  assert.equal(finishButtons.length, 2, "every screen's controls carry the ×");
  finishButtons[1].props.onClick();
  await h.flush();
  assert.equal(menuChecked(h, "edit"), false);
  assert.equal(h.nodes(node => node.props.className === "ms-screen-controls").length, 0);
  assert.equal(cells(h)[0], "ms-cell ms-fill ms-flip-x ms-flip-y");

  // The saved session returns every screen's picture, outside edit mode.
  h.window.emit("pagehide");
  assert.deepEqual(JSON.parse(h.localStorage.get("multiscreen.session")).panes[0].view, {
    fill: true,
    loop: true,
    flip: { itemId: first, x: true, y: true },
  });
  const reopened = await start({ scenes, settings, localStorage: new Map(h.localStorage) });
  assert.equal(playing(reopened)[0], first);
  assert.equal(cells(reopened)[0], "ms-cell ms-fill ms-flip-x ms-flip-y");
  assert.equal(menuChecked(reopened, "edit"), false);
  players(reopened)[0].props.onComplete();
  await reopened.flush();
  assert.equal(playing(reopened)[0], first, "the restored screen still loops");
  await h.unmount();
  await reopened.unmount();
}
async function rightClickOptions() {
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, fitVideos: false };
  const paneTarget = (index, ...selectors) => {
    const cell = `[data-ms-screen="${index}"]`;
    const matches = ["[data-ms-screen]", cell, ...selectors];
    const target = { closest: query => (query.split(",").some(part => matches.includes(part.trim())) ? target : null) };
    return target;
  };
  const inMenu = index => paneTarget(index, "button", ".ms-screen-menu", `[data-ms-screen="${index}"] .ms-screen-menu`);
  const pointer = (target, button = 0) => ({ target, button, pointerId: 1, isPrimary: true });
  const event = props => ({
    ...props,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  });
  const cell = (h, index) => h.nodes(node => node.props["data-ms-screen"] === index)[0];
  // Every screen sits at (100, 50) in the window and is 400 x 300; x and y are the point inside it.
  const rightClick = async (h, index, target = paneTarget(index), x = 20, y = 30) => {
    const context = event({
      ...pointer(target, 2),
      clientX: 100 + x,
      clientY: 50 + y,
      currentTarget: {
        contains: element => Boolean(element.closest(`[data-ms-screen="${index}"]`)),
        getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }),
      },
    });
    h.document.emit("pointerdown", context);
    cell(h, index).props.onContextMenu(context);
    await h.flush();
    return context.defaultPrevented;
  };
  const menu = h => h.nodes(node => node.props.className === "ms-screen-menu")[0];
  const shown = h => h.nodes(node => node.props.className === "ms-screen-menu").map(node => node.props["aria-label"]);
  // Copied out of the plugin's context, so it compares as a plain object.
  const place = h => ({ ...menu(h).props.style });
  const controls = h =>
    h.nodes(node => node.props.className === "ms-screen-controls").map(node => node.props["aria-label"]);
  const option = (h, label) =>
    h.nodes(node => node.props.className?.startsWith("ms-screen-menu-item") && text(node).startsWith(label))[0];
  const choose = async (h, label) => {
    option(h, label).props.onClick();
    await h.flush();
  };
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const off = await start({ settings });
  assert.equal(await rightClick(off, 0), false, "the browser menu is the default");
  assert.deepEqual(shown(off), []);
  await off.unmount();

  const enabled = { ...settings, rightClickOptions: true };
  const h = await start({ settings: enabled });
  for (const tag of ["a", "input"]) {
    assert.equal(await rightClick(h, 0, paneTarget(0, tag)), false, `${tag} keeps its browser menu`);
    assert.deepEqual(shown(h), []);
  }
  await press(h, "Search scenes for screen 1");
  assert.equal(await rightClick(h, 0, { closest: () => null }), false, "the portaled dialog keeps its browser menu");
  assert.deepEqual(shown(h), []);
  await press(h, "Close scene search");
  assert.equal(await rightClick(h, 0), true, "the picture opens its menu instead of the browser's");
  assert.deepEqual(shown(h), ["Options for screen 1"]);
  assert.deepEqual(controls(h), [], "the menu replaces the edit-mode controls");
  assert.equal(menuChecked(h, "edit"), false);
  assert.deepEqual(
    h
      .nodes(node => node.props.role === "separator" || node.props.className === "ms-screen-menu-label")
      .map(node => (node.props.role === "separator" ? "—" : text(node))),
    [
      "Flip horizontally",
      "Flip vertically",
      "Rotate clockwise",
      "Loop scene",
      "Fill screen",
      "—",
      "Add screen",
      "Close screen",
    ],
    "a line sets the screen's own actions apart",
  );
  assert.equal(option(h, "Flip horizontally").props.role, "menuitemcheckbox");
  assert.equal(option(h, "Flip horizontally").props["aria-checked"], false);
  assert.equal(option(h, "Rotate clockwise").props.role, "menuitem");
  assert.deepEqual(place(h), { left: 20, top: 30 }, "the menu opens at the pointer");
  assert.equal(h.screenMenu.focused, 1, "the menu takes the keyboard from the player");

  h.document.emit("pointerdown", pointer(inMenu(0)));
  await h.flush();
  assert.deepEqual(shown(h), ["Options for screen 1"], "a press inside the menu keeps it open");
  await choose(h, "Flip horizontally");
  assert.match(cell(h, 0).props.className, /ms-flip-x/);
  assert.doesNotMatch(cell(h, 1).props.className, /ms-flip-x/);
  assert.deepEqual(shown(h), [], "choosing an option closes the menu");
  await rightClick(h, 0);
  assert.equal(option(h, "Flip horizontally").props["aria-checked"], true);
  assert.equal(text(option(h, "Flip horizontally")), "Flip horizontally✓");
  await choose(h, "Rotate clockwise");
  await rightClick(h, 0);
  assert.match(cell(h, 0).props.className, /ms-rotate-90/);
  assert.equal(text(option(h, "Rotate clockwise")), "Rotate clockwise90°", "the menu shows the current rotation");

  // Near the right and bottom edges the menu opens toward the left and up, and it never leaves its screen.
  const opened = h.screenMenu.focused;
  await rightClick(h, 0, paneTarget(0), 390, 280);
  assert.deepEqual(place(h), { left: 210, top: 80 });
  assert.equal(h.screenMenu.focused, opened + 1, "another right-click opens the menu again at the new point");
  h.screenMenu.offsetParent = { clientWidth: 150, clientHeight: 120 };
  await rightClick(h, 0, paneTarget(0), 100, 100);
  assert.deepEqual(place(h), { left: 0, top: 0 }, "a small screen keeps the menu's top-left corner");
  h.screenMenu.offsetParent = { clientWidth: 400, clientHeight: 300 };
  await rightClick(h, 0);
  assert.equal(await rightClick(h, 0, inMenu(0), 60, 60), true, "the menu never shows the browser's own");
  assert.deepEqual(place(h), { left: 20, top: 30 }, "a right-click on the menu leaves it in place");

  // Arrow keys, Home and End move through the available options and wrap at either end.
  const items = ["flip", "rotate", "close"].map(name => ({
    name,
    focus() {
      h.document.activeElement = this;
    },
  }));
  const key = name => {
    const keyDown = event({ key: name, currentTarget: { querySelectorAll: () => items } });
    menu(h).props.onKeyDown(keyDown);
    return [h.document.activeElement?.name, keyDown.defaultPrevented];
  };
  h.document.activeElement = null;
  assert.deepEqual(key("ArrowDown"), ["flip", true]);
  assert.deepEqual(key("ArrowUp"), ["close", true]);
  assert.deepEqual(key("ArrowDown"), ["flip", true]);
  assert.deepEqual(key("End"), ["close", true]);
  assert.deepEqual(key("Home"), ["flip", true]);
  assert.deepEqual(key("Tab"), ["flip", false], "other keys keep their meaning");
  h.document.activeElement = null;

  await rightClick(h, 1);
  assert.deepEqual(shown(h), ["Options for screen 2"], "right-clicking another pane moves the menu there");
  h.document.emit("keydown", { key: "Escape" });
  await h.flush();
  assert.deepEqual(shown(h), []);
  await rightClick(h, 0);
  await press(h, "Edit screens");
  assert.deepEqual(shown(h), []);
  assert.deepEqual(controls(h), ["Controls for screen 1", "Controls for screen 2"]);
  assert.ok(h.button("Move screen 1"));
  assert.equal(await rightClick(h, 1), true, "right-click in edit mode leaves the existing controls in place");
  assert.deepEqual(shown(h), []);
  await press(h, "Finish editing screens");
  assert.deepEqual(shown(h), [], "leaving edit mode does not reopen the menu");

  const picture = pointer(paneTarget(1));
  const click = (props = picture) => {
    const result = event({ detail: 1, ...props });
    h.document.emit("click", result);
    return [result.defaultPrevented, result.propagationStopped];
  };
  await rightClick(h, 0);
  h.document.emit("pointerdown", picture);
  await h.flush();
  assert.deepEqual(shown(h), []);
  assert.deepEqual(click({ detail: 0, pointerId: -1 }), [false, false], "keyboard activation still works");
  h.document.emit("pointerup", picture);
  assert.deepEqual(click({ ...picture, pointerId: 2 }), [false, false], "another pointer's click still works");
  assert.deepEqual(click(), [true, true], "the dismissing click cannot reach the other player");
  assert.deepEqual(click(), [false, false], "the guard consumes only one click");

  for (const end of ["pointercancel", "blur", "pointerup"]) {
    await rightClick(h, 0);
    h.document.emit("pointerdown", picture);
    if (end === "blur") h.window.emit(end);
    else h.document.emit(end, picture);
    await h.tick(0);
    assert.deepEqual(shown(h), []);
    assert.deepEqual(click(), [false, false], `a ${end} without a click leaves the next click alone`);
  }
  await rightClick(h, 0);
  h.document.emit("pointerdown", picture);
  await h.unmount();
  assert.deepEqual(click(), [false, false], "unmounting during a press releases the click guard");
  for (const name of ["pointerdown", "pointerup", "pointercancel", "click", "keydown"]) {
    assert.equal(h.document.handlers.get(name)?.size ?? 0, 0, `${name} listeners are removed`);
  }

  // Fit videos fills every screen that has no Fill choice of its own.
  const closing = await start({ settings: { ...enabled, fitVideos: true } });
  const filled = h => [0, 1].map(index => / ms-fill\b/.test(cell(h, index).props.className));
  const fillChoice = h => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session")).panes[1].view?.fill;
  };
  assert.deepEqual(filled(closing), [true, true]);
  await rightClick(closing, 1);
  assert.equal(option(closing, "Fill screen").props.disabled, undefined);
  assert.equal(option(closing, "Fill screen").props["aria-checked"], true);
  await choose(closing, "Fill screen");
  assert.deepEqual(filled(closing), [true, false], "one screen shows its whole picture while the others fill");
  assert.equal(fillChoice(closing), false);
  assert.equal(fitMixed(closing), true);
  await rightClick(closing, 1);
  assert.equal(option(closing, "Fill screen").props["aria-checked"], false);
  await choose(closing, "Fill screen");
  assert.deepEqual(filled(closing), [true, true]);
  assert.equal(fillChoice(closing), undefined, "filling again follows Fit videos");

  // Close screen closes the screen; the last open one keeps the option but cannot use it.
  await rightClick(closing, 1);
  await choose(closing, "Close screen");
  assert.deepEqual(shown(closing), []);
  assert.equal(closing.nodes(node => node.props["data-ms-screen"] !== undefined).length, 1);
  await rightClick(closing, 0);
  assert.equal(option(closing, "Close screen").props.disabled, true);
  await closing.unmount();

  // Add screen opens what + would open, on the clicked side of the clicked screen and taking half its room.
  const sides = { left: [20, 150], right: [380, 150], top: [200, 20], bottom: [200, 280] };
  const addAt = async (h, index, side) => {
    await rightClick(h, index, paneTarget(index), ...sides[side]);
    const label = text(option(h, "Add screen"));
    await choose(h, "Add screen");
    return label;
  };
  const box = (h, index) => {
    const { left, top, width, height } = cell(h, index).props.style;
    return { left, top, width, height };
  };
  const scenes = ["a", "b", "c", "d"].map(id => ({ id, title: id, paths: { stream: "/" + id } }));
  const row = h =>
    h
      .nodes(node => node.props["data-ms-screen"] !== undefined)
      .map(node => ({ index: node.props["data-ms-screen"], ...node.props.style }))
      .sort((first, second) => first.left - second.left)
      .map(({ index, top, width }) => [index, top, width]);
  const adding = await start({ scenes, settings: enabled });
  assert.equal(await addAt(adding, 0, "right"), "Add screen→", "an arrow shows the side");
  assert.deepEqual(shown(adding), []);
  assert.deepEqual(JSON.parse(JSON.stringify(adding.saved.at(-1).settings)), { ...enabled, rows: 2, columns: 2 });
  assert.deepEqual(
    row(adding),
    [
      [0, 0, 400],
      [2, 0, 400],
      [1, 0, 800],
    ],
    "a full grid grows and the new screen splits the clicked one",
  );
  assert.equal(await addAt(adding, 1, "left"), "Add screen←");
  assert.deepEqual(
    row(adding),
    [0, 2, 3, 1].map(index => [index, 0, 400]),
    "the rest of the new row opens beside the screen clicked",
  );
  await rightClick(adding, 0);
  await choose(adding, "Close screen");
  const whole = box(adding, 3);
  assert.equal(await addAt(adding, 3, "top"), "Add screen↑");
  assert.deepEqual(
    [0, 3].map(index => box(adding, index)),
    [0, 450].map(top => ({ ...whole, top, height: 450 })),
    "a closed screen returns above the clicked one, not to its old place",
  );
  const column = box(adding, 2);
  assert.equal(await addAt(adding, 2, "bottom"), "Add screen↓");
  assert.deepEqual(
    [2, 4].map(index => box(adding, index)),
    [0, 450].map(top => ({ ...column, top, height: 450 })),
    "a new screen opens below the clicked one",
  );
  await adding.unmount();
  const full = await start({ scenes, settings: { ...enabled, rows: 6, columns: 6 } });
  await rightClick(full, 0);
  assert.equal(option(full, "Add screen").props.disabled, true);
  assert.equal(option(full, "Add screen").props.title, "The grid is full");
  assert.equal(text(option(full, "Add screen")), "Add screen", "no side while nothing can open");
  await full.unmount();

  const empty = await start({
    scenes: [{ id: "a", title: "A", paths: { stream: "/a" } }],
    settings: { ...enabled, splitScenes: true },
  });
  assert.equal(empty.nodes(node => node.type === "native-player").length, 1);
  assert.equal(await rightClick(empty, 1), false, "an empty pane keeps the browser menu");
  assert.deepEqual(shown(empty), []);
  await empty.unmount();
}
async function cropPan() {
  const scenes = ["a", "b"].map(id => ({ id, title: id, paths: { stream: "/" + id }, files: [{ duration: 10 }] }));
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const h = await start({ scenes, settings });
  const cell = () => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""))[0];
  // A square picture filling a screen twice as wide as tall: only its height is cropped, by 100 px.
  const video = { videoWidth: 100, videoHeight: 100, clientWidth: 200, clientHeight: 100 };
  const pointer = (name, clientX, clientY, button = 1) => {
    const event = {
      pointerId: 7,
      isPrimary: true,
      button,
      clientX,
      clientY,
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true;
      },
      target: { closest: () => null },
      currentTarget: { setPointerCapture() {}, querySelector: selector => (selector === "video" ? video : null) },
    };
    cell().props[name](event);
    return event;
  };
  const drag = async (dx, dy) => {
    pointer("onPointerDown", 100, 50);
    pointer("onPointerMove", 100 + dx, 50 + dy);
    await h.flush();
    pointer("onPointerUp", 100 + dx, 50 + dy);
    await h.flush();
  };
  const crop = () => cell().props.style["--ms-crop"];

  // A picture that is not cropped has nothing to move.
  assert.equal(pointer("onPointerDown", 100, 50).defaultPrevented, false);
  pointer("onPointerUp", 100, 50);
  await drag(0, 25);
  assert.equal(crop(), undefined);

  activate(h, "Edit screens");
  await h.flush();
  h.nodes(
    node => node.type === "IconButton" && node.props.ariaLabel === "Fill screen 1 with the picture",
  )[0].props.onClick();
  await h.flush();
  h.button("Finish editing screens").props.onClick();
  await h.flush();
  assert.equal(pointer("onPointerDown", 100, 50, 0).defaultPrevented, false, "a left press is not a pan");
  pointer("onPointerUp", 100, 50, 0);

  // The picture follows the pointer: dragging down shows more of its top, and its edges stop it.
  pointer("onPointerDown", 100, 50);
  pointer("onPointerMove", 100, 75);
  await h.flush();
  assert.equal(crop(), "50% 25%");
  assert.match(cell().props.className, /ms-panning/);
  pointer("onPointerMove", 100, 500);
  await h.flush();
  assert.equal(crop(), "50% 0%");
  pointer("onPointerUp", 100, 75);
  await h.flush();
  assert.equal(crop(), "50% 25%");
  assert.doesNotMatch(cell().props.className, /ms-panning/);
  h.window.emit("pagehide");
  assert.deepEqual(JSON.parse(h.localStorage.get("multiscreen.session")).panes[0].view, {
    fill: true,
    crop: { itemId: "a", x: 50, y: 25 },
  });

  // A cancelled drag returns to where it started; a middle click shows the centre again.
  pointer("onPointerDown", 100, 50);
  pointer("onPointerMove", 100, 10);
  await h.flush();
  pointer("onPointerCancel", 100, 10);
  await h.flush();
  assert.equal(crop(), "50% 25%");
  pointer("onPointerDown", 100, 50);
  pointer("onPointerUp", 101, 51);
  await h.flush();
  assert.equal(crop(), undefined);

  // The crop belongs to its video and returns with it.
  await drag(0, -25);
  assert.equal(crop(), "50% 75%");
  h.nodes(node => node.type === "native-player")[0].props.onNext();
  await h.flush();
  assert.equal(crop(), undefined);
  h.nodes(node => node.type === "native-player")[0].props.onPrevious();
  await h.flush();
  assert.equal(crop(), "50% 75%");

  // The wheel zooms a cropped picture toward the pointer; quick notches each count before a render.
  pointer("onPointerDown", 50, 50);
  pointer("onPointerUp", 50, 50);
  await h.flush();
  const screen = h.screens.get(0);
  Object.assign(video, { clientWidth: 100, clientHeight: 100 });
  Object.assign(screen, { video, bounds: { left: 0, top: 0, width: 100, height: 100 } });
  const wheel = (deltaY, extra = {}) => {
    const event = {
      deltaY,
      deltaMode: 0,
      clientX: 25,
      clientY: 75,
      ctrlKey: false,
      target: { closest: () => null },
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true;
      },
      ...extra,
    };
    screen.emit("wheel", event);
    return event;
  };
  const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, message);
  const zoom = () => cell().props.style["--ms-zoom"];
  const position = () =>
    crop()
      .match(/[\d.]+/g)
      .map(Number);
  assert.equal(wheel(-100).defaultPrevented, true);
  wheel(-100);
  await h.flush();
  close(Number(zoom()), Math.exp(0.3), "two notches zoom twice");
  const [x, y] = position();
  close(x, 25, "the point under the pointer stays");
  close(y, 75);
  close(parseFloat(cell().props.style["--ms-zoom-x"]), 25 * (Math.exp(0.3) - 1), "the zoom centres on the crop");
  h.window.emit("pagehide");
  close(JSON.parse(h.localStorage.get("multiscreen.session")).panes[0].view.crop.zoom, Math.exp(0.3));

  // The player's own controls and Ctrl+wheel keep the browser's wheel.
  assert.equal(wheel(-100, { target: { closest: () => ({}) } }).defaultPrevented, false);
  assert.equal(wheel(-100, { ctrlKey: true }).defaultPrevented, false);
  await h.flush();
  close(Number(zoom()), Math.exp(0.3));

  // Without Fill the picture shows whole: the zoom waits, and the wheel scrolls as usual.
  const toggleFill = async () => {
    activate(h, "Edit screens");
    await h.flush();
    h.button("Fill screen 1 with the picture").props.onClick();
    await h.flush();
    h.button("Finish editing screens").props.onClick();
    await h.flush();
  };
  await toggleFill();
  assert.equal(zoom(), undefined);
  assert.equal(wheel(-100).defaultPrevented, false);
  await toggleFill();
  close(Number(zoom()), Math.exp(0.3), "the zoom returns with Fill");

  // Zooming out stops at the whole cropped picture; a wheel counting lines zooms a notch per event.
  wheel(1000);
  await h.flush();
  assert.equal(zoom(), undefined);
  assert.equal(crop(), "50% 50%");
  wheel(-3, { deltaMode: 1 });
  await h.flush();
  close(Number(zoom()), Math.exp(0.15));
  await pressKeys(h, "z");
  close(Number(zoom()), Math.exp(0.3), "notches of one turn of the wheel are one step for Ctrl+Z");
  await pressKeys(h, "y");
  close(Number(zoom()), Math.exp(0.15));
  pointer("onPointerDown", 50, 50);
  pointer("onPointerUp", 50, 50);
  await h.flush();
  assert.equal(crop(), undefined, "a middle click shows the whole centre again");
  await h.unmount();
  assert.equal(screen.handlers.get("wheel").size, 0);
}
/** Ctrl+Z takes back moves, resizes, closes, reopens and picture changes; Ctrl+Y or Ctrl+Shift+Z redoes them. */
async function undoScreenChanges() {
  const { text } = require("./ui_harness");
  const scenes = ["a", "b", "c", "d", "e", "f", "g"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const h = await start({ scenes, settings });
  const players = () => h.nodes(node => node.type === "native-player");
  const playing = () => players().map(node => node.props.scene.id);
  const cells = () => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const boxes = () => cells().map(node => ({ ...node.props.style }));
  const flipped = () => /ms-flip-x/.test(cells()[0].props.className);
  const label = () => text(h.nodes(node => node.props.className === "ms-grid-size")[0]);
  const press = async name => {
    activate(h, name);
    await h.flush();
  };
  const topDivider = () =>
    h.nodes(
      node =>
        /^ms-divider\b/.test(node.props.className ?? "") &&
        node.props.className.endsWith("vertical") &&
        node.props.style.top === 0,
    )[0];
  const resize = async (from, to) => {
    const pointer = dividerPointer(topDivider, from, 225);
    pointer("onPointerMove", to, 225);
    pointer("onPointerUp", to, 225);
    await h.flush();
  };
  const undo = () => pressKeys(h, "z");
  const redo = () => pressKeys(h, "y");
  const layoutOf = () => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session")).layout;
  };

  await press("Edit screens");
  const preset = boxes();
  assert.equal((await undo()).defaultPrevented, true, "with nothing to undo the grid still keeps the key");
  assert.deepEqual(boxes(), preset);

  // A swap goes back and forth.
  await press("Move screen 1");
  await press("Swap with screen 3");
  const swapped = boxes();
  assert.notDeepEqual(swapped, preset);
  await undo();
  assert.deepEqual(boxes(), preset, "Ctrl+Z puts the screens back");
  await redo();
  assert.deepEqual(boxes(), swapped, "Ctrl+Y moves them again");
  await pressKeys(h, "z", { shiftKey: true });
  assert.deepEqual(boxes(), swapped, "nothing is left to redo");
  await undo();
  assert.deepEqual(boxes(), preset);

  // Each drag of a divider is a step of its own, and the session saves what Ctrl+Z gives back.
  await resize(800, 837);
  const first = boxes();
  await resize(837, 1100);
  assert.equal(label(), "Custom");
  const resized = boxes();
  assert.notDeepEqual(resized, first);
  await undo();
  assert.deepEqual(boxes(), first, "Ctrl+Z takes back the last drag only");
  await undo();
  assert.deepEqual(boxes(), preset);
  assert.equal(label(), "2 × 2");
  assert.equal(layoutOf(), undefined);
  await redo();
  await redo();
  assert.deepEqual(boxes(), resized);
  assert.ok(layoutOf());

  // A double-click gives the two screens beside a divider the same width, as one step.
  const halve = async () => {
    topDivider().props.onDoubleClick();
    await h.flush();
  };
  await halve();
  assert.deepEqual(
    boxes().map(box => box.width),
    [800, 800, 800, 800],
  );
  await undo();
  assert.deepEqual(boxes(), resized);
  await halve();
  await halve();
  await undo();
  assert.deepEqual(boxes(), resized, "a double-click on equal screens is no step");
  // A hand that slips between the presses drags nothing, though an eighth is near enough to catch the line.
  await resize(1100, 1186);
  const near = boxes();
  await resize(1186, 1189);
  assert.deepEqual(boxes(), near);
  await undo();
  assert.deepEqual(boxes(), resized, "nor is it a step");

  // Returning to the preset from the grid picker is a step too.
  h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""))[7].props.onClick();
  await h.flush();
  assert.equal(label(), "2 × 2");
  await undo();
  assert.deepEqual(boxes(), resized, "Ctrl+Z returns to the custom grid");
  await undo();
  assert.deepEqual(boxes(), first);
  await undo();
  assert.deepEqual(boxes(), preset);

  // A closed screen opens again with its video, and one opened again closes.
  const before = playing();
  await press("Close screen 2");
  assert.equal(players().length, 3);
  await undo();
  assert.deepEqual(playing(), before, "Ctrl+Z opens the closed screen with its video");
  await redo();
  assert.equal(players().length, 3);
  await press("Add a screen");
  assert.equal(players().length, 4);
  await undo();
  assert.equal(players().length, 3, "Ctrl+Z closes a screen opened again");
  await undo();
  assert.deepEqual(playing(), before);

  // A screen's picture goes back too. Text fields keep their own undo.
  await press("Flip screen 1 horizontally");
  assert.equal(flipped(), true);
  const typed = await pressKeys(h, "z", { target: { closest: selector => (selector.includes("input") ? {} : null) } });
  assert.equal(typed.defaultPrevented, false);
  assert.equal(flipped(), true, "a key pressed in a text field undoes nothing here");
  await undo();
  assert.equal(flipped(), false);
  await pressKeys(h, "z", { shiftKey: true });
  assert.equal(flipped(), true, "Ctrl+Shift+Z redoes too");
  await undo();
  await press("Move screen 1");
  await press("Swap with screen 2");
  await redo();
  assert.equal(flipped(), false, "a new change drops what could be redone");

  // A flip of a video the screen no longer plays changes nothing on show, so Ctrl+Z passes it.
  const moved = boxes();
  await press("Flip screen 1 horizontally");
  const anyFlipped = () => cells().some(node => /ms-flip-x/.test(node.props.className));
  players()[cells().findIndex(node => /ms-flip-x/.test(node.props.className))].props.onNext();
  await h.flush();
  assert.equal(anyFlipped(), false);
  await undo();
  assert.deepEqual(boxes(), preset, "the swap before the flip is undone at once");
  await redo();
  assert.deepEqual(boxes(), moved);

  // + growing the grid is one step: Ctrl+Z shrinks it back without dealing again, and Ctrl+Y grows it again.
  const four = playing();
  await press("Add a screen");
  assert.equal(players().length, 5);
  assert.deepEqual(playing().slice(0, 4), four);
  const fifth = playing()[4];
  await undo();
  assert.equal(players().length, 4, "Ctrl+Z shrinks a grid + grew");
  assert.deepEqual(playing(), four, "the playing screens go on");
  assert.deepEqual(boxes(), moved);
  const shrunk = h.saved.at(-1).settings;
  assert.deepEqual([shrunk.rows, shrunk.columns], [2, 2], "the smaller grid is saved again");
  await redo();
  assert.equal(players().length, 5);
  assert.equal(playing()[4], fifth, "Ctrl+Y opens the screen again with its video");
  await undo();
  await undo();
  assert.deepEqual(boxes(), preset, "the changes before it are still there");
  await redo();
  await redo();
  assert.equal(players().length, 5);

  // A grid chosen in the menu starts over.
  h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""))[2 * 6 + 2].props.onClick();
  await h.flush();
  h.nodes(node => node.type === "Button" && text(node) === "Change grid")[0].props.onClick();
  await h.flush();
  assert.equal(players().length, 9);
  const chosen = boxes();
  await undo();
  assert.equal(players().length, 9, "Ctrl+Z does not undo a grid chosen in the menu");
  assert.deepEqual(boxes(), chosen);
  await h.unmount();
  assert.equal(h.window.handlers.get("keydown")?.size ?? 0, 0);
}
/** In edit mode a click on a picture or on empty space finishes editing; clicks on controls and tools do not. */
async function editingClickAway() {
  const scenes = ["a", "b"].map(id => ({ id, title: id, paths: { stream: "/" + id }, files: [{ duration: 10 }] }));
  const h = await start({ scenes, settings: { rows: 1, columns: 2, sceneOrder: "list" } });
  const editing = () => menuChecked(h, "edit");
  const listening = () => h.document.handlers.get("click")?.size ?? 0;
  const open = async () => {
    activate(h, "Edit screens");
    await h.flush();
    assert.equal(editing(), true);
  };
  // Where the press starts decides; the click that follows is the one held back.
  const press = (target, button = 0) => h.document.emit("pointerdown", { button, target });
  const click = async target => {
    const stopped = [];
    h.document.emit("click", {
      target,
      stopPropagation: () => stopped.push("stop"),
      preventDefault: () => stopped.push("prevent"),
    });
    await h.flush();
    return stopped;
  };
  const control = { closest: selector => (selector.includes("button") ? {} : null) };
  const picture = { closest: () => null };

  assert.equal(listening(), 0, "outside edit mode a click is left alone");
  await open();
  press(control);
  assert.deepEqual(await click(control), [], "a click on an edit tool or another control keeps editing");
  assert.equal(editing(), true);
  press(picture, 1);
  assert.deepEqual(await click(picture), [], "a middle press, which pans the picture, keeps editing");
  press(control);
  assert.deepEqual(await click(picture), [], "a drag that starts on a divider and ends on a picture keeps editing");
  assert.equal(editing(), true);
  press(picture);
  assert.deepEqual(await click(picture), ["stop", "prevent"], "a click on a picture only finishes editing");
  assert.equal(editing(), false);
  assert.equal(listening(), 0, "the listener leaves with edit mode");
  await h.unmount();
}

async function gridPickerAndSwap() {
  const { text } = require("./ui_harness");
  const scenes = ["a", "b", "c", "d", "e", "f", "g", "h"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 10 }],
  }));
  // Grid places, swapped by CSS order; fitVideos() covers the packed layout.
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const places = h => cells(h).map(node => node.props.style.order);
  const button = (h, label) => h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === label)[0];
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const squares = h => h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""));
  const square = (h, columns, rows) => squares(h)[(rows - 1) * 6 + columns - 1];
  const lit = h => squares(h).filter(node => node.props.className.includes("ms-grid-square-on")).length;
  const dialog = h => h.nodes(node => node.type === "Dialog")[0];
  const choose = async (h, label) => {
    h.nodes(node => node.type === "Button" && text(node) === label)[0].props.onClick();
    await h.flush();
  };
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const h = await start({ scenes, settings });

  // The Grid submenu holds the squares outside edit mode too and names the current grid.
  assert.equal(squares(h).length, 36);
  assert.match(JSON.stringify(menuItem(h, "grid").label), /2 × 1/);
  assert.deepEqual([...menuItem(h, "grid").items.map(item => item.key)], ["sizes"], "Grid opens only the squares");
  await press(h, "Edit screens");
  assert.equal(lit(h), 2);
  assert.equal(square(h, 2, 1).props["aria-pressed"], true);
  assert.equal(square(h, 1, 1).props["aria-label"], "1 × 1: 1 screen");
  assert.equal(square(h, 3, 2).props["aria-label"], "3 × 2: 6 screens");
  square(h, 3, 2).props.onPointerEnter();
  await h.flush();
  assert.equal(lit(h), 6, "the squares under the pointer preview a grid");
  assert.equal(text(h.nodes(node => node.props.className === "ms-grid-size")[0]), "3 × 2");

  // The current grid asks nothing; another one asks first and a refusal changes nothing. A pick closes the menu.
  square(h, 2, 1).props.onClick();
  await h.flush();
  assert.equal(dialog(h), undefined);
  assert.deepEqual([...h.menuCloses], ["Menu"]);
  square(h, 3, 2).props.onClick();
  await h.flush();
  assert.equal(dialog(h).props.ariaLabel, "Change the grid");
  assert.match(text(dialog(h)), /Change the grid to 3 × 2\?.*All 6 screens restart/);
  await choose(h, "Cancel");
  assert.equal(dialog(h), undefined);
  assert.equal(players(h).length, 2);
  assert.equal(h.saved.length, 0);

  // A press dragged to another square chooses it; confirming saves the grid and deals every screen again.
  square(h, 1, 1).props.onPointerDown({ pointerId: 1, currentTarget: { hasPointerCapture: () => false } });
  square(h, 2, 2).props.onPointerUp();
  await h.flush();
  assert.match(text(dialog(h)), /Change the grid to 2 × 2\?/);
  await choose(h, "Change grid");
  await h.flush();
  assert.equal(dialog(h), undefined);
  assert.equal(players(h).length, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(h.saved.at(-1))), {
    id: "multiscreen",
    settings: { ...settings, rows: 2, columns: 2 },
  });
  assert.equal(square(h, 2, 2).props["aria-pressed"], true);
  assert.match(JSON.stringify(menuItem(h, "grid").label), /2 × 2/);
  assert.equal(menuChecked(h, "edit"), true, "edit mode stays on with the new grid");
  assert.deepEqual(places(h), [0, 1, 2, 3]);

  // Two clicks swap two screens. Each keeps its player; only its place and its screen number change.
  const before = playing(h);
  const video = pane(h, 0).video;
  await press(h, "Move screen 1");
  assert.equal(button(h, "Cancel moving screen 1").props.pressed, true);
  assert.match(cells(h)[0].props.className, /ms-swap-source/);
  await press(h, "Swap with screen 3");
  assert.deepEqual(places(h), [2, 1, 0, 3]);
  assert.deepEqual(playing(h), before);
  assert.equal(pane(h, 0).video, video, "a moved screen keeps its player");
  assert.equal(video.pauseCount, 0, "and keeps playing");
  assert.equal(cells(h)[0].props.className, "ms-cell");
  await press(h, "Flip screen 3 horizontally");
  assert.equal(cells(h)[0].props.className, "ms-cell ms-flip-x", "controls are numbered by place");

  // Picking a screen up again puts it down.
  await press(h, "Move screen 2");
  await press(h, "Cancel moving screen 2");
  assert.deepEqual(places(h), [2, 1, 0, 3]);

  // A centre drop swaps; the release click picks nothing up.
  let move = movePointer(h, 3, { x: 1200, y: 675 });
  move.to({ x: 1202, y: 678 });
  await h.flush();
  assert.equal(
    cells(h).some(node => /ms-swap/.test(node.props.className)),
    false,
    "a short press lifts nothing",
  );
  const target = { left: 800, top: 0, width: 800, height: 450 };
  move.to({ x: 1200, y: 225 }, 1, target);
  await h.flush();
  assert.match(cells(h)[3].props.className, /ms-swap-source/);
  assert.ok(dropTarget(h, 1, "center").props["data-ms-drop-active"] !== undefined);
  assert.equal(dropStatus(h), "Swap screens 4 and 2");
  assert.deepEqual({ ...dropPreview(h).props.style }, target);
  assert.equal(h.nodes(node => node.props.className === "ms-drop-preview").length, 2, "both swapped panes are shown");
  assert.deepEqual(places(h), [2, 1, 0, 3], "no player moves during a preview");
  move.release();
  await h.flush();
  assert.equal(dropPreview(h), undefined);
  assert.deepEqual(places(h), [2, 3, 0, 1]);
  button(h, "Move screen 2").props.onClick();
  await h.flush();
  assert.equal(
    cells(h).some(node => /ms-swap/.test(node.props.className)),
    false,
  );
  await h.tick();

  // A release near the window edge but away from the Grid targets cancels even after a swap preview.
  move = movePointer(h, 3, { x: 1200, y: 225 });
  move.to({ x: 1200, y: 675 }, 1, { left: 800, top: 450, width: 800, height: 450 });
  await h.flush();
  assert.match(cells(h)[3].props.className, /ms-swap-source/);
  assert.ok(dropTarget(h, "grid", "top"));
  assert.ok(dropPreview(h));
  move.release({ x: 1500, y: 5 });
  await h.flush();
  assert.equal(dropPreview(h), undefined);
  assert.deepEqual(places(h), [2, 3, 0, 1]);
  await h.tick();

  // Leaving edit mode drops a screen that was picked up.
  await press(h, "Move screen 1");
  await press(h, "Finish editing screens");
  assert.equal(
    cells(h).some(node => /ms-swap/.test(node.props.className)),
    false,
  );
  assert.equal(menuChecked(h, "edit"), false);

  // The saved session returns every screen to its place.
  h.window.emit("pagehide");
  assert.deepEqual(JSON.parse(h.localStorage.get("multiscreen.session")).order, [2, 3, 0, 1]);
  const reopened = await start({
    scenes,
    settings: { ...settings, rows: 2, columns: 2 },
    localStorage: new Map(h.localStorage),
  });
  assert.deepEqual(places(reopened), [2, 3, 0, 1]);
  assert.deepEqual(playing(reopened), playing(h));
  await h.unmount();
  await reopened.unmount();
}
async function fitVideos() {
  const { requireSource } = require("./plugin_paths");
  const { fitLayout } = requireSource("DirtyMultiscreen", "src/domain/layout.ts");
  const scenes = [16 / 9, 9 / 16, 4 / 3, 1, 2.4, 9 / 16].map((aspect, index) => ({
    id: String(index),
    title: "Shape " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100, width: aspect * 900, height: 900 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false };
  // Screens fit their videos unless the setting says otherwise.
  const fresh = await start({ scenes, settings });
  assert.equal(fresh.nodes(node => node.props.className === "ms-grid ms-native-grid ms-fit").length, 1);
  await fresh.unmount();
  const h = await start({ scenes, settings: { ...settings, fitVideos: false } });
  const players = h => h.nodes(node => node.type === "native-player");
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const rectangles = h => JSON.parse(JSON.stringify(cells(h).map(node => node.props.style)));
  const fit = h => menuItem(h, "fit");
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const toggle = async h => {
    fit(h).onSelect();
    await h.flush();
  };
  const alive = () => [...h.media.values()].filter(pair => pair.video.isConnected);
  const verify = (order = [0, 1, 2, 3]) => {
    const aspects = [];
    players(h).forEach((player, index) => {
      const file = player.props.scene.files[0];
      aspects[order[index]] = file.width / file.height;
    });
    const expected = fitLayout(aspects, h.window.innerWidth, h.window.innerHeight);
    assert.deepEqual(
      rectangles(h),
      order.map(place => expected[place]),
    );
  };
  assert.equal(fitOn(h), false, "Fit videos sits in the menu, outside edit mode too");
  await press(h, "Edit screens");
  await press(h, "Fill screen 1 with the picture");
  assert.equal(fitMixed(h), true, "Fit videos is mixed while some screens fill on their own");
  const original = alive();
  original.forEach((pair, index) => {
    pair.video.currentTime = 20 + index;
  });
  const queries = h.calls.length;
  await toggle(h);
  assert.equal(h.saved.at(-1).settings.fitVideos, true);
  assert.equal(fitOn(h), true);
  assert.equal(h.calls.length, queries, "fit toggles perform no GraphQL query");
  assert.deepEqual(alive(), original, "all native player and video objects survive");
  assert.deepEqual(
    alive().map(pair => pair.video.currentTime),
    [20, 21, 22, 23],
    "no seeking",
  );
  assert.deepEqual(
    [1, 2].map(screen => h.button(`Fill screen ${screen} with the picture`).props.pressed),
    [true, true],
    "Fit videos fills every screen",
  );
  await press(h, "Fill screen 2 with the picture");
  assert.equal(fitMixed(h), true, "a screen showing its whole picture makes Fit videos mixed");
  await toggle(h);
  assert.equal(h.saved.at(-1).settings.fitVideos, true, "choosing a mixed Fit videos fills every screen");
  assert.equal(fitOn(h), true);
  assert.equal(h.button("Fill screen 2 with the picture").props.pressed, true);
  verify();
  const beforeNext = rectangles(h);
  players(h)[0].props.onNext();
  await h.flush();
  assert.notDeepEqual(rectangles(h), beforeNext, "another shape resizes the screens");
  const beforeSwap = alive();
  const beforeSwapRects = rectangles(h);
  await press(h, "Move screen 1");
  await press(h, "Swap with screen 2");
  assert.deepEqual(alive(), beforeSwap, "swapping a fitted screen preserves every player");
  assert.notDeepEqual(rectangles(h), beforeSwapRects);
  verify([1, 0, 2, 3]);
  await h.resize(733, 1101);
  verify([1, 0, 2, 3]);
  assert.deepEqual(alive(), beforeSwap, "resizing preserves players");
  h.window.emit("pagehide");
  const stored = new Map(h.localStorage);
  const reopened = await start({
    scenes,
    settings: h.saved.at(-1).settings,
    localStorage: stored,
    width: 733,
    height: 1101,
  });
  assert.deepEqual(rectangles(reopened), rectangles(h), "session restore preserves layout and places");
  assert.deepEqual(
    players(reopened).map(node => node.props.scene.id),
    players(h).map(node => node.props.scene.id),
  );
  await toggle(h);
  assert.equal(h.saved.at(-1).settings.fitVideos, false);
  assert.deepEqual(rectangles(h), [{ order: 1 }, { order: 0 }, { order: 2 }, { order: 3 }]);
  assert.deepEqual(
    [1, 2, 3, 4].map(screen => h.button(`Fill screen ${screen} with the picture`).props.pressed),
    [false, false, false, false],
    "choosing Fit videos when on stops every screen filling",
  );
  assert.equal(h.calls.length, queries);
  assert.deepEqual(alive(), beforeSwap);
  await toggle(h);
  const metadataVideo = alive()[0].video;
  const beforeMetadata = rectangles(h);
  metadataVideo.videoWidth = 450;
  metadataVideo.videoHeight = 1600;
  h.grid.emit("loadedmetadata", { target: metadataVideo });
  await h.flush();
  assert.notDeepEqual(rectangles(h), beforeMetadata, "native dimensions override stored sizes");
  const measured = rectangles(h);
  metadataVideo.videoWidth = 0;
  h.grid.emit("resize", { target: metadataVideo });
  await h.flush();
  assert.deepEqual(rectangles(h), measured, "empty native metadata never replaces a known size");
  metadataVideo.videoWidth = 1600;
  metadataVideo.videoHeight = 900;
  h.grid.emit("resize", { target: metadataVideo });
  await h.flush();
  assert.notDeepEqual(rectangles(h), measured, "native source size changes reflow");
  assert.deepEqual(alive(), beforeSwap);
  await h.unmount();
  await reopened.unmount();
  assert.equal(h.window.handlers.get("resize").size, 0, "resize listener is cleaned up");
  assert.equal(h.grid.handlers.get("loadedmetadata").size, 0);
  assert.equal(h.grid.handlers.get("resize").size, 0);

  const failed = await start({ scenes, settings: { ...settings, fitVideos: false }, saveFails: true });
  await press(failed, "Edit screens");
  const count = failed.calls.length;
  await toggle(failed);
  assert.equal(fitOn(failed), true);
  assert.match(failed.notices.at(-1).message, /Could not save the layout/);
  assert.equal(failed.calls.length, count);
  await failed.unmount();
}
/** Another scene's shape resizes fitted screens in their places; only a clearly better fit moves them. */
async function fittedPlaces() {
  const { requireSource } = require("./plugin_paths");
  const { fitLayout } = requireSource("DirtyMultiscreen", "src/domain/layout.ts");
  const scenes = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    title: "Place " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100, width: index < 6 ? 1600 : 1200, height: 900 }],
  }));
  const h = await start({
    scenes,
    settings: { rows: 2, columns: 3, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: true },
    width: 1920,
    height: 1080,
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const boxes = () =>
    JSON.parse(
      JSON.stringify(h.nodes(node => /^ms-cell\b/.test(node.props.className ?? "")).map(node => node.props.style)),
    );
  const shapes = () =>
    players()
      .map(node => node.props.scene.files[0])
      .map(file => file.width / file.height);
  const rowOf = box => Math.round(box.top / 540);
  // Screens A to F fill two rows of three.
  const before = boxes();
  assert.deepEqual(before, fitLayout(shapes(), 1920, 1080));
  assert.deepEqual(before.map(rowOf), [0, 0, 0, 1, 1, 1]);

  const wide = shapes();
  for (let tries = 0; tries < 12 && shapes()[4] === wide[4]; tries++) {
    players()[4].props.onNext();
    await h.flush();
  }
  assert.deepEqual(shapes(), [...wide.slice(0, 4), 4 / 3, wide[5]], "only screen E changed its shape");
  assert.notDeepEqual(fitLayout(shapes(), 1920, 1080).map(rowOf), before.map(rowOf), "the best fit would move screens");
  const after = boxes();
  const columns = list => list.slice(0, 3).map(box => [box.left, box.width]);
  assert.deepEqual(columns(after), columns(before), "the other row keeps its columns");
  assert.deepEqual(after.map(rowOf), before.map(rowOf), "every screen keeps its row");
  assert.ok(after[3].left < after[4].left && after[4].left < after[5].left, "and its place in the row");
  assert.ok(after[4].width < before[4].width, "E narrows to its picture");

  // Another window size arranges the screens afresh.
  await h.resize(1920, 1081);
  assert.deepEqual(boxes(), fitLayout(shapes(), 1920, 1081));

  // So does a clearly better fit: very wide pictures suit fewer screens in a row.
  const videos = [...h.media.values()].filter(pair => pair.video.isConnected).map(pair => pair.video);
  for (const video of videos) {
    video.videoWidth = 3600;
    video.videoHeight = 900;
    h.grid.emit("loadedmetadata", { target: video });
  }
  await h.flush();
  assert.deepEqual(boxes(), fitLayout(Array(6).fill(4), 1920, 1081));
  await h.unmount();
}
/** The video on show stays until the next one can play from its start. */
async function heldVideos() {
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100, width: 1600, height: 900 }],
    performers: id > "a" ? [{ id: "p", name: "P" }] : [],
  }));
  const settings = {
    rows: 1,
    columns: 1,
    sceneOrder: "list",
    randomStart: false,
    loopScenes: false,
    startMuted: false,
  };
  const open = async (options = {}) => {
    const player = { scenes, settings, ...options };
    const h = await start(player);
    // From here on, new videos have nothing to show until ready() says so.
    player.readyState = 0;
    return h;
  };
  const sceneIds = h => h.nodes(node => node.type === "native-player").map(node => node.props.scene.id);
  const press = async (h, name, index = 0) => {
    h.nodes(node => node.type === "native-player")[index].props[name]();
    await h.flush();
  };
  const ready = async (h, pair) => {
    pair.video.readyState = 4;
    pair.player.readyState = () => 4;
    pair.player.emit("canplay");
    await h.flush();
  };
  const spinner = h => h.nodes(node => node.props.className === "ms-next-loading").length;
  const tiles = h => h.nodes(node => node.props.className?.startsWith("ms-native-tile"));
  /** The scene the screen's buttons are for, and how many portraits they show. */
  const buttons = h => [
    h.nodes(node => /^Open scene page for/.test(node.props["aria-label"] ?? ""))[0].props.to,
    h.nodes(node => node.type === "Button" && /^Next scene featuring/.test(node.props.ariaLabel)).length,
  ];
  /** Whether Next and Previous are off, always together. */
  const skipsOff = h => {
    const [previous, next] = h.playersOf(0)[0].skipButtons.map(button => button["aria-disabled"]);
    assert.equal(previous, next);
    return next === "true";
  };

  // The very first video has not loaded yet, and its performer's button is pressed.
  const early = await start({ scenes: scenes.slice(1), settings, readyState: 0 });
  assert.equal(buttons(early)[0], "/scenes/b");
  early.nodes(node => node.type === "Button" && /^Next scene featuring/.test(node.props.ariaLabel))[0].props.onClick();
  await early.flush();
  assert.deepEqual(sceneIds(early), ["b", "c"]);
  assert.equal(buttons(early)[0], "/scenes/b", "the buttons stay with the first video while it is on show");
  await early.unmount();

  const h = await open();
  const [first] = h.playersOf(0);
  assert.equal(skipsOff(h), false);
  first.player.volume(0.4);
  await press(h, "onNext");
  assert.deepEqual(sceneIds(h), ["a", "b"], "the old video stays, first, while the next one loads behind it");
  assert.deepEqual(buttons(h), ["/scenes/a", 0], "the buttons stay with the video on show");
  let [shown, waiting] = h.playersOf(0);
  assert.equal(shown, first);
  assert.equal(first.player.isDisposed(), false);
  assert.equal(spinner(h), 1);
  assert.deepEqual(
    tiles(h).map(node => [node.props.className, node.props.inert]),
    [
      ["ms-native-tile", undefined],
      ["ms-native-tile ms-next-video", ""],
    ],
    "the unseen video takes neither pointer nor keyboard",
  );
  assert.equal(waiting.player.muted(), true, "an unseen video is silent");
  assert.equal(first.player.muted(), false);
  // The saved session is already on the next video, so the old one no longer reports its time.
  first.video.currentTime = 55;
  first.player.emit("timeupdate");
  first.player.volume(0.6);
  // The old one's end does not skip the video that is loading.
  await press(h, "onComplete");
  assert.deepEqual(sceneIds(h), ["a", "b"]);
  // A canplay before the seek has finished is too early.
  waiting.player.readyState = () => 4;
  const seekTo = waiting.player.currentTime;
  waiting.player.currentTime = function (value) {
    if (value !== undefined) waiting.video.seeking = true;
    return seekTo.call(this, value);
  };
  waiting.player.emit("canplay");
  await h.flush();
  assert.deepEqual(sceneIds(h), ["a", "b"], "the video is not shown before it is at its start");
  waiting.video.seeking = false;
  waiting.player.emit("seeked");
  await h.flush();
  assert.deepEqual(sceneIds(h), ["b"]);
  assert.deepEqual(buttons(h), ["/scenes/b", 1], "and change with it");
  assert.equal(h.playersOf(0)[0], waiting, "the loaded player itself is shown");
  assert.equal(first.player.isDisposed(), true);
  assert.equal(waiting.player.muted(), false);
  assert.equal(waiting.player.volume(), 0.6, "a volume change made while it loaded applies to it");
  assert.equal(spinner(h), 0);
  assert.equal(tiles(h)[0].props.className, "ms-native-tile");
  h.window.emit("pagehide");
  const session = [...h.localStorage.values()].join();
  assert.ok(session.includes('"itemId":"b"'));
  assert.ok(!session.includes('"time":55'), "the old video's time is not saved as the next one's");

  // Next and Previous are off while a video loads, so the video on show keeps waiting for that one.
  assert.equal(skipsOff(h), false);
  await press(h, "onNext");
  assert.equal(skipsOff(h), true);
  const skipped = h.playersOf(0)[1];
  for (const name of ["onNext", "onPrevious"]) {
    await press(h, name);
    assert.deepEqual(sceneIds(h), ["b", "c"], name);
    assert.equal(h.playersOf(0)[1], skipped);
  }
  // A performer button still moves on, past the video that loads, and a late answer from that one changes nothing.
  h.nodes(node => node.type === "Button" && /^Next scene featuring P /.test(node.props.ariaLabel))[0].props.onClick();
  await h.flush();
  assert.deepEqual(sceneIds(h), ["b", "d"]);
  assert.equal(skipped.player.isDisposed(), true);
  await ready(h, skipped);
  assert.deepEqual(sceneIds(h), ["b", "d"]);
  assert.equal(skipsOff(h), true);
  await ready(h, h.playersOf(0)[1]);
  assert.deepEqual(sceneIds(h), ["d"]);
  assert.equal(skipsOff(h), false);
  // They are off after Previous too.
  for (const [loading, back] of [
    [["d", "c"], "c"],
    [["c", "b"], "b"],
  ]) {
    await press(h, "onPrevious");
    assert.equal(skipsOff(h), true);
    await press(h, "onPrevious");
    await press(h, "onNext");
    assert.deepEqual(sceneIds(h), loading);
    await ready(h, h.playersOf(0)[1]);
    assert.deepEqual(sceneIds(h), [back]);
    assert.equal(skipsOff(h), false);
  }
  // A video that never starts shows itself, with the player's own message, after five seconds.
  await press(h, "onNext");
  await h.advanceTime(4999);
  assert.deepEqual(sceneIds(h), ["b", "c"]);
  await h.advanceTime(1);
  assert.deepEqual(sceneIds(h), ["c"]);
  assert.equal(skipsOff(h), false, "a video that never starts can be skipped");
  await press(h, "onNext");
  assert.deepEqual(sceneIds(h), ["c", "d"]);
  await h.unmount();
  assert.equal(h.timers.size, 0, "leaving while a video loads clears its timer");
  assert.ok([...h.media.values()].every(pair => pair.player.isDisposed()));
  assert.deepEqual(h.errors, []);

  // The wait is a setting, and 0 changes videos at once.
  const patient = await open({ settings: { ...settings, nextVideoWait: 20 } });
  await press(patient, "onNext");
  await patient.advanceTime(19999);
  assert.deepEqual(sceneIds(patient), ["a", "b"]);
  await patient.advanceTime(1);
  assert.deepEqual(sceneIds(patient), ["b"]);
  await patient.unmount();
  const hasty = await open({ settings: { ...settings, nextVideoWait: 0 } });
  await press(hasty, "onNext");
  assert.deepEqual(sceneIds(hasty), ["b"]);
  assert.equal(skipsOff(hasty), true, "the buttons still wait for the video");
  await hasty.advanceTime(5000);
  assert.equal(skipsOff(hasty), false);
  await hasty.unmount();

  // The picture options belong to the video on show until it leaves.
  const turned = await open();
  activate(turned, "Edit screens");
  await turned.flush();
  const rotate = () => turned.nodes(node => node.type === "IconButton" && /^Rotate/.test(node.props.ariaLabel))[0];
  rotate().props.onClick({ currentTarget: {}, stopPropagation() {} });
  await turned.flush();
  const cell = () => turned.nodes(node => /^ms-cell\b/.test(node.props.className || ""))[0].props.className;
  assert.match(cell(), /ms-rotate-90/);
  await press(turned, "onNext");
  assert.match(cell(), /ms-rotate-90/, "the old video keeps its rotation while it is on show");
  await ready(turned, turned.playersOf(0)[1]);
  assert.doesNotMatch(cell(), /ms-rotate-90/);
  await turned.unmount();

  // TV mode gives the next video its whole time once it is on show.
  const tv = await open({ settings: { ...settings, tvMode: true, tvModeDuration: 10 } });
  await tv.advanceTime(11000);
  assert.deepEqual(sceneIds(tv), ["a", "b"]);
  await tv.advanceTime(4000);
  assert.deepEqual(sceneIds(tv), ["a", "b"], "neither video counts while the next one loads");
  await ready(tv, tv.playersOf(0)[1]);
  assert.deepEqual(sceneIds(tv), ["b"]);
  await tv.advanceTime(8000);
  assert.deepEqual(sceneIds(tv), ["b"]);
  await tv.advanceTime(3001);
  assert.deepEqual(sceneIds(tv), ["b", "c"]);
  await tv.unmount();

  // Over plain HTTP a second video could take the last connection, so there the next one replaces its video at once.
  for (const [protocol, held] of [
    ["http/1.1", false],
    ["", false],
    ["h2", true],
    ["h3", true],
  ]) {
    const grid = await open({ protocol });
    await press(grid, "onNext");
    assert.equal(grid.playersOf(0).length, held ? 2 : 1, `over ${protocol || "an unknown protocol"}`);
    // The buttons wait for the video either way.
    assert.equal(skipsOff(grid), true);
    assert.deepEqual(buttons(grid), ["/scenes/a", 0]);
    for (const label of ["Increase O counter for 1 visible scene", "Add an O to the scene on screen 1"]) {
      const before = grid.calls.length;
      grid.nodes(node => node.props.ariaLabel === label)[0].props.onClick();
      await grid.flush();
      assert.equal(grid.calls[before].variables.id, "a", "an O counts for the video they are for");
    }
    await press(grid, "onNext");
    assert.equal(sceneIds(grid).at(-1), "b");
    await ready(grid, grid.playersOf(0).at(-1));
    assert.equal(skipsOff(grid), false);
    assert.deepEqual(buttons(grid), ["/scenes/b", 1]);
    await press(grid, "onNext");
    assert.equal(sceneIds(grid).at(-1), "c");
    await grid.unmount();
  }
}
/** Keep one audio on: turning on a screen's sound turns off the others'. */
async function pauseAll() {
  const PAUSE = "Pause all screens",
    START = "Start all screens";
  const h = await start();
  const videos = () =>
    [...h.media.values()]
      .filter(pair => pair.video.isConnected)
      .sort((first, second) => first.screen - second.screen)
      .map(pair => pair.video);
  const paused = () => videos().map(video => video.paused);
  /** The browser tells the page about a video, or a person uses something in a screen. */
  const tell = async (name, target) => {
    h.route.emit(name, { target });
    await h.flush();
  };
  const press = async label => {
    h.button(label).props.onClick();
    await h.flush();
  };
  /** Plays or pauses one screen alone, as its own player does. */
  const play = async video => {
    video.paused = false;
    await tell("play", video);
    if (!video.paused) await tell("playing", video);
  };
  const pause = async video => {
    video.paused = true;
    await tell("pause", video);
  };
  await press(PAUSE);
  assert.deepEqual(paused(), [true, true], "one press pauses every screen");
  assert.ok(h.button(START) && !h.button(PAUSE), "the button then starts them");
  await press(START);
  assert.deepEqual(paused(), [false, false]);
  assert.ok(h.button(PAUSE));

  // The button follows the screens' own controls.
  await pause(videos()[0]);
  assert.ok(h.button(PAUSE), "one screen still plays");
  await press(PAUSE);
  assert.equal(videos()[0].pauseCount, 2);
  await play(videos()[1]);
  assert.equal(videos()[1].paused, false, "a paused video starts from its own controls or a media key");
  assert.ok(h.button(PAUSE), "one screen plays again");
  await pause(videos()[1]);
  assert.ok(h.button(START), "the last playing screen was paused by hand");
  await press(START);

  // A finished video is paused only until the next one.
  await pause(videos()[0]);
  videos()[1].ended = true;
  await pause(videos()[1]);
  await tell("ended", videos()[1]);
  assert.ok(h.button(PAUSE), "a finished video does not change the button at once");
  await h.tick(500);
  assert.ok(h.button(START), "one with nothing after it does");
  videos()[1].ended = false;
  await press(START);
  assert.deepEqual(paused(), [false, false], "starting all starts it again");
  // The next video has loaded nothing when another screen is paused.
  Object.assign(videos()[1], { paused: true, readyState: 0 });
  await pause(videos()[0]);
  assert.ok(h.button(PAUSE), "a video about to start counts as playing");
  videos()[1].readyState = 4;
  await play(videos()[0]);
  await play(videos()[1]);

  // One still loading at the pause starts by itself later, more than once with a fallback source.
  const [first, second] = videos();
  first.readyState = second.readyState = 1;
  await press(PAUSE);
  await play(first);
  await play(first);
  assert.equal(first.paused, true, "a video that was loading stays paused");
  assert.ok(h.button(START), "and the button does not change");
  await tell("pointerdown", { closest: () => h.cellOf(0) });
  await play(first);
  assert.equal(first.paused, false, "using the screen lets it play");
  await play(second);
  assert.equal(second.paused, true, "the other screens stay paused");
  await press(PAUSE);
  await press(START);
  await play(second);
  assert.deepEqual(paused(), [false, false], "starting all lets every screen play");

  // Closing the only playing screen leaves paused ones.
  await pause(second);
  activate(h, "Edit screens");
  await h.flush();
  h.nodes(node => node.props?.ariaLabel === "Close screen 1")[0].props.onClick();
  await h.flush();
  assert.ok(h.button(START), "the screens left are all paused");
  assert.deepEqual(h.errors, []);
  await h.unmount();
  for (const name of ["play", "playing", "pause", "ended", "pointerdown", "keydown", "drop"])
    assert.equal(h.route.handlers.get(name).size, 0);
}
async function oneAudio() {
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100 }],
  }));
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "list",
    randomStart: false,
    loopScenes: false,
    startMuted: true,
    oneAudio: true,
  };
  const open = (changes = {}, options = {}) => start({ scenes, settings: { ...settings, ...changes }, ...options });
  const player = (h, screen) => h.playersOf(screen)[0].player;
  const muted = h => [0, 1].map(screen => player(h, screen).muted());
  const turn = async (h, screen, on) => {
    player(h, screen).muted(!on);
    await h.flush();
  };
  const choose = async (h, key) => {
    menuItem(h, "playback")
      .items.find(item => item.key === key)
      .onSelect();
    await h.flush();
  };
  const savedMuted = h => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session")).panes.map(pane => pane.audio?.muted);
  };

  const h = await open();
  assert.deepEqual(muted(h), [true, true]);
  await turn(h, 0, true);
  assert.deepEqual(muted(h), [false, true]);
  await turn(h, 1, true);
  assert.deepEqual(muted(h), [true, false], "turning on a screen turns off the other");
  h.nodes(node => node.type === "native-player")[0].props.onNext();
  await h.flush();
  assert.deepEqual(muted(h), [true, false], "a screen that moves on stays silent");
  await turn(h, 1, false);
  assert.deepEqual(muted(h), [true, true], "turning one off turns on no other");
  await turn(h, 0, true);
  await choose(h, "oneAudio");
  assert.deepEqual(muted(h), [false, true], "without the option nothing comes back on");
  await turn(h, 1, true);
  assert.deepEqual(muted(h), [false, false]);
  await choose(h, "oneAudio");
  assert.deepEqual(muted(h), [true, false], "the option keeps the screen turned on last");
  assert.deepEqual(savedMuted(h), [true, false]);
  // Start muted applies at once: on silences the screen, off lets the first one be heard.
  await choose(h, "startMuted");
  assert.deepEqual(muted(h), [true, false]);
  await choose(h, "startMuted");
  assert.deepEqual(muted(h), [true, true]);
  await choose(h, "startMuted");
  assert.deepEqual(muted(h), [false, true]);
  await h.unmount();
  assert.deepEqual(h.errors, []);

  // Screens that start with sound start with one, also when the browser first refuses it.
  const loud = await open({ startMuted: false });
  assert.deepEqual(muted(loud), [false, true]);
  assert.deepEqual(savedMuted(loud)[1], true);
  await turn(loud, 0, false);
  assert.deepEqual(muted(loud), [true, true]);
  await loud.unmount();
  const blocked = await open({ startMuted: false }, { soundBlocked: true });
  assert.deepEqual(muted(blocked), [true, true]);
  player(blocked, 1).muted(false);
  blocked.navigator.userActivation.hasBeenActive = true;
  blocked.window.emit("click", { target: null, preventDefault() {} });
  await blocked.tick(0);
  assert.deepEqual(muted(blocked), [true, false], "the screen pressed first is the one heard");
  await blocked.unmount();
}

/** Browsers refuse sound until the first press: the screens then start muted instead of not at all. */
async function blockedSound() {
  const { findAll, text } = require("./ui_harness");
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100 }],
  }));
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "list",
    randomStart: false,
    loopScenes: false,
    startMuted: false,
  };
  const open = (options = {}) => start({ scenes, settings, soundBlocked: true, ...options });
  const isNote = node => node.props.className === "ms-sound-note";
  const note = h => h.nodes(isNote)[0];
  /** The screens that show the offer in their own middle; none when it is in the middle of the grid. */
  const noteScreens = h =>
    h
      .nodes(node => /^ms-cell\b/.test(node.props.className || "") && findAll(node, isNote).length)
      .map(node => node.props["data-ms-screen"]);
  const muted = h => [0, 1].map(screen => h.playersOf(screen)[0].player.muted());
  const volumes = h => [0, 1].map(screen => h.playersOf(screen)[0].player.volume());
  const press = async (h, event = "click", counts = true) => {
    h.navigator.userActivation.hasBeenActive ||= counts;
    h.window.emit(event, { key: counts ? "a" : "Escape", target: null, preventDefault() {} });
    await h.tick(0);
  };
  const savedAudio = h => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session")).panes.map(pane => pane.audio);
  };

  const h = await open();
  assert.deepEqual(muted(h), [true, true]);
  assert.match(text(note(h)), /Turn on sound/);
  assert.deepEqual(noteScreens(h), [], "two silenced screens get one offer in the middle of the grid");
  assert.equal(h.nodes(isNote).length, 1);
  const [help] = h.nodes(node => node.type === "a" && node.props.className === "ms-sound-help");
  assert.match(help.props.href, /\/docs\/multiscreen-sound\.md$/);
  assert.deepEqual([help.props.target, help.props.rel], ["_blank", "noreferrer"]);
  // A volume set meanwhile is kept, and the browser's refusal is not saved as the screens' own choice.
  h.playersOf(0)[0].player.volume(0.3);
  await h.flush();
  assert.deepEqual(muted(h), [true, true]);
  assert.ok(savedAudio(h).every(audio => !audio?.muted));
  // The next video is refused its sound too.
  h.nodes(node => node.type === "native-player")[0].props.onNext();
  await h.flush();
  assert.deepEqual(muted(h), [true, true]);
  // The offer leaves after five seconds; a press goes on turning on the sound.
  await h.advanceTime(4999);
  assert.ok(note(h));
  await h.advanceTime(1);
  assert.equal(note(h), undefined);
  assert.deepEqual(muted(h), [true, true]);
  // The browser does not count Escape, and would pause a video that then plays with sound.
  await press(h, "keydown", false);
  assert.deepEqual(muted(h), [true, true]);
  await press(h, "keydown");
  assert.deepEqual(muted(h), [false, false]);
  assert.deepEqual(volumes(h), [0.3, 1]);
  assert.equal(note(h), undefined);
  // From then on a press changes nothing, so a screen can be muted again.
  h.playersOf(1)[0].player.muted(true);
  await press(h);
  assert.deepEqual(muted(h), [false, true]);
  assert.equal(savedAudio(h)[1].muted, true);
  await h.unmount();
  assert.deepEqual(h.errors, []);

  // The button turns on every screen but the one its viewer had muted, which a reload remembers.
  const reloaded = await open({ localStorage: h.localStorage });
  assert.deepEqual(muted(reloaded), [true, true]);
  assert.deepEqual(noteScreens(reloaded), [0], "only the first screen lost its sound, so the offer is on it");
  assert.equal(reloaded.nodes(isNote).length, 1);
  note(reloaded).children[0].props.onClick();
  await reloaded.flush();
  assert.deepEqual(muted(reloaded), [false, true]);
  assert.equal(note(reloaded), undefined);
  await reloaded.unmount();
  assert.equal(reloaded.timers.size, 0);
  // A closed screen has no sound to lose.
  const session = JSON.parse(h.localStorage.get("multiscreen.session"));
  const panes = session.panes.map(pane => ({ ...pane, audio: { muted: false, volume: 1 } }));
  const closed = await open({
    localStorage: new Map([["multiscreen.session", JSON.stringify({ ...session, panes, closed: [0] })]]),
  });
  assert.deepEqual(noteScreens(closed), [1]);
  await closed.unmount();

  // In a tab opened in the background, the five seconds start once people look at it.
  const later = await open({ hidden: true });
  await later.advanceTime(20000);
  assert.ok(note(later));
  later.document.hidden = false;
  later.document.emit("visibilitychange");
  await later.advanceTime(4999);
  assert.ok(note(later));
  await later.advanceTime(1);
  assert.equal(note(later), undefined);
  await later.unmount();

  // The player's own mute button turns on the sound: the press that follows it does not mute it again.
  const own = await open();
  own.playersOf(0)[0].player.muted(false);
  await press(own);
  assert.deepEqual(muted(own), [false, false]);
  await own.unmount();

  // Nothing is offered where nothing was refused: muted screens, a browser that allows sound, and screenshots.
  const silent = await open({ settings: { ...settings, startMuted: true } });
  assert.equal(note(silent), undefined);
  await press(silent);
  assert.deepEqual(muted(silent), [true, true], "a press does not turn on what the settings mute");
  await silent.unmount();
  const allowed = await open({ soundBlocked: false });
  assert.equal(note(allowed), undefined);
  assert.deepEqual(muted(allowed), [false, false]);
  await allowed.unmount();
  const capture = await open({ capture: true });
  assert.equal(note(capture), undefined);
  await capture.unmount();
}
/** Presentation mode fills the display and hides the controls until full screen ends. */
async function presentationMode() {
  const open = async (options = {}) => {
    const h = await start({ settings: { rows: 1, columns: 1, sceneOrder: "list" } });
    const { document } = h;
    const change = async element => {
      document.fullscreenElement = element;
      document.emit("fullscreenchange");
      await h.flush();
    };
    document.fullscreenElement = null;
    document.exits = 0;
    document.exitFullscreen = async () => {
      document.exits++;
      document.fullscreenElement = null;
    };
    document.documentElement = {
      requestFullscreen: async () => {
        if (options.refuse) throw new Error("Permission denied");
        document.fullscreenElement = document.documentElement;
      },
    };
    const route = () => h.nodes(node => /^ms-route\b/.test(node.props.className || ""))[0].props.className;
    const present = async () => {
      menuItem(h, "present").onSelect();
      await h.flush();
    };
    return { h, change, route, present };
  };

  const { h, change, route, present } = await open();
  const players = h.playersOf(0);
  activate(h, "Edit screens");
  await h.flush();
  await present();
  assert.match(route(), /ms-presenting/);
  assert.ok(!menuChecked(h, "edit"), "edit mode's controls leave too");
  assert.deepEqual(h.playersOf(0), players, "the videos go on playing");
  assert.doesNotMatch(route(), /ms-cursor-resting/);
  await h.advanceTime(2000);
  assert.match(route(), /ms-cursor-resting/);
  h.document.emit("pointermove", { clientX: 5, clientY: 5 });
  await h.flush();
  assert.doesNotMatch(route(), /ms-cursor-resting/, "the pointer returns when it moves");
  await h.advanceTime(2000);
  h.document.emit("pointermove", { clientX: 5, clientY: 5 });
  await h.flush();
  assert.match(route(), /ms-cursor-resting/, "a repeated move of a still pointer does not show it");
  // The player's own full screen, inside the page's, does not end it.
  await change({});
  assert.match(route(), /ms-presenting/);
  // Escape ends full screen without a key event.
  await change(null);
  assert.doesNotMatch(route(), /ms-presenting|ms-cursor-resting/);
  assert.equal(h.document.exits, 0);
  await present();
  await h.unmount();
  assert.equal(h.document.exits, 1, "closing the player leaves full screen");
  assert.equal(h.timers.size, 0);
  assert.equal(h.document.handlers.get("fullscreenchange").size, 0);
  assert.equal(h.document.handlers.get("pointermove").size, 0);

  const refused = await open({ refuse: true });
  await refused.present();
  assert.doesNotMatch(refused.route(), /ms-presenting/, "the controls stay when the browser refuses");
  assert.match(refused.h.notices.at(-1).message, /Could not go full screen: .*Permission denied/);
  await refused.h.unmount();
}
/** A finger held still on a picture opens the same menu as a right-click. */
async function longPressOptions() {
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "list",
    randomStart: false,
    fitVideos: false,
    rightClickOptions: true,
  };
  const target = (index, ...selectors) => {
    const matches = ["[data-ms-screen]", `[data-ms-screen="${index}"]`, ...selectors];
    const element = {
      closest: query => (query.split(",").some(part => matches.includes(part.trim())) ? element : null),
    };
    return element;
  };
  const cell = (h, index) => h.nodes(node => node.props["data-ms-screen"] === index)[0];
  const shown = h => h.nodes(node => node.props.className === "ms-screen-menu").map(node => node.props["aria-label"]);
  const touch = (index, props = {}) => ({
    target: target(index),
    button: 0,
    buttons: 1,
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    clientX: 120,
    clientY: 80,
    currentTarget: {
      contains: element => Boolean(element.closest(`[data-ms-screen="${index}"]`)),
      closest: () => ({}),
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }),
    },
    ...props,
  });
  const down = async (h, index, props) => {
    const press = touch(index, props);
    h.document.emit("pointerdown", press);
    cell(h, index).props.onPointerDown(press);
    await h.flush();
    return press;
  };
  const click = (h, props) => {
    const event = {
      detail: 1,
      ...props,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
      stopPropagation() {},
    };
    h.document.emit("click", event);
    return event.prevented;
  };

  const h = await start({ settings });
  const press = await down(h, 0);
  await h.advanceTime(499);
  assert.deepEqual(shown(h), [], "a tap is not a long press");
  await h.advanceTime(1);
  assert.deepEqual(shown(h), ["Options for screen 1"]);
  const { left, top } = h.nodes(node => node.props.className === "ms-screen-menu")[0].props.style;
  assert.deepEqual([left, top], [20, 30], "the menu opens under the finger");
  await h.advanceTime(1000);
  h.document.emit("pointerup", press);
  await h.advanceTime(100);
  assert.equal(click(h, press), true, "lifting the finger chooses nothing");
  assert.deepEqual(shown(h), ["Options for screen 1"]);
  // Tapping elsewhere closes it, and the click a phone sends later never reaches the player.
  const away = await down(h, 1, { pointerId: 8 });
  assert.deepEqual(shown(h), []);
  h.document.emit("pointerup", away);
  await h.advanceTime(300);
  assert.equal(click(h, away), true);
  assert.equal(click(h, away), false, "only that click is dropped");

  // A tap soon after the menu opens is a choice, even where the browser does not say which touch clicked.
  h.document.emit("pointerup", await down(h, 0));
  await h.flush();
  const held = await down(h, 0);
  await h.advanceTime(500);
  h.document.emit("pointerup", held);
  const inside = touch(0, {
    pointerId: 9,
    target: target(0, "button", ".ms-screen-menu", '[data-ms-screen="0"] .ms-screen-menu'),
  });
  h.document.emit("pointerdown", inside);
  await h.flush();
  assert.deepEqual(shown(h), ["Options for screen 1"]);
  assert.equal(click(h, {}), false);
  h.document.emit("keydown", { key: "Escape" });
  await h.flush();

  const stays = async (message, props, during = () => {}) => {
    const started = await down(h, 0, props);
    await h.advanceTime(200);
    during(started);
    await h.advanceTime(1000);
    assert.deepEqual(shown(h), [], message);
    h.document.emit("pointerup", started);
    await h.advanceTime(500);
  };
  const emit = (name, props) => started => h.document.emit(name, { ...started, ...props });
  await stays("a lifted finger", {}, emit("pointerup"));
  await stays("a cancelled touch", {}, emit("pointercancel"));
  await stays("a moved finger", {}, emit("pointermove", { clientX: 131 }));
  await stays("a second finger", {}, emit("pointerdown", { pointerId: 10, isPrimary: false }));
  await stays("Android's own right-click takes over", {}, emit("contextmenu"));
  await stays("a held mouse button", { pointerType: "mouse" });
  await stays("a held control", { target: target(0, "button") });
  await stays("a touch in the search dialog", { target: { closest: () => null } });
  activate(h, "Edit screens");
  await h.flush();
  await stays("edit mode", {});
  activate(h, "Finish editing screens");
  await h.flush();
  const drifting = await down(h, 0);
  h.document.emit("pointermove", { ...drifting, clientX: 126, clientY: 84 });
  await h.advanceTime(500);
  assert.deepEqual(shown(h), ["Options for screen 1"], "a resting finger may drift a little");
  h.document.emit("keydown", { key: "Escape" });
  await h.flush();
  await down(h, 0);
  await h.unmount();
  for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel", "contextmenu", "click"])
    assert.equal(h.document.handlers.get(name)?.size ?? 0, 0, `${name} listeners are removed`);

  const off = await start({ settings: { ...settings, rightClickOptions: false } });
  await down(off, 0);
  await off.advanceTime(1000);
  assert.deepEqual(shown(off), [], "the setting covers long presses too");
  await off.unmount();

  // Where a finger can also drag the picture, the opened menu ends that drag.
  const moving = await start({ settings: { ...settings, moveWithoutEditing: true } });
  const lifted = await down(moving, 0);
  await moving.advanceTime(500);
  assert.deepEqual(shown(moving), ["Options for screen 1"]);
  cell(moving, 0).props.onPointerMove?.({ ...lifted, clientX: 300 });
  await moving.flush();
  assert.equal(moving.nodes(node => /ms-moving/.test(node.props.className || "")).length, 0);
  await moving.unmount();
}
async function streamsWarning() {
  const { text } = require("./ui_harness");
  const { requireSource } = require("./plugin_paths");
  const { CONNECTION_HELP } = requireSource("DirtyMultiscreen", "src/domain/connections.ts");
  const scenes = ["a", "b", "c", "d", "e", "f", "g", "h"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100 }],
  }));
  const settings = { rows: 2, columns: 3, sceneOrder: "list", randomStart: false };
  const warning = h => h.nodes(node => node.props.className === "ms-streams-warning")[0];
  const checks = h => h.calls.filter(call => call.query.includes("MultiscreenConnectionCheck")).length;
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  // The screens get five seconds to start their videos, then Stash has four to answer.
  const check = async h => {
    await h.tick(5000);
    await h.tick(4000);
    await h.flush();
  };
  // Every connection taken: the check waits until the player gives up on it.
  let taken = true;
  const connectionCheck = ({ signal }) =>
    taken
      ? new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
      : Promise.resolve({ version: { version: "v0.32.0" } });

  // HTTP/2 carries every video over one connection, and an unknown protocol says nothing: nothing is checked.
  for (const protocol of ["h2", ""]) {
    const shared = await start({ scenes, settings, protocol, connectionCheck });
    await check(shared);
    assert.equal(checks(shared), 0, protocol || "unknown");
    assert.equal(warning(shared), undefined);
    await shared.unmount();
  }
  // Five screens fit beside Stash's own requests over plain HTTP.
  const five = await start({
    scenes,
    settings: { ...settings, rows: 1, columns: 5 },
    protocol: "http/1.1",
    connectionCheck,
  });
  await check(five);
  assert.equal(checks(five), 0);
  await five.unmount();

  // Six screens over plain HTTP are only a reason to check; Stash answering shows there is a connection left.
  taken = false;
  const answered = await start({ scenes, settings, protocol: "http/1.1", connectionCheck });
  assert.equal(checks(answered), 0, "the screens start before the check");
  await check(answered);
  assert.equal(checks(answered), 1);
  assert.equal(warning(answered), undefined, "no warning while Stash answers");
  // Checked again later, since a short clip frees its connection and a long video can take it again.
  taken = true;
  await answered.tick(30000);
  await answered.tick(4000);
  await answered.flush();
  assert.equal(checks(answered), 2);
  assert.ok(warning(answered), "a check left unanswered warns");
  await answered.unmount();

  const h = await start({ scenes, settings, protocol: "http/1.1", connectionCheck });
  await check(h);
  assert.match(
    text(warning(h)),
    /^This browser has run out of connections to Stash\. Over plain HTTP it opens at most 6, .*only 5 screens/,
  );
  const link = h.nodes(node => node.type === "a" && node.props.href === CONNECTION_HELP)[0];
  assert.equal(text(link), "Why, and how to fix it");
  assert.deepEqual([link.props.target, link.props.rel], ["_blank", "noreferrer"]);
  // Closing a screen brings the grid within the limit; six open screens are checked again before warning.
  await press(h, "Edit screens");
  await press(h, "Close screen 6");
  assert.equal(warning(h), undefined);
  await press(h, "Add a screen");
  assert.equal(warning(h), undefined, "not before the check");
  await check(h);
  assert.ok(warning(h), "six open screens warn again once checked");
  // Dismissed, it stays away while this player is open.
  await press(h, "Dismiss");
  assert.equal(warning(h), undefined);
  await press(h, "Close screen 6");
  await press(h, "Add a screen");
  await check(h);
  assert.equal(warning(h), undefined, "a dismissed warning does not come back");
  await h.unmount();

  // Screenshots for the documentation are taken over plain HTTP; nothing is checked for them.
  const capture = await start({ scenes, settings, protocol: "http/1.1", connectionCheck, capture: true });
  await check(capture);
  assert.equal(checks(capture), 0);
  assert.equal(warning(capture), undefined);
  await capture.unmount();
}
async function closeScreens() {
  const { text } = require("./ui_harness");
  const { requireSource } = require("./plugin_paths");
  const { fitLayout } = requireSource("DirtyMultiscreen", "src/domain/layout.ts");
  const scenes = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id, index) => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100, width: index % 2 ? 900 : 1600, height: 900 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const places = h => cells(h).map(node => node.props.style.order);
  const button = (h, label) => h.nodes(node => node.type === "IconButton" && node.props.ariaLabel === label)[0];
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const h = await start({ scenes, settings });
  await press(h, "Edit screens");
  const [first, second, third, fourth] = playing(h);
  const kept = [0, 2, 3].map(index => pane(h, index).video);
  pane(h, 1).video.currentTime = 7;

  // Closing a screen stops only that one; the others keep playing and close up behind it.
  await press(h, "Close screen 2");
  assert.deepEqual(playing(h), [first, third, fourth]);
  assert.deepEqual(places(h), [0, 1, 2], "the remaining screens fill the grid in place order");
  assert.deepEqual(
    [0, 2, 3].map(index => pane(h, index).video),
    kept,
    "the other screens keep their players",
  );
  assert.equal(
    kept.some(video => video.pauseCount),
    false,
  );
  assert.ok(button(h, "Move screen 3"), "screens are numbered among the open ones");
  assert.equal(button(h, "Move screen 4"), undefined);

  // With Fit videos the open screens pack the window by themselves.
  toggleFit(h);
  await h.flush();
  const aspects = players(h).map(node => node.props.scene.files[0].width / node.props.scene.files[0].height);
  assert.deepEqual(
    JSON.parse(JSON.stringify(cells(h).map(node => node.props.style))),
    fitLayout(aspects, h.window.innerWidth, h.window.innerHeight),
  );
  toggleFit(h);
  await h.flush();

  // The closed screen stays closed in the saved session, and + returns it to its scene and place.
  h.window.emit("pagehide");
  assert.deepEqual(JSON.parse(h.localStorage.get("multiscreen.session")).closed, [1]);
  const resumed = await start({ scenes, settings: h.saved.at(-1).settings, localStorage: new Map(h.localStorage) });
  assert.deepEqual(playing(resumed), [first, third, fourth]);
  await press(resumed, "Edit screens");
  await press(resumed, "Add a screen");
  assert.deepEqual(playing(resumed), [first, second, third, fourth]);
  assert.deepEqual(places(resumed), [0, 1, 2, 3]);
  resumed.window.emit("pagehide");
  assert.equal(JSON.parse(resumed.localStorage.get("multiscreen.session")).closed, undefined);
  await resumed.unmount();

  // The last open screen cannot close, + brings back the screen closed last, and another grid opens every screen.
  await press(h, "Close screen 1");
  await press(h, "Close screen 1");
  assert.deepEqual(playing(h), [fourth]);
  assert.equal(button(h, "Close screen 1 is unavailable: it is the only open screen").props.disabled, true);
  await press(h, "Add a screen");
  assert.deepEqual(playing(h), [third, fourth]);
  const squares = h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""));
  squares[2].props.onClick();
  await h.flush();
  h.nodes(node => node.type === "Button" && text(node) === "Change grid")[0].props.onClick();
  await h.flush();
  await h.flush();
  assert.equal(players(h).length, 3);
  h.window.emit("pagehide");
  assert.equal(JSON.parse(h.localStorage.get("multiscreen.session")).closed, undefined);
  await h.unmount();
}
const dropPreview = h => h.nodes(node => node.props.className === "ms-drop-preview")[0];
const dropTarget = (h, pane, side) =>
  h.nodes(node => node.props["data-ms-drop-pane"] === pane && node.props["data-ms-drop-side"] === side)[0];
/** The guide's own label, after those of links still loading. */
const dropStatus = h => require("./ui_harness").text(h.nodes(node => node.props.className === "ms-drop-status").at(-1));
const targetCenter = ({
  props: {
    style: { left, top, width, height },
  },
}) => ({ x: left + width / 2, y: top + height / 2 });
function movePointer(h, index, point) {
  const pointerId = 7;
  const handle = () => h.nodes(node => node.props.className === "ms-move-handle")[index].props;
  const grid = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: h.window.innerWidth, height: h.window.innerHeight }),
  };
  const event = () => ({ pointerId, clientX: point.x, clientY: point.y });
  handle().onPointerDown({
    ...event(),
    button: 0,
    currentTarget: { closest: () => grid, setPointerCapture() {} },
    target: { closest: () => null },
  });
  return {
    to(at, target, box) {
      point = at;
      h.document.elementsFromPoint = () =>
        target === undefined
          ? []
          : [
              {
                closest: () => ({
                  parentElement: grid,
                  dataset: { msScreen: String(target) },
                  getBoundingClientRect: () => box,
                }),
              },
            ];
      handle().onPointerMove(event());
    },
    release(at = point) {
      point = at;
      handle().onPointerUp(event());
    },
    cancel: () => handle().onPointerCancel(event()),
  };
}

/** A drag as the browser reports it, to any window. What it carries can only be read once it is dropped. */
function browserDrag() {
  const data = new Map();
  let dropping = false;
  const dataTransfer = {
    dropEffect: "none",
    setDragImage() {},
    get types() {
      return [...data.keys()];
    },
    setData: (type, value) => data.set(type, value),
    getData: type => (dropping ? (data.get(type) ?? "") : ""),
  };
  /** Where a screen's box is said to be, since presets are placed by CSS. */
  const box = { left: 400, top: 200, width: 800, height: 500 };
  const send = async (h, type, point, ctrlKey) => {
    const event = { clientX: point.x, clientY: point.y, ctrlKey, altKey: false, relatedTarget: null, dataTransfer };
    event.target = { inGrid: true };
    event.preventDefault = () => (event.defaultPrevented = true);
    event.stopPropagation = () => (event.stopped = true);
    h.document.emit(type, event);
    await h.flush();
    return event;
  };
  return {
    data,
    dataTransfer,
    /** Holds the drag over a screen of `h`; returns the sides it offers there. */
    async over(h, pane, ctrlKey = false) {
      h.document.elementsFromPoint = () => [
        {
          closest: () => ({
            parentElement: h.grid,
            dataset: { msScreen: String(pane) },
            getBoundingClientRect: () => box,
          }),
        },
      ];
      const event = await send(h, "dragover", { x: box.left + 5, y: box.top + 5 }, ctrlKey);
      assert.ok(event.defaultPrevented && event.stopped, "the browser never opens it in this tab");
      return ["top", "right", "bottom", "left", "center"].filter(side => dropTarget(h, pane, side));
    },
    /**
     * Drops on one side of a screen, or of the grid, or between a screen's targets without a side; returns what the
     * guide said it would do.
     */
    async drop(h, pane, side, { ctrlKey = false, beside = pane, letGo = false } = {}) {
      await this.over(h, beside, ctrlKey);
      const target = side && dropTarget(h, pane, side);
      assert.ok(target || !side, `${side} of ${pane} is offered`);
      const point = target ? targetCenter(target) : { x: box.left + 5, y: box.top + 5 };
      await send(h, "dragover", point, ctrlKey);
      const status = dropStatus(h);
      // The label sits on the screen under the pointer, or on the new row or column.
      const labels = h.nodes(node => node.props.className === "ms-drop-status");
      const label = labels.at(-1).props.style;
      const previews = h.nodes(node => node.props.className === "ms-drop-preview");
      assert.equal(previews.length, labels.length);
      const preview = previews.at(-1).props.style;
      const on = pane === "grid" ? preview : box;
      assert.equal(label.left, on.left + on.width / 2);
      // The arrow at the middle of the window's top edge stays clear.
      const meetsArrow = !on.top && on.left < 844 && on.left + on.width > 756;
      assert.equal(label.top, meetsArrow ? 54 : on.top + 8);
      this.preview = { ...preview };
      dropping = true;
      await send(h, "drop", point, ctrlKey && !letGo);
      dropping = false;
      assert.equal(h.nodes(node => node.props.className === "ms-drop-target").length, 0);
      return status;
    },
    leave: h => send(h, "dragleave", { x: 0, y: 0 }),
  };
}

/** A link dragged from another tab, on its way to a screen. */
function linkDrag(path) {
  const drag = browserDrag();
  drag.data.set("text/uri-list", "http://localhost:9999" + path);
  return drag;
}

function dividerPointer(handle, x, y) {
  const event = (clientX, clientY, shiftKey = false) => ({
    pointerId: 3,
    clientX,
    clientY,
    shiftKey,
    button: 0,
    preventDefault() {},
    stopPropagation() {},
    currentTarget: { setPointerCapture() {} },
  });
  handle().props.onPointerDown(event(x, y));
  return (action, clientX, clientY, shiftKey) => handle().props[action](event(clientX, clientY, shiftKey));
}

async function customRows() {
  const { text } = require("./ui_harness");
  const scenes = ["a", "b", "c", "d", "e", "f"].map((id, index) => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100, width: index % 2 ? 1200 : 1600, height: 900 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const h = await start({ scenes, settings });
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const boxes = h => cells(h).map(node => ({ ...node.props.style }));
  const handles = () => h.nodes(node => /^ms-divider\b/.test(node.props.className ?? ""));
  const topDivider = () =>
    handles().find(node => node.props.className.endsWith("vertical") && node.props.style.top === 0);
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const label = h => text(h.nodes(node => node.props.className === "ms-grid-size")[0]);
  const squares = h => h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""));
  const videos = () =>
    [0, 1, 2, 3].map(
      index =>
        [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1]
          .video,
    );
  const layoutOf = h => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session")).layout;
  };
  assert.equal(handles().length, 0);
  await press(h, "Edit screens");
  assert.equal(label(h), "2 × 2");
  assert.equal(handles().length, 3, "one full-width line and two short lines");
  const initialVideos = videos();
  const preset = boxes(h);
  let resize = dividerPointer(topDivider, 800, 225);
  resize("onPointerMove", 837, 225);
  await h.flush();
  assert.equal(topDivider().props.style.left, 837);
  assert.deepEqual(
    boxes(h).map(box => box.width),
    [837, 763, 800, 800],
    "the line follows a small movement",
  );
  assert.equal(layoutOf(h), undefined, "a draft is not saved");
  resize("onLostPointerCapture", 837, 225);
  await h.flush();
  assert.deepEqual(boxes(h), preset, "losing capture cancels the draft");

  resize = dividerPointer(topDivider, 800, 225);
  resize("onPointerMove", 837, 225);
  resize("onPointerUp", 837, 225);
  await h.flush();
  assert.equal(label(h), "Custom");
  assert.match(JSON.stringify(menuItem(h, "grid").label), /Custom grid/, "the menu names the custom grid");
  assert.doesNotMatch(JSON.stringify(menuItem(h, "grid").label), /2 × 2/);
  assert.ok(layoutOf(h));
  assert.deepEqual(
    boxes(h).map(box => box.width),
    [837, 763, 800, 800],
  );

  // Dock the top-right screen below the bottom-left screen.
  const resized = boxes(h);
  const move = movePointer(h, 1, { x: 1200, y: 225 });
  move.to({ x: 400, y: 820 }, 2, resized[2]);
  await h.flush();
  assert.equal(dropPreview(h), undefined, "hovering off the guide does not dock");
  move.to(targetCenter(dropTarget(h, 2, "bottom")), 2, resized[2]);
  await h.flush();
  assert.equal(dropStatus(h), "Dock below screen 3");
  const preview = { ...dropPreview(h).props.style };
  assert.deepEqual(preview, { left: 0, top: 675, width: 800, height: 225 });
  assert.deepEqual(boxes(h), resized);
  move.release();
  await h.flush();
  assert.equal(dropPreview(h), undefined);
  assert.deepEqual(boxes(h)[1], preview);
  await h.tick();

  const noOp = movePointer(h, 1, { x: 400, y: 790 });
  noOp.to({ x: 400, y: 665 }, 2, boxes(h)[2]);
  await h.flush();
  assert.equal(dropTarget(h, 2, "bottom"), undefined, "a no-op has no target");
  assert.equal(dropPreview(h), undefined, "docking where the screen already sits has no preview");
  noOp.cancel();
  await h.flush();
  assert.equal(
    cells(h).some(node => /ms-swap-source/.test(node.props.className)),
    false,
  );

  const docked = boxes(h);
  assert.ok(layoutOf(h));
  const resumed = await start({ scenes, settings, localStorage: new Map(h.localStorage) });
  assert.deepEqual(boxes(resumed), docked, "a resumed session keeps the docked layout");
  await resumed.unmount();

  const fit = () => toggleFit(h);
  fit();
  await h.flush();
  assert.deepEqual(boxes(h), docked, "Fit videos preserves every custom pane");
  assert.equal(handles().length, 3);
  const fitted = boxes(h);
  const outer = movePointer(h, 1, { x: 400, y: 675 });
  outer.to({ x: 12, y: 300 });
  await h.flush();
  assert.equal(dropPreview(h), undefined, "the edge outside the Grid target does not dock");
  outer.to(targetCenter(dropTarget(h, "grid", "left")));
  await h.flush();
  assert.equal(dropStatus(h), "Dock to the left of the grid");
  const fittedPreview = { ...dropPreview(h).props.style };
  assert.deepEqual(boxes(h), fitted, "fitted targets also stay put until release");
  outer.release();
  await h.flush();
  assert.deepEqual(boxes(h)[1], fittedPreview);
  const outerDocked = boxes(h);
  fit();
  await h.flush();
  assert.deepEqual(boxes(h), outerDocked, "switching Fit videos off keeps the docked layout");
  assert.deepEqual(boxes(h)[1], { left: 0, top: 0, width: 533, height: 900 }, "outer docking makes a full-height lane");
  assert.deepEqual(videos(), initialVideos, "the edited screens keep their original players");

  // The same preset clears the custom layout and retains the new reading order.
  squares(h)[7].props.onClick();
  await h.flush();
  assert.equal(h.nodes(node => node.type === "Dialog").length, 0);
  assert.equal(label(h), "2 × 2");
  assert.deepEqual(
    boxes(h).map(box => box.order),
    [1, 0, 2, 3],
  );
  assert.deepEqual(videos(), initialVideos);
  assert.equal(layoutOf(h), undefined);
  await h.unmount();
}

async function fittedDivider() {
  const scenes = ["a", "b"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100, width: 900, height: 900 }],
  }));
  const h = await start({ scenes, settings: { rows: 1, columns: 2, fitVideos: true } });
  activate(h, "Edit screens");
  await h.flush();
  const divider = () => h.nodes(node => node.props.className === "ms-divider ms-divider-vertical")[0];
  const widths = () =>
    h.nodes(node => /^ms-cell\b/.test(node.props.className ?? "")).map(node => node.props.style.width);
  assert.deepEqual({ ...divider().props.style }, { left: 800, top: 0, height: 900 }, "the divider spans the window");

  // Two square videos fill the wide window with no margins, so a drag moves only the line between them.
  const boxes = () =>
    h
      .nodes(node => /^ms-cell\b/.test(node.props.className ?? ""))
      .map(({ props: { style } }) => [style.left, style.top, style.width, style.height]);
  assert.deepEqual(boxes(), [
    [0, 0, 800, 900],
    [800, 0, 800, 900],
  ]);
  const resize = dividerPointer(divider, 800, 450);
  resize("onPointerMove", 606, 450, true);
  await h.flush();
  assert.deepEqual(
    boxes(),
    [
      [0, 0, 606, 900],
      [606, 0, 994, 900],
    ],
    "holding Shift bypasses snapping in Fit videos",
  );
  resize("onPointerMove", 606, 450);
  await h.flush();
  assert.deepEqual(widths(), [600, 1000], "the fitted divider snaps to three eighths");
  resize("onPointerUp", 606, 450);
  await h.flush();
  assert.deepEqual(widths(), [600, 1000], "releasing preserves the snapped split");
  assert.ok(h.nodes(node => node.props.className === "ms-grid ms-native-grid ms-fit ms-custom")[0]);
  await h.unmount();

  // With Snap edges when resizing off in the Grid settings, the divider follows the pointer.
  const free = await start({ scenes, settings: { rows: 1, columns: 2, fitVideos: true, snapDividers: false } });
  activate(free, "Edit screens");
  await free.flush();
  const freeDivider = () => free.nodes(node => node.props.className === "ms-divider ms-divider-vertical")[0];
  assert.equal(freeDivider().props.title, "Drag to resize. Double-click for equal sizes.");
  freeDivider().props.onDoubleClick();
  await free.flush();
  assert.equal(free.nodes(node => / ms-custom\b/.test(node.props.className ?? "")).length, 0, "equal screens stay so");
  const drag = dividerPointer(freeDivider, 800, 450);
  drag("onPointerMove", 606, 450);
  await free.flush();
  drag("onPointerUp", 606, 450);
  await free.flush();
  assert.deepEqual(
    free.nodes(node => /^ms-cell\b/.test(node.props.className ?? "")).map(node => node.props.style.width),
    [606, 994],
  );
  await free.unmount();
}

/** A screen's corner changes its width and height in one drag, by moving the two dividers that meet there. */
async function cornerResize() {
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100, width: 1600, height: 900 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const h = await start({ scenes, settings });
  const corners = h => h.nodes(node => /^ms-corner\b/.test(node.props.className ?? ""));
  const corner = (at, h) => () => corners(h).find(node => node.props.className.endsWith(" ms-corner-" + at));
  const boxes = h =>
    h
      .nodes(node => /^ms-cell\b/.test(node.props.className ?? ""))
      .map(({ props: { style } }) => [style.left, style.top, style.width, style.height]);
  assert.equal(corners(h).length, 0);
  activate(h, "Edit screens");
  await h.flush();
  assert.deepEqual(
    corners(h).map(node => ({ ...node.props.style })),
    Array(4).fill({ left: 800, top: 450 }),
    "each screen of a 2 x 2 grid has one corner inside the window",
  );

  const video = [...h.media].find(([address]) => address.includes("ms-native-0"))[1].video;
  let resize = dividerPointer(corner("bottom-right", h), 795, 445);
  // Both lines start on the half, which must not hold them back, nor may the marks they pass.
  let lag = 0;
  for (let step = 1; step <= 260; step++) {
    resize("onPointerMove", 795 + step, 445 + step);
    await h.flush();
    const [, , width, height] = boxes(h)[0];
    if (step < 3) {
      assert.equal(width, undefined, "a hand that slips keeps the preset grid");
      continue;
    }
    if (step < 8) assert.deepEqual([width, height], [800 + step, 450 + step], "then the corner follows at once");
    lag = Math.max(lag, Math.abs(width - 800 - step), Math.abs(height - 450 - step));
  }
  assert.ok(lag <= 9, "a line is never far from the pointer: " + lag);
  resize("onPointerMove", 798, 500);
  await h.flush();
  assert.deepEqual(boxes(h)[0], [0, 0, 800, 505], "the half catches a line that comes back to it");
  resize("onPointerMove", 895, 505);
  await h.flush();
  const first = [
    [0, 0, 900, 510],
    [900, 0, 700, 510],
    [0, 510, 800, 390],
    [800, 510, 800, 390],
  ];
  assert.deepEqual(boxes(h), first, "the first screen grows both ways and the bottom screens keep their widths");
  resize("onPointerCancel", 895, 505);
  await h.flush();
  assert.equal(
    h.nodes(node => / ms-custom\b/.test(node.props.className ?? "")).length,
    0,
    "a cancelled drag is undone",
  );
  resize = dividerPointer(corner("bottom-right", h), 795, 445);
  resize("onPointerMove", 895, 505);
  resize("onPointerUp", 895, 505);
  await h.flush();
  assert.deepEqual(boxes(h), first);
  assert.equal(
    [...h.media].find(([address]) => address.includes("ms-native-0"))[1].video,
    video,
    "the screen keeps its player",
  );

  // Each direction snaps on its own, and Shift frees both.
  resize = dividerPointer(corner("top-left", h), 800, 510);
  resize("onPointerMove", 995, 570);
  await h.flush();
  assert.deepEqual(boxes(h)[3], [1000, 563, 600, 337], "both lines stick to five eighths");
  resize("onPointerMove", 995, 570, true);
  await h.flush();
  assert.deepEqual(boxes(h)[3], [995, 570, 605, 330]);
  // A direction at its limit stops while the other one goes on.
  resize("onPointerMove", 700, 2000, true);
  resize("onPointerUp", 700, 2000, true);
  await h.flush();
  assert.deepEqual(boxes(h)[3], [700, 810, 900, 90]);
  corner("top-left", h)().props.onDoubleClick();
  await h.flush();
  assert.deepEqual(boxes(h)[3], [800, 450, 800, 450], "a double-click on a corner halves both lines");
  await h.unmount();

  const quiet = await start({ scenes, settings: { ...settings, moveWithoutEditing: true } });
  assert.equal(corners(quiet).length, 4, "corners drag outside edit mode with the setting on");
  assert.ok(corners(quiet).every(node => node.props.title === undefined));
  resize = dividerPointer(corner("top-right", quiet), 795, 455);
  resize("onPointerMove", 895, 355);
  resize("onPointerUp", 895, 355);
  await quiet.flush();
  assert.deepEqual(boxes(quiet)[2], [0, 350, 900, 550], "the third screen grows up and to the right");
  await quiet.unmount();
}

async function moveWithoutEditing() {
  const scenes = ["a", "b", "c", "d"].map(id => ({
    id,
    title: id,
    paths: { stream: "/" + id },
    files: [{ duration: 100, width: 1600, height: 900 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const dividers = h => h.nodes(node => /^ms-divider\b/.test(node.props.className ?? ""));
  const off = await start({ scenes, settings });
  assert.equal(dividers(off).length, 0, "without the setting nothing drags outside edit mode");
  let pressed = 0;
  cells(off)[0].props.onPointerDown({
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 10,
    clientY: 10,
    preventDefault() {},
    target: { closest: () => null },
    currentTarget: { setPointerCapture: () => pressed++ },
  });
  assert.equal(pressed, 0, "the picture does not start a drag");
  await off.unmount();

  const h = await start({ scenes, settings: { ...settings, moveWithoutEditing: true } });
  assert.equal(h.nodes(node => node.props.className === "ms-screen-controls").length, 0, "no edit-mode controls");
  assert.ok(
    h.nodes(node => node.props.className === "ms-dividers ms-dividers-quiet")[0],
    "dividers only change the pointer",
  );
  assert.equal(dividers(h).length, 3);
  assert.ok(
    dividers(h).every(node => node.props.title === undefined),
    "quiet dividers have no tooltip",
  );
  const topDivider = () =>
    dividers(h).find(node => node.props.className.endsWith("vertical") && node.props.style.top === 0);
  const resize = dividerPointer(topDivider, 800, 225);
  resize("onPointerMove", 837, 225);
  resize("onPointerUp", 837, 225);
  await h.flush();
  assert.deepEqual(
    cells(h).map(node => node.props.style.width),
    [837, 763, 800, 800],
    "an edge resizes outside edit mode",
  );
  topDivider().props.onDoubleClick();
  await h.flush();
  assert.deepEqual(
    cells(h).map(node => node.props.style.width),
    [800, 800, 800, 800],
    "a double-click on it does too",
  );

  const grid = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: h.window.innerWidth, height: h.window.innerHeight }),
  };
  const boxes = cells(h).map(node => ({ ...node.props.style }));
  let captured = 0;
  const pointer = (x, y, extra = {}) => ({
    pointerId: 9,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: 1,
    currentTarget: { closest: () => grid, setPointerCapture: () => captured++ },
    target: { closest: () => null },
    ...extra,
  });
  const picture = () => cells(h)[0].props;
  // The player's controls keep their presses.
  picture().onPointerDown(
    pointer(400, 400, { target: { closest: selector => (/vjs-control-bar/.test(selector) ? {} : null) } }),
  );
  picture().onPointerMove(pointer(1200, 600));
  await h.flush();
  assert.equal(dropTarget(h, 3, "center"), undefined, "a press on the controls never lifts the screen");

  // A plain click stays with the player and holds no pointer.
  picture().onPointerDown(pointer(400, 200));
  picture().onPointerMove(pointer(402, 201));
  picture().onPointerUp(pointer(402, 201));
  assert.equal(captured, 0);
  const click = {
    stopped: false,
    preventDefault() {},
    stopPropagation() {
      this.stopped = true;
    },
  };
  picture().onClickCapture(click);
  assert.equal(click.stopped, false, "a click without a drag reaches the player");

  picture().onPointerDown(pointer(400, 200));
  h.document.elementsFromPoint = () => [
    { closest: () => ({ parentElement: grid, dataset: { msScreen: "1" }, getBoundingClientRect: () => boxes[1] }) },
  ];
  picture().onPointerMove(pointer(1200, 200));
  await h.flush();
  assert.ok(dropTarget(h, 1, "center") && dropTarget(h, 1, "bottom"));
  assert.equal(dropTarget(h, 1, "left"), undefined, "docking where the screen already sits is no target");
  assert.equal(dropTarget(h, 1, "right"), undefined, "docking that only trades places is the swap target");
  h.document.elementsFromPoint = () => [
    { closest: () => ({ parentElement: grid, dataset: { msScreen: "3" }, getBoundingClientRect: () => boxes[3] }) },
  ];
  picture().onPointerMove(pointer(1200, 650));
  await h.flush();
  assert.equal(captured, 1, "the picture holds the pointer once it lifts");
  assert.ok(h.nodes(node => / ms-moving\b/.test(node.props.className ?? ""))[0], "the pointer shows the move");
  assert.equal(
    h.nodes(node => node.props.className === "ms-drop-status").length,
    0,
    "nothing is named off the targets",
  );
  const swapAt = targetCenter(dropTarget(h, 3, "center"));
  assert.deepEqual(swapAt, { x: 1200, y: 675 }, "the swap target sits in the middle of the screen");
  picture().onPointerMove(pointer(swapAt.x, swapAt.y));
  await h.flush();
  assert.equal(dropStatus(h), "Swap screens 1 and 4");
  picture().onPointerUp(pointer(swapAt.x, swapAt.y));
  const after = {
    stopped: false,
    preventDefault() {},
    stopPropagation() {
      this.stopped = true;
    },
  };
  picture().onClickCapture(after);
  assert.equal(after.stopped, true, "the click ending a drag never reaches the player");
  await h.flush();
  assert.deepEqual({ ...cells(h)[0].props.style }, boxes[3], "the dragged screen took the other's place");
  assert.equal(h.nodes(node => / ms-moving\b/.test(node.props.className ?? "")).length, 0);

  // A mouse's drag belongs to the browser, so it can leave the window; inside it, it still moves the screen.
  const video = { querySelector: () => null, closest: () => null };
  const { dataTransfer } = browserDrag();
  const own = (type, x, y, relatedTarget = null) => {
    const event = { clientX: x, clientY: y, relatedTarget, dataTransfer, taken: 0 };
    event.preventDefault = event.stopPropagation = () => event.taken++;
    h.document.emit(type, event);
    return event;
  };
  const start1 = cells(h).map(node => ({ ...node.props.style }));
  h.document.elementsFromPoint = () => [
    { closest: () => ({ parentElement: h.grid, dataset: { msScreen: "3" }, getBoundingClientRect: () => start1[3] }) },
  ];
  const over = { x: start1[3].left + start1[3].width / 2, y: start1[3].top + start1[3].height / 2 };
  picture().onDragStart({ dataTransfer, target: video, currentTarget: video });
  assert.equal(own("dragover", over.x, over.y).taken, 2, "no screen sees the drag as a scene to take");
  await h.flush();
  assert.equal(dropStatus(h), "Swap screens 4 and 1");
  own("dragleave", 0, 0);
  await h.flush();
  assert.equal(dropTarget(h, 3, "center"), undefined, "leaving the window puts the targets away");
  own("dragover", over.x, over.y);
  await h.flush();
  own("drop", over.x, over.y);
  picture().onDragEnd({ dataTransfer, target: video, currentTarget: video });
  await h.flush();
  assert.deepEqual({ ...cells(h)[0].props.style }, start1[3], "the screens changed places");
  const { dataTransfer: link } = browserDrag();
  link.setData("text/uri-list", "http://localhost:9999/scenes/a");
  const other = { clientX: over.x, clientY: over.y, dataTransfer: link, preventDefault: () => assert.fail() };
  h.document.emit("dragover", other);
  await h.unmount();
}

async function addScreens() {
  const { text } = require("./ui_harness");
  const { requireSource } = require("./plugin_paths");
  const { growGrid } = requireSource("DirtyMultiscreen", "src/domain/settings.ts");
  // A column while the grid is no wider than tall, else a row, up to 6 x 6.
  assert.deepEqual(growGrid({ columns: 1, rows: 1 }), { columns: 2, rows: 1 });
  assert.deepEqual(growGrid({ columns: 2, rows: 1 }), { columns: 2, rows: 2 });
  assert.deepEqual(growGrid({ columns: 2, rows: 2 }), { columns: 3, rows: 2 });
  assert.deepEqual(growGrid({ columns: 6, rows: 3 }), { columns: 6, rows: 4 });
  assert.deepEqual(growGrid({ columns: 1, rows: 6 }), { columns: 2, rows: 6 });
  assert.equal(growGrid({ columns: 6, rows: 6 }), null);
  const scenes = Array.from({ length: 12 }, (_, index) => ({
    id: String.fromCharCode(97 + index),
    title: String.fromCharCode(97 + index),
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "random",
    randomStart: false,
    loopScenes: false,
    fitVideos: false,
  };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const places = h => cells(h).map(node => node.props.style.order);
  const squares = h => h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""));
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const session = h => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session"));
  };
  const h = await start({ scenes, settings });
  assert.ok(menuItem(h, "add"), "+ shows outside edit mode");
  await press(h, "Edit screens");
  const before = playing(h);
  const videos = [0, 1].map(index => pane(h, index).video);
  videos.forEach((video, index) => {
    video.currentTime = 30 + index;
  });
  const queries = h.calls.length;

  // A full grid grows by a row and opens one new screen; the playing screens go on and nothing is queried.
  await press(h, "Add a screen");
  assert.equal(players(h).length, 3);
  assert.deepEqual(playing(h).slice(0, 2), before);
  assert.deepEqual(
    [0, 1].map(index => pane(h, index).video),
    videos,
    "the playing screens keep their players",
  );
  assert.deepEqual(
    videos.map(video => [video.currentTime, video.pauseCount]),
    [
      [30, 0],
      [31, 0],
    ],
  );
  assert.equal(h.calls.length, queries, "growing deals no new queue");
  assert.equal(before.includes(playing(h)[2]), false, "the new screen plays another scene");
  assert.deepEqual(JSON.parse(JSON.stringify(h.saved.at(-1).settings)), { ...settings, rows: 2, columns: 2 });
  assert.equal(squares(h)[7].props["aria-pressed"], true, "the picker shows the grown grid");

  // The rest of the new row waits as a closed screen: + opens it, then grows the grid again.
  assert.deepEqual(session(h).closed, [3]);
  await press(h, "Add a screen");
  assert.equal(players(h).length, 4);
  await press(h, "Move screen 1");
  await press(h, "Swap with screen 4");
  const swapped = playing(h);
  await press(h, "Add a screen");
  assert.deepEqual(playing(h).slice(0, 4), swapped);
  assert.deepEqual(places(h), [3, 1, 2, 0, 4], "added screens take places after the others");
  assert.deepEqual(
    [0, 1].map(index => pane(h, index).video),
    videos,
  );
  assert.equal(h.calls.length, queries);
  const grown = session(h);
  assert.deepEqual(grown.deal, { rows: 1, columns: 2 }, "the session keeps the grid its queue was dealt for");
  assert.deepEqual(grown.closed, [5]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.saved.at(-1).settings)), { ...settings, rows: 2, columns: 3 });

  // A reload resumes the same scenes under the same queue.
  const resumed = await start({ scenes, settings: h.saved.at(-1).settings, localStorage: new Map(h.localStorage) });
  assert.deepEqual(playing(resumed), playing(h));
  const resumedScenes = playing(resumed);
  await press(resumed, "Edit screens");
  await press(resumed, "Add a screen");
  assert.deepEqual(playing(resumed).slice(0, 5), resumedScenes);
  assert.equal(players(resumed).length, 6);
  await resumed.unmount();

  // Choosing a grid in the picker deals a new queue for it.
  squares(h)[0].props.onClick();
  await h.flush();
  h.nodes(node => node.type === "Button" && text(node) === "Change grid")[0].props.onClick();
  await h.flush();
  await h.flush();
  assert.equal(players(h).length, 1);
  assert.equal(session(h).deal, undefined);
  await h.unmount();

  // At 6 x 6 with every screen open there is nothing to add.
  const full = await start({ scenes, settings: { ...settings, rows: 6, columns: 6 } });
  await press(full, "Edit screens");
  assert.equal(menuItem(full, "add").disabled, true);
  assert.match(JSON.stringify(menuItem(full, "add").label), /the grid is full/, "the menu says why + is unavailable");
  await full.unmount();
}
async function rotation() {
  const { requireSource } = require("./plugin_paths");
  const { fitLayout } = requireSource("DirtyMultiscreen", "src/domain/layout.ts");
  const { isSession } = requireSource("DirtyMultiscreen", "src/domain/session.ts");
  const scenes = [16 / 9, 4 / 3, 9 / 16, 1].map((aspect, index) => ({
    id: String(index),
    title: "Rotation " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100, width: 900 * aspect, height: 900 }],
  }));
  const players = h => h.nodes(node => node.type === "native-player");
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const rectangles = h => JSON.parse(JSON.stringify(cells(h).map(node => node.props.style)));
  const pane = (h, index) =>
    [...h.media].find(([address, pair]) => address.includes("ms-native-" + index) && pair.video.isConnected)[1];
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const rotate = (h, degrees, screen = 1) => press(h, `Rotate screen ${screen} 90° clockwise (${degrees}°)`);
  for (const fitVideos of [false, true]) {
    const settings = {
      rows: 1,
      columns: 2,
      sceneOrder: "list",
      splitScenes: true,
      randomStart: false,
      loopScenes: false,
      fitVideos,
    };
    const h = await start({ scenes, settings });
    await press(h, "Edit screens");
    const originals = [pane(h, 0), pane(h, 1)];
    originals[0].video.currentTime = 37;
    const queries = h.calls.length;
    const initial = rectangles(h);
    const verify = (turns, order = [0, 1], base = 16 / 9) => {
      const aspects = [];
      aspects[order[0]] = turns % 2 ? 1 / base : base;
      aspects[order[1]] = 4 / 3;
      const expected = fitVideos
        ? fitLayout(aspects, h.window.innerWidth, h.window.innerHeight)
        : order.map(place => ({ order: place }));
      assert.deepEqual(rectangles(h), fitVideos ? order.map(place => expected[place]) : expected);
      assert.equal(cells(h)[0].props.className.includes(`ms-rotate-${turns * 90}`), turns !== 0);
    };
    for (let turns = 1; turns <= 4; turns++) {
      await rotate(h, (turns - 1) * 90);
      verify(turns % 4);
      assert.equal(h.button(`Rotate screen 1 90° clockwise (${(turns % 4) * 90}°)`).props.pressed, turns !== 4);
      assert.equal(pane(h, 0), originals[0]);
      assert.equal(pane(h, 1), originals[1]);
      assert.equal(originals[0].video.currentTime, 37, "rotation never seeks");
      assert.equal(originals[0].video.pauseCount, 0);
      assert.equal(h.calls.length, queries, "rotation never refetches");
    }
    assert.deepEqual(rectangles(h), initial, "four turns restore the original layout");
    await rotate(h, 0);
    await press(h, "Flip screen 1 horizontally");
    await press(h, "Flip screen 1 vertically");
    assert.match(cells(h)[0].props.className, /ms-flip-x ms-flip-y ms-rotate-90/);
    await press(h, "Move screen 1");
    await press(h, "Swap with screen 2");
    verify(1, [1, 0]);
    await h.resize(901, 1201);
    verify(1, [1, 0]);
    // Native metadata remains unrotated; each update is inverted exactly once.
    const video = originals[0].video;
    video.videoWidth = 1200;
    video.videoHeight = 900;
    h.grid.emit("loadedmetadata", { target: video });
    await h.flush();
    verify(1, [1, 0], 4 / 3);
    h.grid.emit("resize", { target: video });
    await h.flush();
    verify(1, [1, 0], 4 / 3);
    // The next item has no rotation; returning brings the original picture choices back.
    players(h)[0].props.onNext();
    await h.flush();
    assert.doesNotMatch(cells(h)[0].props.className, /ms-rotate|ms-flip/);
    players(h)[0].props.onPrevious();
    await h.flush();
    verify(1, [1, 0]);
    h.window.emit("pagehide");
    const saved = JSON.parse(h.localStorage.get("multiscreen.session"));
    assert.deepEqual(saved.panes[0].view.rotation, { itemId: "0", turns: 1 });
    assert.equal(isSession(saved), true);
    for (const invalid of [0, 4, -1, 1.5, "1", null]) {
      saved.panes[0].view.rotation.turns = invalid;
      assert.equal(isSession(saved), false, "invalid saved rotations are rejected");
    }
    saved.panes[0].view.rotation.turns = 1;
    saved.panes[0].view.crop = { itemId: "0", x: 0, y: 100 };
    assert.equal(isSession(saved), true);
    for (const invalid of [-1, 101, NaN, "50", null]) {
      saved.panes[0].view.crop.x = invalid;
      assert.equal(isSession(saved), false, "invalid saved crops are rejected");
    }
    saved.panes[0].view.crop = { itemId: "0", x: 0, y: 100, zoom: 8 };
    assert.equal(isSession(saved), true);
    for (const invalid of [1, 0.5, 8.5, Infinity, "2", null]) {
      saved.panes[0].view.crop.zoom = invalid;
      assert.equal(isSession(saved), false, "invalid saved zooms are rejected");
    }
    delete saved.panes[0].view.crop.zoom;
    const reopened = await start({ scenes, settings, localStorage: new Map(h.localStorage), width: 901, height: 1201 });
    assert.deepEqual(rectangles(reopened), rectangles(h));
    assert.equal(cells(reopened)[0].props.className, cells(h)[0].props.className);
    await h.unmount();
    await reopened.unmount();
  }
}
async function savedGrids() {
  const { text } = require("./ui_harness");
  const SESSION = "multiscreen.session";
  const scenes = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    title: "Scene " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  // Named grids only; recentGrids() covers the ones saved while playing.
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "list",
    randomStart: false,
    loopScenes: false,
    recentGrids: 0,
    fitVideos: false,
  };
  const grids = new Map();
  // Like the real hub, settings read after a save are the saved ones.
  const launch = async (stored, extra) => {
    const options = { scenes, grids, ...extra };
    let h = null;
    options.loadSettings = () => h?.saved.at(-1)?.settings ?? stored;
    h = await start(options);
    h.options = options;
    return h;
  };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const cells = h => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const places = h => cells(h).map(node => node.props.style.order);
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const dialog = h => h.nodes(node => node.type === "Dialog" && node.props.ariaLabel === "Saved grids")[0];
  const named = (h, label) => h.nodes(node => node.type === "Button" && text(node) === label)[0];
  const openButton = (h, name) => h.nodes(node => node.type === "Button" && node.props.ariaLabel === "Open " + name)[0];
  const submit = async (h, form, value, field) => {
    h.nodes(node => node.type === "input" && field(node))[0].props.onChange({ target: { value } });
    await h.flush();
    h.nodes(node => node.type === "form")
      .at(form)
      .props.onSubmit({ preventDefault() {} });
    await h.flush();
  };
  const nameField = node => node.props.placeholder === "Name for this grid";
  const modes = h => h.operations.map(operation => operation.args.mode);
  const h = await launch(settings);

  // Give the screens something worth keeping: a moved, filled, advanced and partly played grid.
  await press(h, "Edit screens");
  await press(h, "Fill screen 2 with the picture");
  await press(h, "Move screen 1");
  await press(h, "Swap with screen 2");
  await press(h, "Finish editing screens");
  players(h)[0].props.onNext();
  await h.flush();
  pane(h, 0).video.currentTime = 42;
  pane(h, 0).player.emit("timeupdate");
  const kept = playing(h);
  assert.deepEqual(places(h), [1, 0]);

  // The dialog lists nothing at first and saves the current screens under a name.
  assert.equal(dialog(h), undefined);
  await press(h, "Saved grids");
  assert.equal(dialog(h).props.openerRef.current, h.menuToggle, "closing the dialog returns focus to the menu");
  assert.deepEqual(modes(h), ["gridList"]);
  const listing = h.operations.find(operation => operation.args.mode === "gridList");
  assert.equal(listing.id, "dirtyPlugins");
  assert.equal(listing.args.backendVersion, 2);
  assert.match(text(dialog(h)), /No saved grids yet\./);
  assert.equal(named(h, "Save").props.disabled, true, "a grid needs a name");
  await submit(h, 0, "  Evening   mix ", nameField);
  assert.deepEqual(modes(h), ["gridList", "gridSave", "gridList"]);
  assert.equal(grids.size, 1);
  const row = grids.get(1);
  assert.deepEqual([row.name, row.rows, row.columns], ["Evening mix", 1, 2]);
  const stored = JSON.parse(row.data);
  assert.deepEqual(stored.settings, {
    fitVideos: false,
    rows: 1,
    columns: 2,
    sceneOrder: "list",
    spreadScenes: true,
    avoidDuplicates: true,
    splitScenes: false,
  });
  assert.deepEqual(stored.session.order, [1, 0]);
  assert.deepEqual(
    stored.session.panes.map(entry => entry.itemId),
    kept,
  );
  assert.equal(stored.session.panes[0].time, 42);
  assert.equal(stored.session.seen, undefined, "a saved grid opens with nothing seen");
  assert.deepEqual(stored.session.panes[1].view, { fill: true });
  for (const entry of stored.session.panes) {
    assert.equal(entry.item.id, entry.itemId, "every screen keeps its item, whatever queue comes later");
    assert.equal(entry.item.outsidePage, true);
  }
  assert.match(text(dialog(h)), /Evening mix2 × 1 · \d/, "each grid is one line: name, size and date");
  assert.equal(h.nodes(nameField)[0].props.value, "", "the name clears after a save");

  // More than five saved grids bring a search above their own scrolling list, for names with every word typed.
  const searchField = node => node.type === "input" && node.props["aria-label"] === "Search saved grids";
  const extra = ["Morning news", "Late evening", "Weekend", "Movie night", "Quiet hours"];
  const all = ["Evening mix", "Late evening", "Morning news", "Movie night", "Quiet hours", "Weekend"];
  const reopen = async () => {
    await press(h, "Close saved grids");
    await press(h, "Saved grids");
  };
  extra.slice(0, 4).forEach((name, at) => grids.set(7 + at, { id: 7 + at, name, rows: 1, columns: 1, data: "{}" }));
  await reopen();
  assert.equal(h.nodes(searchField).length, 0, "five saved grids need no search");
  grids.set(11, { id: 11, name: extra[4], rows: 1, columns: 1, data: "{}" });
  await reopen();
  assert.equal(h.nodes(searchField).length, 1);
  assert.equal(h.nodes(node => node.props?.className === "ms-saved-list ms-saved-named").length, 1);
  const search = async value => {
    h.nodes(searchField)[0].props.onChange({ target: { value } });
    await h.flush();
  };
  const listed = () => h.nodes(node => node.props?.className === "ms-saved-name").map(text);
  assert.deepEqual(listed(), all);
  await search("EVEN");
  assert.deepEqual(listed(), ["Evening mix", "Late evening"]);
  let searched = false;
  h.nodes(node => node.type === "form" && node.props.role === "search")[0].props.onSubmit({
    preventDefault() {
      searched = true;
    },
  });
  assert.equal(searched, true, "Enter in the search leaves the page where it is");
  await search("  eve   late ");
  assert.deepEqual(listed(), ["Late evening"]);
  assert.equal(h.nodes(searchField)[0].props.value, "  eve   late ", "the search keeps what was typed");
  await search("zebra");
  assert.deepEqual(listed(), []);
  assert.match(text(dialog(h)), /No saved grids match this search\./);
  await search("");
  assert.deepEqual(listed(), all);
  // Back to five, the search goes, and what it held no longer hides any grid.
  await search("late");
  await press(h, "Delete Late evening");
  assert.equal(h.nodes(searchField).length, 0);
  assert.deepEqual(
    listed(),
    all.filter(name => name !== "Late evening"),
  );
  for (const id of [7, 9, 10, 11]) grids.delete(id);

  // Opening it replaces changed screens, and the replaced session's last save does not overwrite it.
  await press(h, "Close saved grids");
  players(h)[0].props.onNext();
  players(h)[1].props.onNext();
  await h.flush();
  assert.notDeepEqual(playing(h), kept);
  await press(h, "Saved grids");
  openButton(h, "Evening mix").props.onClick();
  await h.flush();
  await h.flush();
  assert.equal(dialog(h), undefined, "the player starts over with the saved grid");
  assert.deepEqual(playing(h), kept);
  assert.deepEqual(places(h), [1, 0]);
  assert.equal(pane(h, 0).video.currentTime, 42);
  assert.equal(cells(h)[1].props.className, "ms-cell ms-fill");
  assert.equal(JSON.parse(h.localStorage.get(SESSION)).panes[0].time, 42);

  // Under other settings and another grid, opening it brings its own grid and queue settings back.
  const other = await launch(
    { ...settings, rows: 2, columns: 2, sceneOrder: "random", splitScenes: true, fitVideos: true },
    { localStorage: new Map() },
  );
  assert.equal(players(other).length, 4);
  await press(other, "Saved grids");
  openButton(other, "Evening mix").props.onClick();
  await other.flush();
  await other.flush();
  assert.deepEqual(playing(other), kept);
  assert.deepEqual(places(other), [1, 0]);
  const applied = other.saved.at(-1).settings;
  assert.deepEqual(
    [applied.rows, applied.columns, applied.sceneOrder, applied.splitScenes],
    [1, 2, "list", false],
    "the saved grid's settings become the current ones",
  );
  await other.unmount();

  // Saved grids keep fit mode; a grid predating fit mode leaves the current choice alone.
  const fitted = await launch({ ...settings, fitVideos: true });
  await press(fitted, "Edit screens");
  await press(fitted, "Rotate screen 1 90° clockwise (0°)");
  await press(fitted, "Saved grids");
  await submit(fitted, 0, "Fitted", nameField);
  const fitRow = grids.get(2);
  const fitData = JSON.parse(fitRow.data);
  assert.equal(fitData.settings.fitVideos, true);
  assert.equal(fitData.session.panes[0].view.rotation.turns, 1);
  await fitted.unmount();
  for (const legacy of [false, true]) {
    if (legacy) {
      delete fitData.settings.fitVideos;
      fitRow.data = JSON.stringify(fitData);
    }
    const restored = await launch({ ...settings, fitVideos: legacy }, { localStorage: new Map() });
    await press(restored, "Saved grids");
    openButton(restored, "Fitted").props.onClick();
    await restored.flush();
    assert.equal(restored.saved.at(-1).settings.fitVideos, true);
    assert.ok(cells(restored).every(node => Number.isInteger(node.props.style.width)));
    assert.match(cells(restored)[0].props.className, /ms-rotate-90/);
    await restored.unmount();
  }
  grids.delete(2);

  // The same name replaces that grid after asking; a refusal saves nothing.
  players(h)[1].props.onNext();
  await h.flush();
  await press(h, "Saved grids");
  h.nodes(nameField)[0].props.onChange({ target: { value: "evening MIX" } });
  await h.flush();
  assert.ok(named(h, "Replace"), "an existing name offers to replace it");
  h.options.confirm = false;
  await submit(h, 0, "evening MIX", nameField);
  assert.match(h.confirms.at(-1), /Replace "Evening mix" with the current screens\?/);
  assert.deepEqual(JSON.parse(grids.get(1).data).session.panes, stored.session.panes);
  h.options.confirm = true;
  await submit(h, 0, "evening MIX", nameField);
  assert.equal(grids.size, 1);
  assert.equal(grids.get(1).name, "Evening mix", "a replaced grid keeps its name");
  assert.deepEqual(
    JSON.parse(grids.get(1).data).session.panes.map(entry => entry.itemId),
    playing(h),
  );

  // Rename and delete act on one grid; deleting asks first.
  await press(h, "Rename Evening mix");
  // The rename form is the last one, after the save form and the search.
  await submit(h, -1, "Late", node => node.props["aria-label"] === "New name for Evening mix");
  assert.equal(grids.get(1).name, "Late");
  assert.ok(openButton(h, "Late"));

  // The overwrite button gives a saved grid the current screens after asking, and keeps its name.
  players(h)[0].props.onNext();
  await h.flush();
  const overwritten = () => JSON.parse(grids.get(1).data).session.panes.map(entry => entry.itemId);
  assert.notDeepEqual(overwritten(), playing(h));
  h.options.confirm = false;
  await press(h, "Overwrite Late with the current screens");
  assert.match(h.confirms.at(-1), /Replace "Late" with the current screens\?/);
  assert.notDeepEqual(overwritten(), playing(h), "a refusal saves nothing");
  h.options.confirm = true;
  await press(h, "Overwrite Late with the current screens");
  assert.deepEqual(overwritten(), playing(h));
  assert.deepEqual([grids.size, grids.get(1).name], [1, "Late"]);

  h.options.confirm = false;
  await press(h, "Delete Late");
  assert.match(h.confirms.at(-1), /Delete the saved grid "Late"\?/);
  assert.equal(grids.size, 1);
  h.options.confirm = true;
  await press(h, "Delete Late");
  assert.equal(grids.size, 0);
  assert.match(text(dialog(h)), /No saved grids yet\./);

  // A failed request is shown and can be retried.
  await press(h, "Close saved grids");
  h.options.operationFails = "The database is busy";
  await press(h, "Saved grids");
  assert.match(text(dialog(h)), /The database is busy/);
  h.options.operationFails = "";
  named(h, "Retry").props.onClick();
  await h.flush();
  assert.match(text(dialog(h)), /No saved grids yet\./);
  assert.equal(named(h, "Retry"), undefined);
  await h.unmount();

  // Without playing screens there is nothing to save, but saved grids can still be opened.
  const empty = await launch(settings, { scenes: [], localStorage: new Map() });
  await press(empty, "Saved grids");
  assert.equal(empty.nodes(node => node.type === "form").length, 0);
  grids.set(1, { id: 1, name: "Kept", rows: 1, columns: 1, data: "{}", updatedAt: 1 });
  await press(empty, "Close saved grids");
  await press(empty, "Saved grids");
  assert.ok(empty.button("Delete Kept"));
  assert.equal(empty.button("Overwrite Kept with the current screens"), undefined);
  await empty.unmount();
}
async function savedLayouts() {
  const scenes = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    title: "Scene " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const settings = {
    rows: 2,
    columns: 2,
    sceneOrder: "list",
    randomStart: false,
    loopScenes: false,
    recentGrids: 0,
    fitVideos: false,
  };
  const layouts = new Map();
  let h = null;
  // Like the real hub, settings read after a save are the saved ones.
  const options = { scenes, layouts, loadSettings: () => h?.saved.at(-1)?.settings ?? settings };
  h = await start(options);
  const players = () => h.nodes(node => node.type === "native-player");
  const playing = () => players().map(node => node.props.scene.id);
  const cells = () => h.nodes(node => /^ms-cell\b/.test(node.props.className ?? ""));
  const video = index =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1].video;
  const press = async label => {
    activate(h, label);
    await h.flush();
  };
  const dialog = () => h.nodes(node => node.type === "Dialog" && node.props.ariaLabel === "Saved grids")[0];
  const tab = label => h.nodes(node => node.props?.role === "tab" && text(node) === label)[0];
  const showTab = async label => {
    tab(label).props.onClick();
    await h.flush();
  };
  const open = async name => {
    h.nodes(node => node.type === "Button" && node.props.ariaLabel === "Open " + name)[0].props.onClick();
    await h.flush();
  };
  const submit = async (form, value, field) => {
    h.nodes(node => node.type === "input" && field(node))[0].props.onChange({ target: { value } });
    await h.flush();
    h.nodes(node => node.type === "form")
      .at(form)
      .props.onSubmit({ preventDefault() {} });
    await h.flush();
  };
  const nameField = node => node.props.placeholder === "Name for this layout";
  const modes = () => h.operations.map(operation => operation.args.mode);
  // R(...) is a row, C(...) a column, a number a screen's pane; "*n" is a size other than 1.
  const shape = node => {
    const size = node.size === 1 ? "" : `*${node.size}`;
    return node.children
      ? `${node.axis === "row" ? "R" : "C"}${size}(${node.children.map(shape).join(" ")})`
      : `${node.pane}${size}`;
  };
  const leaf = pane => ({ size: 1, pane });
  const keep = (id, name, layout, screens) =>
    layouts.set(id, { id, name, screens, updatedAt: id, data: JSON.stringify({ layout }) });
  const session = () => {
    h.window.emit("pagehide");
    return JSON.parse(h.localStorage.get("multiscreen.session"));
  };
  const [first, second, third, fourth] = playing();

  // Two screens above one: screen 2 of the 2 × 2 grid is closed.
  await press("Edit screens");
  await press("Close screen 2");
  await press("Finish editing screens");
  assert.deepEqual(playing(), [first, third, fourth]);

  // Layouts have a tab of their own, whose list loads the first time it shows.
  await press("Saved grids");
  assert.equal(tab("Grids").props["aria-selected"], true);
  assert.deepEqual(modes(), ["gridList"]);
  await showTab("Layouts");
  assert.equal(tab("Layouts").props["aria-selected"], true);
  assert.deepEqual(modes(), ["gridList", "layoutList"]);
  assert.match(text(dialog()), /No saved layouts yet\./);

  // Saving keeps where the open screens are, numbered in reading order, and nothing about their scenes.
  await submit(0, "  Two   over one ", nameField);
  assert.deepEqual(modes().slice(2), ["layoutSave", "layoutList"]);
  const saved = layouts.get(1);
  assert.deepEqual([saved.name, saved.screens], ["Two over one", 3]);
  assert.deepEqual(Object.keys(JSON.parse(saved.data)), ["layout"], "a layout keeps no scenes");
  assert.equal(shape(JSON.parse(saved.data).layout), "C(R(0 1) 2)");
  assert.match(text(dialog()), /Two over one3 screens · \d/, "each layout is one line: name, screens and date");
  assert.equal(h.nodes(nameField)[0].props.value, "", "the name clears after a save");

  keep(2, "Side by side", { size: 1, axis: "row", children: [leaf(0), { size: 2, pane: 1 }] }, 2);
  keep(3, "Six", { size: 1, axis: "row", children: [0, 1, 2, 3, 4, 5].map(leaf) }, 6);
  layouts.set(4, { id: 4, name: "Unreadable", screens: 2, updatedAt: 4, data: "{}" });
  await press("Close saved grids");
  await press("Saved grids");
  assert.equal(tab("Layouts").props["aria-selected"], true, "the dialog opens on the tab shown last");
  assert.equal(modes().at(-1), "layoutList");
  await open("Unreadable");
  assert.match(text(dialog()), /This saved layout cannot be read\./);

  // Fewer places ask first, then close the last screens in reading order; the others go on playing.
  const kept = [0, 2].map(video);
  options.confirm = false;
  await open("Side by side");
  assert.equal(
    h.confirms.at(-1),
    '"Side by side" has 2 screens, and 3 are open. Close the last screen? Add a screen brings closed screens back.',
  );
  assert.ok(dialog(), "a refusal changes nothing");
  assert.deepEqual(playing(), [first, third, fourth]);
  options.confirm = true;
  await open("Side by side");
  assert.equal(dialog(), undefined, "the dialog closes on the layout");
  assert.deepEqual(playing(), [first, third]);
  assert.deepEqual([0, 2].map(video), kept, "the screens that stay keep their players");
  const [left, right] = cells().map(node => node.props.style);
  assert.equal(left.left, 0);
  assert.ok(Math.abs(right.width - 2 * left.width) <= 1, "the layout's sizes come with it");
  assert.match(JSON.stringify(menuItem(h, "grid").label), /Custom grid/);
  assert.deepEqual(session().closed, [1, 3]);
  assert.equal(shape(session().layout), "R(0 2*2 3 1)", "closed screens wait after the last place");

  // Ctrl+Z takes the layout back as one step, and + opens the screen it closed beside the last place.
  await pressKeys(h, "z");
  assert.deepEqual(playing(), [first, third, fourth]);
  await pressKeys(h, "y");
  assert.deepEqual(playing(), [first, third]);
  await press("Add a screen");
  assert.deepEqual(playing(), [first, third, fourth]);
  assert.deepEqual(
    cells().map(node => node.props.style.width),
    [400, 800, 400],
  );

  // More places than the grid holds ask, open the closed screen and grow the grid without dealing again.
  const before = [0, 2, 3].map(video);
  await press("Saved grids");
  await open("Six");
  assert.equal(h.confirms.at(-1), '"Six" has 6 screens, and 3 are open. Add 3 screens? The open screens keep playing.');
  await h.flush();
  assert.equal(players().length, 6);
  assert.deepEqual(playing().slice(0, 4), [first, second, third, fourth], "screen 2 returns to its scene");
  assert.deepEqual([0, 2, 3].map(video), before);
  const grown = h.saved.at(-1).settings;
  assert.deepEqual([grown.rows, grown.columns], [2, 3]);
  const lefts = cells().map(node => node.props.style.left);
  assert.deepEqual(
    lefts.map((_, pane) => pane).sort((a, b) => lefts[a] - lefts[b]),
    [0, 2, 3, 1, 4, 5],
    "the screens take the places in reading order",
  );
  const grownSession = session();
  assert.equal(grownSession.closed, undefined);
  assert.deepEqual(grownSession.deal, { rows: 2, columns: 2 });
  // Ctrl+Z takes the layout back with the grid it grew, and Ctrl+Y brings both again.
  await pressKeys(h, "z");
  assert.deepEqual(playing(), [first, third, fourth]);
  assert.deepEqual([0, 2, 3].map(video), before, "the screens that stay keep their players");
  const smaller = h.saved.at(-1).settings;
  assert.deepEqual([smaller.rows, smaller.columns], [2, 2]);
  await pressKeys(h, "y");
  assert.equal(players().length, 6);
  assert.deepEqual(playing().slice(0, 4), [first, second, third, fourth]);

  // The same number of screens needs no question.
  const asked = h.confirms.length;
  await press("Saved grids");
  await open("Six");
  assert.equal(h.confirms.length, asked);
  assert.equal(dialog(), undefined);

  // Rename, overwrite and delete act on one layout.
  await press("Saved grids");
  await press("Rename Six");
  await submit(-1, "Six wide", node => node.props["aria-label"] === "New name for Six");
  assert.equal(layouts.get(3).name, "Six wide");
  await press("Overwrite Two over one with the current layout");
  assert.match(h.confirms.at(-1), /Replace "Two over one" with the current layout\?/);
  assert.equal(layouts.get(1).screens, 6);
  assert.equal(shape(JSON.parse(layouts.get(1).data).layout), "R(0 1 2 3 4 5)");
  options.confirm = false;
  await press("Delete Unreadable");
  assert.match(h.confirms.at(-1), /Delete the saved layout "Unreadable"\?/);
  assert.ok(layouts.has(4));
  options.confirm = true;
  await press("Delete Unreadable");
  assert.equal(layouts.has(4), false);

  // Back on Grids, its own list loads and the name field names a grid.
  await showTab("Grids");
  assert.equal(modes().at(-1), "gridList");
  assert.equal(h.nodes(node => node.props.placeholder === "Name for this grid").length, 1);
  await h.unmount();

  // Without playing screens, layouts can be listed but not saved or opened.
  const empty = await start({ scenes: [], layouts, settings, localStorage: new Map() });
  activate(empty, "Saved grids");
  await empty.flush();
  empty.nodes(node => node.props?.role === "tab" && text(node) === "Layouts")[0].props.onClick();
  await empty.flush();
  assert.equal(empty.nodes(node => node.type === "form").length, 0);
  assert.equal(
    empty.nodes(node => node.type === "Button" && node.props.ariaLabel === "Open Six wide")[0].props.disabled,
    true,
  );
  await empty.unmount();
}
async function recentGrids() {
  const { text } = require("./ui_harness");
  const SESSION = "multiscreen.session";
  const scenes = Array.from({ length: 12 }, (_, index) => ({
    id: String(index),
    title: "Scene " + index,
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const settings = { rows: 1, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, recentGrids: 2 };
  const grids = new Map();
  const launch = { source: "filter", filter: { sort: "title" }, sceneFilter: {} };
  const open = (extra = {}) => {
    const options = { scenes, grids, settings, ...extra };
    let h = null;
    // Like the real hub, settings read after a save are the saved ones.
    options.loadSettings = () => h?.saved.at(-1)?.settings ?? options.settings;
    return start(options).then(started => {
      h = started;
      h.options = options;
      return h;
    });
  };
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const recentSaves = h => h.operations.filter(operation => operation.args.mode === "gridRecent");
  const recentRows = () => [...grids.values()].filter(row => row.recent);
  const stored = id => JSON.parse(grids.get(id).data);
  const press = async (h, label) => {
    activate(h, label);
    await h.flush();
  };
  const dialog = h => h.nodes(node => node.type === "Dialog" && node.props.ariaLabel === "Saved grids")[0];
  const openButton = (h, name) => h.nodes(node => node.type === "Button" && node.props.ariaLabel === "Open " + name)[0];
  // The screens' own saver runs every 5 seconds, the recent grid's every 30.
  const settle = async h => {
    await h.tick(5000);
    await h.tick(30000);
    await h.flush();
  };

  // A launch saves nothing until it has played a while, then saves one autosave.
  const h = await open({ launch });
  await h.tick(5000);
  assert.equal(recentSaves(h).length, 0, "a playing grid is not written on every change");
  await h.tick(10000);
  assert.equal(recentSaves(h).length, 0, "positions reach the database at most every 30 seconds");
  await h.tick(30000);
  await h.flush();
  assert.equal(recentSaves(h).length, 1);
  assert.equal(recentRows().length, 1);
  const [first] = recentRows();
  assert.deepEqual([first.name, first.rows, first.columns], ["Autosave", 1, 2]);
  assert.deepEqual(
    stored(first.id).session.panes.map(entry => entry.itemId),
    playing(h),
  );
  assert.equal(stored(first.id).session.recent, undefined, "the row's own ID is not part of its screens");

  // Later changes update the same recent grid, and the session remembers which one it is.
  players(h)[0].props.onNext();
  await h.flush();
  pane(h, 0).video.currentTime = 33;
  pane(h, 0).player.emit("timeupdate");
  await settle(h);
  assert.equal(recentRows().length, 1);
  assert.deepEqual(
    stored(first.id).session.panes.map(entry => entry.itemId),
    playing(h),
  );
  assert.equal(stored(first.id).session.panes[0].time, 33);
  assert.equal(JSON.parse(h.localStorage.get(SESSION)).recent, first.id);

  // Hiding the tab writes a pending change at once.
  players(h)[1].props.onNext();
  await h.flush();
  await h.tick(5000);
  const before = recentSaves(h).length;
  h.document.hidden = true;
  h.document.emit("visibilitychange");
  await h.flush();
  assert.equal(recentSaves(h).length, before + 1);
  assert.equal(stored(first.id).session.panes[1].itemId, playing(h)[1]);
  h.document.hidden = false;
  h.document.emit("visibilitychange");

  // Closing the player writes what is still pending.
  players(h)[0].props.onNext();
  await h.flush();
  const closedOn = playing(h);
  await h.unmount();
  await h.flush();
  assert.deepEqual(
    stored(first.id).session.panes.map(entry => entry.itemId),
    closedOn,
  );

  // A reload goes on with the same recent grid; a new launch starts another, and only the newest two stay.
  const reloaded = await open({ localStorage: new Map(h.localStorage) });
  players(reloaded)[1].props.onNext();
  await reloaded.flush();
  await settle(reloaded);
  assert.deepEqual(
    recentRows().map(row => row.id),
    [first.id],
  );
  await reloaded.unmount();
  const second = await open({ launch, localStorage: new Map(reloaded.localStorage) });
  await settle(second);
  await second.unmount();
  const third = await open({ launch, localStorage: new Map(second.localStorage) });
  await settle(third);
  const ids = recentRows().map(row => row.id);
  assert.equal(ids.length, 2);
  assert.ok(!ids.includes(first.id), "the oldest recent grid goes");

  // The dialog numbers autosaves newest first, before the named grids; keeping one names it and stops updating it.
  const byAge = () => recentRows().sort((a, b) => b.updatedAt - a.updatedAt);
  await press(third, "Saved grids");
  assert.match(text(dialog(third)), /Autosaves.*Autosave 1.*\d:\d\d.*Autosave 2.*\d:\d\d/);
  // The search belongs to the named grids, below the autosaves; with none there is nothing to search.
  const sections = () =>
    third
      .nodes(node => node.type === "h3" || node.type === "ul" || node.props?.role === "search")
      .map(node => (node.props.role === "search" ? "search" : node.type === "h3" ? text(node) : "list"));
  assert.deepEqual(sections(), ["Autosaves", "list", "list"]);
  const [newest, oldest] = byAge();
  assert.equal(third.button("Overwrite Autosave 1 with the current screens"), undefined);
  await press(third, "Keep Autosave 1 as a saved grid");
  const field = third.nodes(
    node => node.type === "input" && node.props["aria-label"] === "Name to keep Autosave 1 under",
  )[0];
  assert.equal(field.props.value, "", "an autosave is kept under a name of your own");
  field.props.onChange({ target: { value: "Favourite pair" } });
  await third.flush();
  third
    .nodes(node => node.type === "form")
    .at(-1)
    .props.onSubmit({ preventDefault() {} });
  await third.flush();
  assert.deepEqual([grids.get(newest.id).name, grids.get(newest.id).recent], ["Favourite pair", false]);
  assert.match(text(dialog(third)), /Autosave 1.*Saved.*Favourite pair/);
  assert.deepEqual(sections(), ["Autosaves", "list", "Saved", "list"]);
  const others = [901, 902, 903, 904, 905];
  for (const id of others) grids.set(id, { id, name: "Pair " + id, rows: 1, columns: 2, data: "{}", updatedAt: 1 });
  await press(third, "Close saved grids");
  await press(third, "Saved grids");
  assert.deepEqual(sections(), ["Autosaves", "list", "Saved", "search", "list"], "the search follows the autosaves");
  for (const id of others) grids.delete(id);
  assert.ok(openButton(third, "Autosave 1"), "the other autosave moves up to 1");
  assert.equal(openButton(third, "Autosave 2"), undefined);
  const kept = grids.get(newest.id).data;
  players(third)[0].props.onNext();
  await third.flush();
  await settle(third);
  assert.equal(grids.get(newest.id).data, kept, "a kept grid is never overwritten automatically");
  assert.equal(recentRows().length, 2, "the session starts a new recent grid instead");

  // A grid opened from a named one plays on as a new autosave.
  await press(third, "Close saved grids");
  await press(third, "Saved grids");
  openButton(third, "Favourite pair").props.onClick();
  await third.flush();
  await third.flush();
  await settle(third);
  const opened = byAge()[0];
  assert.ok(![newest.id, oldest.id].includes(opened.id));
  assert.equal(opened.name, "Autosave");

  // Opening an autosave goes on updating that one, and it becomes Autosave 1.
  await press(third, "Saved grids");
  const resumed = byAge()[1];
  openButton(third, "Autosave 2").props.onClick();
  await third.flush();
  await third.flush();
  const count = grids.size;
  players(third)[1].props.onNext();
  await third.flush();
  await settle(third);
  assert.equal(grids.size, count);
  assert.equal(stored(resumed.id).session.panes[1].itemId, playing(third)[1]);
  assert.equal(byAge()[0].id, resumed.id);

  // Keeping an autosave under a saved grid's name, written another way, asks first and replaces only that grid.
  await press(third, "Saved grids");
  await press(third, "Keep Autosave 2 as a saved grid");
  third
    .nodes(node => node.type === "input" && node.props["aria-label"] === "Name to keep Autosave 2 under")[0]
    .props.onChange({ target: { value: " favourite  PAIR " } });
  await third.flush();
  third
    .nodes(node => node.type === "form")
    .at(-1)
    .props.onSubmit({ preventDefault() {} });
  await third.flush();
  assert.equal(third.confirms.at(-1), 'Replace "Favourite pair" with this autosave?');
  assert.equal(third.operations.findLast(operation => operation.args.mode === "gridKeep").args.replaceId, newest.id);
  assert.equal(grids.has(newest.id), false);
  assert.equal(grids.get(opened.id).recent, false);
  await third.unmount();

  // With 0 recent grids nothing is saved, and the list drops the ones there were.
  const off = await open({ launch, settings: { ...settings, recentGrids: 0 } });
  await settle(off);
  assert.equal(recentSaves(off).length, 0);
  await press(off, "Saved grids");
  assert.equal(recentRows().length, 0);
  assert.equal(off.operations.find(operation => operation.args.mode === "gridList").args.keepRecent, 0);
  assert.doesNotMatch(text(dialog(off)), /Autosave/);
  await off.unmount();
  assert.equal(recentSaves(off).length, 0);
}
async function gridPerAddress() {
  // One Stash at two addresses, as through an HTTPS proxy and at localhost. Each browser keeps the session played
  // there, and each address its own grid size in Stash's database, so neither undoes the other's screens.
  const scenes = Array.from({ length: 20 }, (_, index) => ({
    id: String(index + 1),
    title: "Scene " + (index + 1),
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  let settings = {
    rows: 2,
    columns: 2,
    sceneOrder: "list",
    randomStart: false,
    loopScenes: false,
    recentGrids: 0,
    fitVideos: false,
  };
  const sideBySide = { size: 1, axis: "row", children: [0, 1, 2].map(pane => ({ size: 1, pane })) };
  const layouts = new Map([
    [1, { id: 1, name: "Three side by side", screens: 3, updatedAt: 1, data: JSON.stringify({ layout: sideBySide }) }],
  ]);
  const PROXY = "https://stash.example.test",
    LOCAL = "http://localhost:9999";
  const gridSizes = new Map(),
    grids = new Map();
  const browsers = { [PROXY]: new Map(), [LOCAL]: new Map() };
  // Like the real hub, every address reads the settings saved last.
  const open = origin =>
    start({ scenes, layouts, grids, gridSizes, origin, localStorage: browsers[origin], loadSettings: () => settings });
  const players = h => h.nodes(node => node.type === "native-player");
  const playing = h => players(h).map(node => node.props.scene.id);
  const grid = h => JSON.stringify(menuItem(h, "grid").label);
  const click = async (h, predicate) => {
    h.nodes(predicate)[0].props.onClick();
    await h.flush();
  };
  const saved = origin => JSON.parse(browsers[origin].get("multiscreen.session"));
  const pane = (h, index) =>
    [...h.media].find(([address, media]) => address.includes("ms-native-" + index) && media.video.isConnected)[1];
  const showGrids = async h => {
    activate(h, "Saved grids");
    await h.flush();
    await click(h, node => node.props?.role === "tab" && text(node) === "Grids");
  };

  // Through the proxy, a saved layout puts three screens side by side and closes the fourth.
  const proxy = await open(PROXY);
  assert.deepEqual(gridSizes.get(PROXY), { rows: 2, columns: 2 }, "an address keeps the grid it first opens with");
  activate(proxy, "Saved grids");
  await proxy.flush();
  await click(proxy, node => node.props?.role === "tab" && text(node) === "Layouts");
  await click(proxy, node => node.type === "Button" && node.props.ariaLabel === "Open Three side by side");
  assert.deepEqual(playing(proxy), ["1", "2", "3"]);
  assert.match(grid(proxy), /Custom grid/);
  proxy.window.emit("pagehide");
  await proxy.unmount();
  assert.deepEqual([saved(PROXY).grid, saved(PROXY).closed], [{ rows: 2, columns: 2 }, [3]]);

  // At localhost, with a session of its own, a 4 × 4 grid becomes that address's grid.
  const local = await open(LOCAL);
  assert.equal(players(local).length, 4);
  local.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""))[3 * 6 + 3].props.onClick();
  await local.flush();
  await click(local, node => node.type === "Button" && text(node) === "Change grid");
  await local.flush();
  settings = local.saved.at(-1).settings;
  assert.equal(players(local).length, 16);
  local.window.emit("pagehide");
  await local.unmount();
  assert.deepEqual(gridSizes.get(LOCAL), { rows: 4, columns: 4 });
  assert.deepEqual(gridSizes.get(PROXY), { rows: 2, columns: 2 }, "the proxy keeps its grid");

  // Back through the proxy, its own grid and layout return with the same screens, which are kept as a named grid;
  // localhost keeps its 4 × 4.
  const back = await open(PROXY);
  assert.deepEqual(playing(back), ["1", "2", "3"]);
  assert.match(grid(back), /Custom grid/);
  pane(back, 0).video.currentTime = 42;
  pane(back, 0).player.emit("timeupdate");
  await showGrids(back);
  back.nodes(node => node.props.placeholder === "Name for this grid")[0].props.onChange({ target: { value: "Trio" } });
  await back.flush();
  back.nodes(node => node.type === "form")[0].props.onSubmit({ preventDefault() {} });
  await back.flush();
  assert.deepEqual(
    [...grids.values()].map(row => row.name),
    ["Trio"],
  );
  back.window.emit("pagehide");
  await back.unmount();
  const localAgain = await open(LOCAL);
  assert.equal(players(localAgain).length, 16);
  assert.match(grid(localAgain), /4 × 4/);
  await localAgain.unmount();

  // A session goes on in its own grid, with its layout and closed screens, when another tab chose one since.
  gridSizes.set(PROXY, { rows: 4, columns: 4 });
  const resumed = await open(PROXY);
  assert.deepEqual(playing(resumed), ["1", "2", "3"]);
  assert.match(grid(resumed), /Custom grid/);
  assert.equal(pane(resumed, 0).video.currentTime, 42, "the queue resumes where it was");
  resumed.window.emit("pagehide");
  await resumed.unmount();
  assert.deepEqual([saved(PROXY).grid, saved(PROXY).closed], [{ rows: 2, columns: 2 }, [3]]);
  assert.deepEqual(gridSizes.get(PROXY), { rows: 4, columns: 4 }, "resuming chooses no grid");
  // Saved without its grid, as before grids were recorded, it opens every screen in the address's.
  const { grid: _grid, ...ungridded } = saved(PROXY);
  browsers[PROXY].set("multiscreen.session", JSON.stringify(ungridded));
  const stale = await open(PROXY);
  assert.equal(players(stale).length, 16);
  assert.doesNotMatch(grid(stale), /Custom grid/);

  // Opening the named grid brings its grid, layout and closed screen back, and makes that grid the proxy's again.
  await showGrids(stale);
  await click(stale, node => node.type === "Button" && node.props.ariaLabel === "Open Trio");
  await stale.flush();
  assert.deepEqual(playing(stale), ["1", "2", "3"]);
  assert.match(grid(stale), /Custom grid/);
  assert.deepEqual(gridSizes.get(PROXY), { rows: 2, columns: 2 });
  assert.deepEqual(gridSizes.get(LOCAL), { rows: 4, columns: 4 }, "localhost keeps its grid");
  await stale.unmount();

  // When this address's grid cannot be read, the grid chosen last anywhere plays, and a setting changed here
  // leaves the address's own grid as it was.
  const unread = await start({
    scenes,
    gridSizes,
    origin: PROXY,
    localStorage: new Map(),
    loadSettings: () => settings,
    gridSizeFails: ["gridSizeGet"],
  });
  assert.equal(players(unread).length, 16);
  toggleFit(unread);
  await unread.flush();
  assert.equal(unread.saved.at(-1).settings.fitVideos, true);
  assert.deepEqual(unread.notices, [], "the setting is saved");
  assert.deepEqual(gridSizes.get(PROXY), { rows: 2, columns: 2 });
  await unread.unmount();
}
/** Two tabs of one browser: each reloads to its own screens and grid, and a new tab continues the last save. */
async function tabsKeepTheirScreens() {
  const SESSION = "multiscreen.session";
  const scenes = Array.from({ length: 20 }, (_, index) => ({
    id: String(index + 1),
    title: "Scene " + (index + 1),
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const settings = {
    rows: 1,
    columns: 2,
    sceneOrder: "list",
    splitScenes: false,
    avoidDuplicates: false,
    randomStart: false,
    fitVideos: false,
    recentGrids: 0,
  };
  const browser = { localStorage: new Map(), gridSizes: new Map() };
  const open = extra =>
    start({
      scenes,
      settings,
      ...browser,
      graphql: async (_query, variables) => {
        const rows = variables.ids ? scenes.filter(scene => variables.ids.includes(scene.id)) : scenes;
        return { findScenes: { count: rows.length, scenes: rows } };
      },
      ...extra,
    });
  const select = (...selectedIds) => ({ launch: { source: "selection", selectedIds } });
  const ids = h => h.nodes(node => node.type === "native-player").map(node => node.props.scene.id);
  const ORIGIN = "http://localhost:9999";
  const size = (rows, columns) => ({ rows, columns });
  /** Reloads a tab; the other one saves while it loads. */
  const reload = async (h, other) => {
    h.window.emit("pagehide");
    if (other) {
      const player = [...other.media.values()].find(value => value.video.isConnected).player;
      player.emit("timeupdate");
      await other.tick(5000);
    }
    const next = await open({ storage: new Map(h.storage) });
    await h.unmount();
    return next;
  };

  let a = await open(select("1", "2", "3", "4"));
  await a.tick(5000);
  let b = await open(select("11", "12", "13", "14"));
  await b.tick(5000);
  const inA = ids(a),
    inB = ids(b);
  assert.notDeepEqual(inA, inB);

  // A has nothing new to save, and B saved last.
  a = await reload(a);
  assert.deepEqual(ids(a), inA, "a paused tab returns to its own screens");
  a = await reload(a, b);
  assert.deepEqual(ids(a), inA, "also when the other tab saves while it loads");
  b = await reload(b, a);
  assert.deepEqual(ids(b), inB);

  // A dropped card grows B's grid, which becomes the address's. Each tab still reloads to its own.
  await linkDrag("/scenes/9").drop(b, 1, "right");
  await b.flush();
  assert.deepEqual(ids(b), [...inB, "9"]);
  await b.tick(5000);
  const grown = browser.gridSizes.get(ORIGIN);
  assert.ok(grown.rows * grown.columns > 2, "the drop grew the grid");
  a = await reload(a, b);
  assert.deepEqual(ids(a), inA, "the other tab's grid leaves this one as it was");
  await a.tick(5000);
  assert.deepEqual(JSON.parse(a.storage.get(SESSION)).grid, size(1, 2));
  b = await reload(b, a);
  assert.deepEqual(ids(b), [...inB, "9"], "the new screen is still there");
  assert.deepEqual(browser.gridSizes.get(ORIGIN), grown, "reloading chooses no grid");

  // A new tab has no session yet, so it continues the one saved last, in that session's grid.
  for (const [last, screens] of [
    [b, [...inB, "9"]],
    [a, inA],
  ]) {
    const player = [...last.media.values()].find(value => value.video.isConnected).player;
    player.emit("timeupdate");
    await last.tick(5000);
    const fresh = await open();
    assert.deepEqual(ids(fresh), screens);
    await fresh.unmount();
  }

  // A launch in a tab replaces what it had, and starts with the address's grid.
  a.window.emit("pagehide");
  const launched = await open({ storage: new Map(a.storage), ...select("5", "6", "7", "8") });
  assert.equal(ids(launched).length, grown.rows * grown.columns);
  assert.ok(ids(launched).every(id => ["5", "6", "7", "8"].includes(id)));
  await launched.unmount();
  await a.unmount();
  await b.unmount();

  // A grid chosen while nothing plays is saved too, though it has the same screens.
  const turned = await open({ gridSizes: new Map(), ...select("1", "2", "3", "4") });
  await turned.tick(5000);
  assert.deepEqual(JSON.parse(turned.storage.get(SESSION)).grid, size(1, 2));
  turned.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""))[6].props.onClick();
  await turned.flush();
  turned.nodes(node => node.type === "Button" && text(node) === "Change grid")[0].props.onClick();
  await turned.flush();
  await turned.tick(5000);
  assert.deepEqual(JSON.parse(turned.storage.get(SESSION)).grid, size(2, 1));
  await turned.unmount();

  // Without room for the tab's own copy, the older one goes, so the shared save is what a reload finds.
  const full = await open({ storage: new Map(), ...select("1", "2", "3", "4") });
  await full.tick(5000);
  full.window.sessionStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  full.nodes(node => node.type === "native-player")[0].props.onNext();
  await full.flush();
  await full.tick(5000);
  assert.equal(full.storage.has(SESSION), false);
  const kept = ids(full);
  const after = await reload(full);
  assert.deepEqual(ids(after), kept);
  assert.deepEqual(after.errors, []);
  await after.unmount();
}
async function twoTabsSaveInTurn() {
  // Two tabs open at once, at two addresses of one Stash. A change saved in one leaves the other free to save its
  // own, and neither undoes the other's.
  const scenes = Array.from({ length: 20 }, (_, index) => ({
    id: String(index + 1),
    title: "Scene " + (index + 1),
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const store = {
    revision: 1,
    settings: { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false },
  };
  const PROXY = "https://stash.example.test",
    LOCAL = "http://localhost:9999";
  const gridSizes = new Map();
  const open = origin => start({ scenes, gridSizes, origin, localStorage: new Map(), settingsStore: store });
  const players = h => h.nodes(node => node.type === "native-player");
  const stored = () => {
    const { rows, columns, sceneOrder, fitVideos } = store.settings;
    return { rows, columns, sceneOrder, fitVideos };
  };
  const proxy = await open(PROXY);
  const local = await open(LOCAL);

  // Localhost chooses 4 x 4 and the scene order; the proxy then changes the fit, and every change stays.
  local.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""))[3 * 6 + 3].props.onClick();
  await local.flush();
  local.nodes(node => node.type === "Button" && text(node) === "Change grid")[0].props.onClick();
  await local.flush();
  shuffleWith(local, "random");
  await local.flush();
  assert.deepEqual(stored(), { rows: 4, columns: 4, sceneOrder: "random", fitVideos: false });
  toggleFit(proxy);
  await proxy.flush();
  assert.deepEqual(proxy.notices, [], "the proxy's change is saved");
  assert.deepEqual(stored(), { rows: 4, columns: 4, sceneOrder: "random", fitVideos: true });
  assert.equal(players(proxy).length, 4, "the proxy keeps its own grid and order");
  assert.equal(fitOn(proxy), true);
  assert.deepEqual(gridSizes.get(PROXY), { rows: 2, columns: 2 });

  // Its next change, with nothing saved elsewhere meanwhile, keeps localhost's choices too.
  toggleFit(proxy);
  await proxy.flush();
  assert.deepEqual(stored(), { rows: 4, columns: 4, sceneOrder: "random", fitVideos: false });

  // And localhost saves after the proxy without losing the proxy's change.
  shuffleWith(local, "list");
  await local.flush();
  assert.deepEqual(local.notices, []);
  assert.deepEqual(stored(), { rows: 4, columns: 4, sceneOrder: "list", fitVideos: false });
  assert.deepEqual(gridSizes.get(LOCAL), { rows: 4, columns: 4 });
  await proxy.unmount();
  await local.unmount();
}
async function addressGridSaves() {
  // This address's grid is saved after the settings, and read after any save still under way.
  const scenes = Array.from({ length: 20 }, (_, index) => ({
    id: String(index + 1),
    title: "Scene " + (index + 1),
    paths: { stream: "/" + index },
    files: [{ duration: 100 }],
  }));
  const settings = { rows: 2, columns: 2, sceneOrder: "list", randomStart: false, loopScenes: false, fitVideos: false };
  const ORIGIN = "https://stash.example.test";
  const players = h => h.nodes(node => node.type === "native-player");
  const changeTo4x4 = async h => {
    h.nodes(node => /^ms-grid-square\b/.test(node.props.className ?? ""))[3 * 6 + 3].props.onClick();
    await h.flush();
    h.nodes(node => node.type === "Button" && text(node) === "Change grid")[0].props.onClick();
    await h.flush();
  };

  // Retry while a new grid is still saving shows that grid, not the one saved before it.
  const gridSizes = new Map();
  const options = { scenes, gridSizes, origin: ORIGIN, holdSaves: true, settingsStore: { revision: 1, settings } };
  const h = await start(options);
  assert.deepEqual(gridSizes.get(ORIGIN), { rows: 2, columns: 2 });
  options.graphql = () => Promise.reject(new Error("Stash is restarting"));
  await changeTo4x4(h);
  const failed = h.nodes(node => node.type === "StateView")[0];
  assert.equal(failed?.props.title, "Could not load DirtyMultiscreen");
  options.graphql = undefined;
  failed.props.actions.props.onClick();
  await h.flush();
  h.heldSaves.shift()();
  await h.flush();
  await h.flush();
  assert.deepEqual(gridSizes.get(ORIGIN), { rows: 4, columns: 4 });
  assert.equal(players(h).length, 16);
  assert.deepEqual(h.notices, []);
  await h.unmount();

  // When this address's grid cannot be saved, only a grid change says so: the first open and other settings go on.
  const unsaved = await start({
    scenes,
    gridSizes: new Map(),
    origin: ORIGIN,
    settings,
    gridSizeFails: ["gridSizeSave"],
  });
  assert.equal(players(unsaved).length, 4);
  toggleFit(unsaved);
  await unsaved.flush();
  assert.equal(unsaved.saved.at(-1).settings.fitVideos, true);
  assert.deepEqual(unsaved.notices, []);
  await changeTo4x4(unsaved);
  assert.equal(players(unsaved).length, 16, "the grid applies to this session");
  assert.match(unsaved.notices.at(-1)?.message ?? "", /Could not save the grid/);
  await unsaved.unmount();
}
/** Cards dragged from other Stash tabs play on the screen they are dropped on. */
/** Stash cancels every drag of its cards, so links a Multiscreen can play are kept from it, except while selecting. */
async function draggedCards() {
  const h = await start({ scenes: [], path: "/scenes" });
  class Element {
    constructor(path, { card = true, selecting = false } = {}) {
      Object.assign(this, { href: "http://localhost:9999" + path, card, selecting });
    }
    closest(selector) {
      if (selector === ".grid-card a[href]") return this.card ? this : null;
      assert.equal(selector, '[draggable="true"]');
      return this.selecting ? {} : null;
    }
  }
  h.context.Element = Element;
  const kept = target => {
    let stopped = false;
    const event = { target, stopPropagation: () => (stopped = true), preventDefault: () => assert.fail() };
    h.document.emit("dragstart", event);
    return stopped;
  };
  for (const path of [
    "/scenes/1?qsort=date&qfp=1",
    "/scenes/1?t=12",
    "/performers/7",
    "/studios/2",
    "/tags/3",
    "/groups/4",
  ])
    assert.equal(kept(new Element(path)), true, path);
  assert.equal(kept(new Element("/scenes/1", { selecting: true })), false, "dragging still selects cards");
  assert.equal(kept(new Element("/images/1")), false, "a card no Multiscreen can play stays Stash's");
  assert.equal(kept(new Element("/scenes/1", { card: false })), false);
  assert.equal(kept({}), false, "selected text is no card");
  await h.unmount();
}
async function droppedLinks() {
  const scene = (id, performer) => ({
    id,
    title: `Scene ${id}`,
    paths: { stream: `/${id}` },
    performers: performer ? [{ id: performer, name: performer }] : [],
  });
  const session = [scene("1"), scene("2")];
  const ofPerformer = Array.from({ length: 12 }, (_, index) => scene(String(100 + index), "7"));
  const listed = Array.from({ length: 14 }, (_, index) => scene(String(200 + index)));
  const all = [...session, ...ofPerformer, ...listed, { ...scene("300"), files: [{ duration: 60 }] }];
  const h = await start({
    scenes: all,
    settings: { rows: 1, columns: 2, sceneOrder: "list", avoidDuplicates: true, randomStart: false, skipSeen: false },
    launch: { source: "selection", selectedIds: ["1", "2"] },
    graphql: (query, variables) => {
      if (variables.ids) {
        const scenes = all.filter(item => variables.ids.includes(item.id));
        return { findScenes: { count: scenes.length, scenes } };
      }
      const { page, per_page: size } = variables.filter;
      const criteria = variables.scene_filter ?? {};
      const matches = criteria.performers
        ? ofPerformer.filter(item => criteria.performers.value.includes(item.performers[0].id))
        : criteria.organized
          ? listed
          : [];
      const scenes = size < 0 ? matches : matches.slice((page - 1) * size, page * size);
      return { findScenes: { count: matches.length, scenes } };
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const ids = () => players().map(node => node.props.scene.id);
  const drop = (index, path, side = "center", options) => linkDrag(path).drop(h, index, side, options);
  const reader = () => h.nodes(node => node.type === "NativeSceneFilter")[0];
  const report = async (query, find, criteria) => {
    reader().props.onChange({ query, find, scene: criteria });
    await h.flush();
  };
  const next = async index => {
    players()[index].props.onNext();
    await h.flush();
  };
  assert.deepEqual(ids(), ["1", "2"]);

  // Only links show where they can go, and only while they are over the grid.
  const targets = () => h.nodes(node => node.props?.className === "ms-drop-target").length;
  const text = browserDrag();
  text.data.set("text/plain", "words");
  await assert.rejects(text.over(h, 0));
  assert.equal(targets(), 0);
  const over = linkDrag("/performers/7");
  assert.deepEqual(await over.over(h, 0), ["top", "right", "bottom", "left", "center"]);
  assert.equal(over.dataTransfer.dropEffect, "copy");
  await over.leave(h);
  assert.equal(targets(), 0);
  // Outside the grid, as over the menu, a link is refused rather than opened.
  await over.over(h, 0);
  const gap = {
    target: {},
    dataTransfer: over.dataTransfer,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  h.document.emit("dragover", gap);
  await h.flush();
  assert.deepEqual([targets(), gap.defaultPrevented], [0, undefined]);
  h.nodes(node => /^ms-route/.test(node.props?.className || ""))[0].props.onDragOver(gap);
  assert.deepEqual([gap.defaultPrevented, gap.dataTransfer.dropEffect], [true, "none"]);

  // A performer brings all their scenes, past the end of the first page.
  assert.equal(await drop(0, "/performers/7"), "Play on screen 1");
  assert.deepEqual(ids(), ["100", "2"], "the other screen goes on");
  for (let step = 0; step < 10; step++) await next(0);
  assert.deepEqual(ids(), ["110", "2"]);
  assert.equal(await drop(0, "/performers/7", null), "Play on screen 1", "anywhere on a screen plays it there");
  // A screen's performer button is dragged like that performer's card.
  const portrait = browserDrag();
  h.nodes(node => node.props?.className === "ms-performer-drag")[0].props.onDragStart(portrait);
  assert.equal(portrait.data.get("text/uri-list"), "http://localhost:9999/performers/7");
  assert.equal(await portrait.drop(h, 1), "Play on screen 2");
  assert.deepEqual(ids(), ["100", "101"], "a second screen starts on a scene that is not already playing");

  // A scene from a list plays at once and goes on through that list, from its own place in it.
  await drop(1, "/scenes/211?qsort=title&qfc=organized&qfp=1");
  assert.deepEqual(ids(), ["100", "101"], "the screen goes on until the list is read");
  await report("sortby=date", { sort: "date", direction: "DESC" }, {});
  assert.deepEqual(ids(), ["100", "101"], "Stash's default filter is not the list's");
  await report("sortby=title&c=organized", { sort: "title", direction: "ASC" }, { organized: true });
  assert.deepEqual(ids(), ["100", "211"]);
  assert.equal(reader(), undefined, "the reader leaves once it is done");
  await next(1);
  assert.deepEqual(ids(), ["100", "212"]);
  players()[1].props.onPrevious();
  await h.flush();
  players()[1].props.onPrevious();
  await h.flush();
  assert.deepEqual(ids(), ["100", "210"]);

  // A drop that replaces one still being read does not wait for it.
  await drop(1, "/scenes?c=slow&sortby=title");
  await drop(1, "/scenes?c=organized&sortby=title");
  await report("sortby=title&c=organized", { sort: "title", direction: "ASC" }, { organized: true });
  assert.deepEqual(ids(), ["100", "200"]);
  assert.equal(reader(), undefined);
  await pressKeys(h, "z");
  assert.deepEqual(ids(), ["100", "210"]);

  // Links read together do not take each other's filter.
  await drop(0, "/scenes?c=organized&sortby=title");
  await drop(1, "/scenes/213?qsort=title&qfc=organized&qfp=1");
  assert.equal(h.nodes(node => node.type === "NativeSceneFilter").length, 1);
  await report("sortby=title&c=organized", { sort: "title", direction: "ASC" }, { organized: true });
  await report("sortby=title&c=organized", { sort: "title", direction: "ASC" }, { organized: true });
  assert.deepEqual(ids(), ["200", "213"]);

  // A marker's link starts its scene there, and Next returns to the queue the screen had.
  await drop(0, "/scenes/300?t=42");
  assert.equal(ids()[0], "300");
  assert.ok(
    [...h.media.values()].some(pair => pair.video.isConnected && pair.video.currentTime === 42),
    "the marker's time is where its scene starts",
  );
  await next(0);
  assert.equal(ids()[0], "201");

  // A list Stash never reads still leaves the scene.
  await drop(0, "/scenes/205?qsort=title&qfc=organized&qfp=1");
  await h.tick(10000);
  assert.equal(ids()[0], "205");

  h.notices.length = 0;
  await drop(0, "/images/5");
  await drop(0, "/performers/8");
  assert.equal(ids()[0], "205", "nothing to play changes nothing");
  assert.deepEqual(
    h.notices.map(notice => notice.tone),
    ["error", "error"],
  );

  // An arrow opens another screen that plays what was dropped, and leaves the others alone.
  const open = () => h.nodes(node => node.props?.["data-ms-screen"] !== undefined);
  const held = ids();
  assert.equal(await drop(1, "/performers/7", "left"), "New screen left of screen 2");
  await h.flush();
  assert.deepEqual(ids(), [...held, "100"]);
  const boxes = open().map(node => node.props.style);
  assert.ok(boxes[2].left < boxes[1].left && boxes[2].left > boxes[0].left, "on the side that was chosen");
  await next(2);
  assert.equal(ids()[2], "101", "with its own queue");
  await pressKeys(h, "z");
  assert.deepEqual(ids(), held, "Ctrl+Z takes the screen away again");

  // A list still being read keeps its place, and the screen opens on the scene itself.
  const status = () => h.nodes(node => node.props?.className === "ms-drop-status").map(() => dropStatus(h));
  assert.equal(
    await drop("grid", "/scenes/211?qsort=title&qfc=organized&qfp=1", "bottom", { beside: 0 }),
    "New screen at the bottom of the grid",
  );
  assert.deepEqual(status(), ["Loading what you dropped…"]);
  assert.deepEqual(ids(), held);
  await report("sortby=title&c=organized", { sort: "title", direction: "ASC" }, { organized: true });
  await h.flush();
  assert.deepEqual(status(), []);
  assert.deepEqual(ids(), [...held, "211"]);
  await next(2);
  assert.equal(ids()[2], "212", "from its place in that list");

  await pressKeys(h, "z");
  assert.deepEqual(ids(), held);

  // Cards dropped in a row open one after another, each with a video of its own; Ctrl+Z gives up one still loading.
  await drop(0, "/scenes/213?qsort=title&qfc=organized&qfp=1", "left");
  await drop(1, "/performers/7", "right");
  await drop(1, "/performers/7", "right");
  await drop(1, "/performers/7", "bottom");
  assert.equal(status().length, 4);
  assert.deepEqual(ids(), held);
  await pressKeys(h, "z");
  assert.equal(status().length, 3);
  await report("sortby=title&c=organized", { sort: "title", direction: "ASC" }, { organized: true });
  for (let round = 0; round < 4; round++) await h.flush();
  assert.deepEqual(status(), []);
  assert.equal(ids().length, 5);
  assert.deepEqual([...ids()].sort(), [...held, "213", "100", "101"].sort());
  for (let step = 0; step < 3; step++) await pressKeys(h, "z");
  assert.deepEqual(ids(), held, "each is a step of its own");
  // Giving up the only one leaves the screens and what can be redone alone.
  await drop(0, "/scenes/213?qsort=title&qfc=organized&qfp=1", "left");
  await pressKeys(h, "z");
  assert.deepEqual([status(), reader(), ids()], [[], undefined, held]);
  await pressKeys(h, "y");
  assert.equal(ids().length, 3);

  // A scene without a list starts at its time and goes on through the session's own queue.
  await drop(0, "/scenes/300?t=42", "top");
  await h.flush();
  assert.equal(ids()[3], "300");
  assert.ok([...h.media.values()].some(pair => pair.video.isConnected && pair.video.currentTime === 42));
  await next(3);
  assert.ok(["1", "2"].includes(ids()[3]));

  // Nothing to play opens nothing.
  h.notices.length = 0;
  const before = ids();
  await drop(0, "/performers/8", "right");
  await h.flush();
  assert.deepEqual(ids(), before);
  assert.deepEqual([status(), h.notices.map(notice => notice.tone)], [[], ["error"]]);
  assert.deepEqual(h.errors, []);
  await h.unmount();

  // A full grid still plays a link on any of its screens.
  const full = await start({ scenes: all, settings: { rows: 6, columns: 6, sceneOrder: "list" } });
  assert.deepEqual(await linkDrag("/performers/7").over(full, 0), ["center"]);
  await full.unmount();
}

/** A screen dragged to another Multiscreen, or inside one, adds a screen there that plays on through its whole queue. */
async function screenMoves() {
  const scene = id => ({ id, title: `Scene ${id}`, paths: { stream: `/${id}` }, files: [{ duration: 60 }] });
  const scenes = Array.from({ length: 40 }, (_, index) => scene(String(index + 1)));
  const open = (launch, settings = {}) =>
    start({
      scenes,
      settings: {
        rows: 1,
        columns: 2,
        sceneOrder: "list",
        splitScenes: true,
        avoidDuplicates: false,
        randomStart: false,
        skipSeen: false,
        fitVideos: false,
        ...settings,
      },
      launch,
      graphql: (query, variables) => {
        const { page = 1, per_page: size = -1 } = variables.filter ?? {};
        const matches = variables.ids ? scenes.filter(item => variables.ids.includes(item.id)) : scenes;
        const rows = size < 0 ? matches : matches.slice((page - 1) * size, page * size);
        return { findScenes: { count: matches.length, scenes: rows } };
      },
    });
  // The whole library in its own order, 16 scenes a page, so the first screen has every other scene.
  const first = await open({ source: "filter", filter: { sort: "title", direction: "ASC" }, sceneFilter: {} });
  const second = await open({ source: "selection", selectedIds: ["5", "6"] });
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      await first.flush();
      await second.flush();
    }
  };
  const ids = h => h.nodes(node => node.type === "native-player").map(node => node.props.scene.id);
  const cell = (h, index) => h.nodes(node => node.props?.["data-ms-screen"] === index)[0].props;
  const buttons = h => h.nodes(node => node.type === "NavLink" && /^Open scene page/.test(node.props["aria-label"]));
  const next = async (h, index) => {
    h.nodes(node => node.type === "native-player")[index].props.onNext();
    await settle();
  };
  const COPY = { ctrlKey: true };
  const lift = (from, index, by = "button") => {
    const drag = browserDrag();
    const dragged = by === "picture" ? cell(from, index) : buttons(from)[index].props;
    const source = { querySelector: () => null, closest: () => null };
    const event = { dataTransfer: drag.dataTransfer, target: source, currentTarget: source };
    dragged.onDragStart(event);
    return { ...drag, end: () => dragged.onDragEnd(event) };
  };
  /** The window the drag began in only hears how it ended. */
  const drag = async (from, index, to, pane, side, options, by) => {
    const lifted = lift(from, index, by);
    const status = await lifted.drop(to, pane, side, options);
    lifted.end();
    await settle();
    return status;
  };
  /** The open screens' scenes, from left to right and from top to bottom. */
  const shown = h =>
    h
      .nodes(node => node.props?.["data-ms-screen"] !== undefined)
      .map(node => ({ index: node.props["data-ms-screen"], ...node.props.style }))
      .sort((one, two) => one.top - two.top || one.left - two.left)
      .map(({ index, width, height }) => [
        ids(h)[
          h
            .nodes(node => node.props?.["data-ms-screen"] !== undefined)
            .findIndex(node => node.props["data-ms-screen"] === index)
        ],
        width,
        height,
      ]);
  const playingAt = (h, seconds) =>
    [...h.media.values()].filter(pair => pair.video.isConnected && pair.video.currentTime === seconds).length;
  assert.deepEqual(ids(first), ["1", "2"]);
  assert.deepEqual(ids(second), ["5", "6"]);
  await next(first, 0);
  assert.deepEqual(ids(first), ["3", "2"]);
  const pair = [...first.media.values()].filter(value => value.video.isConnected).pop();
  pair.video.currentTime = 33.5;
  pair.player.emit("timeupdate");

  // Another Multiscreen's screen gets the same guide as one of this grid.
  const lifted = lift(first, 0);
  assert.equal(
    lifted.data.get("text/uri-list"),
    "http://localhost:9999/scenes/3?t=33.50",
    "elsewhere it is an ordinary link",
  );
  assert.deepEqual(await lifted.over(second, 1), ["top", "right", "bottom", "left", "center"]);
  assert.ok(["top", "right", "bottom", "left"].every(side => dropTarget(second, "grid", side)));
  await lifted.leave(second);
  assert.equal(dropTarget(second, 1, "center"), undefined, "leaving the window puts the targets away");
  lifted.end();
  assert.deepEqual([...ids(first), ...ids(second)], ["3", "2", "5", "6"], "everything plays on until the drop");

  // Its title follows the pointer, whether the picture or the button is dragged, and leaves the page again.
  const added = [];
  const element = () => ({ append: (...nodes) => added.push(...nodes), remove: () => added.push("removed") });
  first.document.createElement = element;
  first.document.body = element();
  for (const by of ["picture", "button"]) {
    added.length = 0;
    const cards = [];
    const { dataTransfer } = browserDrag();
    dataTransfer.setDragImage = card => cards.push(card);
    const source = { closest: selector => selector === "[data-ms-screen]" && { querySelector: () => null } };
    const dragged = by === "picture" ? cell(first, 0) : buttons(first)[0].props;
    dragged.onDragStart({ dataTransfer, target: source, currentTarget: source });
    assert.equal(added[0].textContent, "Scene 3");
    assert.deepEqual([cards.length, added.at(-1) === cards[0]], [1, true], "the card is in the page when it is taken");
    await first.tick(0);
    assert.equal(added.at(-1), "removed");
    dragged.onDragEnd({ dataTransfer, target: source, currentTarget: source });
  }

  // With Ctrl it adds a screen and leaves both Multiscreens' other screens alone.
  assert.equal(await drag(first, 0, second, 1, "left", COPY), "Copy left of screen 2");
  assert.deepEqual(ids(first), ["3", "2"]);
  assert.deepEqual(ids(second), ["5", "6", "3"]);
  assert.deepEqual(
    shown(second),
    [
      ["5", 800, 900],
      ["3", 400, 900],
      ["6", 400, 900],
    ],
    "it takes half the room of the screen it was dropped beside",
  );
  assert.equal(playingAt(second, 33.5), 1, "it goes on from the same time");
  second.window.emit("pagehide");
  assert.equal(
    JSON.parse(second.localStorage.get("multiscreen.session")).panes[2].audio.muted,
    true,
    "a copy is not heard along with the first",
  );
  // It plays what the first screen would, past the end of the page: the other screen's scenes stay out of it.
  const queued = async (h, index) => {
    const played = [];
    for (let step = 0; step < 12; step++) {
      await next(h, index);
      played.push(ids(h)[index]);
    }
    return played;
  };
  const ahead = await queued(second, 2);
  assert.deepEqual(ahead, ["5", "7", "9", "11", "13", "15", "17", "19", "21", "23", "25", "27"]);
  // Ctrl+Z takes the screen away again, and Ctrl+Y brings it back where it was.
  await pressKeys(second, "z");
  assert.deepEqual(ids(second), ["5", "6"]);
  await pressKeys(second, "y");
  await settle();
  assert.deepEqual(ids(second), ["5", "6", "27"]);
  // A screen added after undoing the copy is the session's own, not the one taken away.
  await pressKeys(second, "z");
  activate(second, "Add a screen");
  await settle();
  assert.equal(ids(second).length, 3);
  assert.ok(["5", "6"].includes(ids(second)[2]));
  await pressKeys(second, "z");
  assert.equal(await drag(first, 0, second, "grid", "top", { ...COPY, beside: 1 }), "Copy to the top of the grid");
  assert.deepEqual(ids(second), ["5", "6", "3"]);
  assert.deepEqual(
    shown(second).map(([id, width]) => [id, width]),
    [
      ["3", 1600],
      ["5", 800],
      ["6", 800],
    ],
  );
  await queued(second, 2);
  assert.deepEqual(ids(second), ["5", "6", "27"]);
  // The session keeps the queue it was given.
  second.window.emit("pagehide");
  const { panes } = JSON.parse(second.localStorage.get("multiscreen.session"));
  assert.equal(panes[2].catalog.session.deal.screen, 0);
  const { isSession } = require("./plugin_paths").requireSource("DirtyMultiscreen", "src/domain/session.ts");
  assert.ok(isSession(JSON.parse(second.localStorage.get("multiscreen.session"))));

  // A copy can be carried on, by the picture too.
  await drag(second, 2, first, 1, "right", COPY, "picture");
  assert.deepEqual(ids(first), ["3", "2", "27"]);
  await next(first, 2);
  assert.deepEqual(ids(first), ["3", "2", "29"]);
  await pressKeys(first, "z");
  assert.deepEqual(ids(first), ["3", "2"]);

  // Without Ctrl the screen it came from closes, which each window takes back for itself.
  assert.equal(await drag(first, 0, second, 0, "bottom"), "Dock below screen 2 · Ctrl to copy");
  assert.deepEqual(ids(first), ["2"]);
  assert.deepEqual(ids(second), ["5", "6", "27", "3"]);
  await pressKeys(first, "z");
  await settle();
  assert.deepEqual(ids(first), ["3", "2"]);
  assert.deepEqual(ids(second), ["5", "6", "27", "3"]);
  await next(first, 0);
  assert.deepEqual(ids(first), ["5", "2"], "in the queue it had");

  // On the middle of a screen the two trade places, each with its queue.
  assert.match(await drag(first, 0, second, 2, "center"), /^Swap with screen \d · Ctrl to copy$/);
  assert.deepEqual(ids(first), ["27", "2"]);
  assert.deepEqual(ids(second), ["5", "6", "5", "3"]);
  await next(first, 0);
  await next(second, 2);
  assert.deepEqual([ids(first)[0], ids(second)[2]], ["29", "7"]);
  await pressKeys(first, "z");
  await pressKeys(second, "z");
  await settle();
  assert.deepEqual(ids(first), ["5", "2"]);
  assert.deepEqual(ids(second), ["5", "6", "27", "3"]);
  await next(first, 0);
  assert.deepEqual(ids(first), ["7", "2"], "the session's own queue again");
  await pressKeys(first, "y");
  await settle();
  assert.deepEqual(ids(first), ["29", "2"]);
  await pressKeys(first, "z");
  await settle();
  assert.deepEqual(ids(first), ["7", "2"]);
  // With Ctrl it only replaces that screen.
  assert.match(await drag(first, 0, second, 2, "center", COPY), /^Copy over screen \d$/);
  assert.deepEqual(ids(first), ["7", "2"]);
  assert.deepEqual(ids(second), ["5", "6", "7", "3"]);
  await pressKeys(second, "z");
  await settle();
  assert.deepEqual(ids(first), ["7", "2"]);
  assert.deepEqual(ids(second), ["5", "6", "27", "3"]);

  // A closed screen whose place a copy took keeps what it held.
  activate(first, "Edit screens");
  await settle();
  activate(first, "Close screen 2");
  await settle();
  activate(first, "Edit screens");
  await settle();
  assert.deepEqual(ids(first), ["7"]);
  // Moving the last open screen leaves nothing to show, so its Multiscreen closes. A copy or swap does not.
  let exits = 0;
  first.window.history = { length: 2, back: () => exits++ };
  await drag(first, 0, second, 0, "right", COPY);
  await drag(first, 0, second, 0, "center");
  await pressKeys(first, "z");
  await pressKeys(second, "z");
  await pressKeys(second, "z");
  await settle();
  assert.deepEqual([ids(first), exits], [["7"], 0]);
  await drag(first, 0, second, 0, "right");
  assert.equal(exits, 1);
  // The guide shows the very box it gets, though a closed screen waits in the same row.
  const beside = lift(second, 0);
  await beside.drop(first, "grid", "right", { ...COPY, beside: 0 });
  beside.end();
  await settle();
  assert.deepEqual(ids(first), ["7", "5"]);
  const { left, top, width, height } = cell(first, 1).style;
  assert.deepEqual({ left, top, width, height }, beside.preview);
  await pressKeys(first, "z");
  await pressKeys(first, "z");
  await settle();
  assert.deepEqual(ids(first), ["7", "2"], "not the screen dropped there since");

  // Inside its own window a screen only moves with the setting or in edit mode, but Ctrl copies it, even beside itself.
  const inside = lift(first, 0);
  assert.deepEqual(await inside.over(first, 1), []);
  assert.equal(inside.dataTransfer.dropEffect, "none");
  assert.deepEqual(await inside.over(first, 0, true), ["top", "right", "bottom", "left"]);
  inside.end();
  await inside.leave(first);
  // Ctrl let go together with the mouse still copies, as the guide said.
  await drag(first, 0, first, 0, "right", { ...COPY, letGo: true });
  assert.deepEqual(ids(first), ["7", "2", "7"]);
  assert.deepEqual(
    shown(first).map(([id]) => id),
    ["7", "7", "2"],
  );
  await pressKeys(first, "z");
  assert.deepEqual(ids(first), ["7", "2"]);

  // A screen that closes while it is dragged reports no end; the next one from elsewhere is still taken as such.
  await drag(second, 0, first, 0, "right", COPY);
  lift(first, 2);
  await pressKeys(first, "z");
  await settle();
  const outside = lift(second, 1);
  assert.deepEqual(await outside.over(first, 0), ["top", "right", "bottom", "left", "center"]);
  await outside.leave(first);
  outside.end();
  assert.deepEqual(ids(first), ["7", "2"]);

  // A full grid can only exchange its screens.
  const full = await open({ source: "selection", selectedIds: ["8", "9"] }, { rows: 6, columns: 6 });
  const toFull = lift(first, 0);
  assert.deepEqual(await toFull.over(full, 0), ["center"]);
  assert.equal(dropTarget(full, "grid", "top"), undefined);
  await toFull.leave(full);
  toFull.end();
  await full.unmount();

  // The picture drags its screen like the button, but only for a mouse and not from the player's controls.
  const press = (pointerType, onControls = false) => {
    const currentTarget = {};
    cell(first, 0).onPointerDown({
      button: 0,
      pointerType,
      currentTarget,
      target: { closest: () => (onControls ? {} : null) },
    });
    return currentTarget.draggable;
  };
  assert.deepEqual([press("mouse"), press("mouse", true), press("touch")], [true, false, false]);

  // A drag dropped nowhere leaves nothing waiting.
  await settle();
  const before = FakeBroadcastChannel.open.size;
  const nowhere = lift(first, 0);
  nowhere.dataTransfer.dropEffect = "none";
  nowhere.end();
  assert.ok(FakeBroadcastChannel.open.size <= before);
  const count = FakeBroadcastChannel.open.size;
  lift(first, 0);
  assert.equal(FakeBroadcastChannel.open.size, count + 1);
  assert.deepEqual([...first.errors, ...second.errors], []);
  await first.unmount();
  await second.unmount();
  assert.equal(FakeBroadcastChannel.open.size, 0, "a closed player listens no more");
}

/** A carried queue keeps the order its session was dealt, for shuffled lists, screens added since and markers. */
async function carriedOrders() {
  const { requireSource } = require("./plugin_paths");
  const { isPane } = requireSource("DirtyMultiscreen", "src/domain/session.ts");
  const scene = id => ({ id, title: `Scene ${id}`, paths: { stream: `/${id}` }, files: [{ duration: 60 }] });
  const scenes = Array.from({ length: 60 }, (_, index) => scene(String(index + 1)));
  const markers = scenes.map(({ id }) => ({
    id: `9${id}`,
    title: `Marker ${id}`,
    seconds: 5,
    end_seconds: 9,
    primary_tag: { name: "tag" },
    scene: scene(id),
  }));
  const settings = {
    rows: 1,
    columns: 2,
    avoidDuplicates: false,
    randomStart: false,
    skipSeen: false,
    fitVideos: false,
  };
  const open = (launch, change) =>
    start({
      scenes,
      settings: { ...settings, ...change },
      launch,
      graphql: (query, variables) => {
        const { page = 1, per_page: size = -1 } = variables.filter ?? {};
        const all = /findSceneMarkers/.test(query) ? markers : scenes;
        const matches = variables.ids ? all.filter(item => variables.ids.includes(item.id)) : all;
        const rows = size < 0 ? matches : matches.slice((page - 1) * size, page * size);
        return {
          findScenes: { count: matches.length, scenes: rows },
          findSceneMarkers: { count: matches.length, scene_markers: rows },
        };
      },
    });
  const library = { source: "filter", filter: { sort: "title", direction: "ASC" }, sceneFilter: {} };
  const cases = [
    [library, { sceneOrder: "random", splitScenes: false }, 0],
    [library, { sceneOrder: "random", splitScenes: true }, 1],
    [library, { sceneOrder: "list", splitScenes: true }, 2],
    [{ source: "selection", selectedIds: scenes.slice(0, 40).map(({ id }) => id) }, { sceneOrder: "random" }, 1],
    [{ source: "marker-selection", selectedIds: markers.map(({ id }) => id) }, { sceneOrder: "random" }, 0],
    [{ source: "marker-filter", filter: {}, markerFilter: {} }, { sceneOrder: "random" }, 1],
  ];
  for (const [launch, change, screen] of cases) {
    const from = await open(launch, change);
    const to = await open({ source: "selection", selectedIds: ["1", "2"] }, {});
    const players = h => h.nodes(node => node.type === "native-player");
    const cell = (h, index) => h.nodes(node => node.props?.["data-ms-screen"] === index)[0].props;
    if (screen === 2) {
      activate(from, "Add a screen");
      await from.flush();
    }
    const walk = async (h, index) => {
      const played = [];
      for (let step = 0; step < 40; step++) {
        const { scene: shown, initialTimestamp } = players(h)[index].props;
        played.push(`${shown.id}@${initialTimestamp ?? 0}`);
        players(h)[index].props.onNext();
        await h.flush();
        await h.flush();
      }
      return played;
    };
    const drag = browserDrag();
    const element = { querySelector: () => null, closest: () => null };
    cell(from, screen).onDragStart({ dataTransfer: drag.dataTransfer, target: element, currentTarget: element });
    const { pane } = JSON.parse(drag.data.get("application/x-dirty-multiscreen-screen"));
    assert.ok(isPane(pane));
    assert.ok(!isPane({ ...pane, catalog: { ...pane.catalog, session: { ...pane.catalog.session, deal: {} } } }));
    await drag.drop(to, 0, "right", { ctrlKey: true });
    await to.flush();
    await to.flush();
    assert.deepEqual(await walk(to, 2), await walk(from, screen), JSON.stringify([launch.source, change, screen]));
    assert.deepEqual([...from.errors, ...to.errors], []);
    await from.unmount();
    await to.unmount();
  }
}

/** Ctrl+Z gives back the video, time and queue a drop replaced, and Ctrl+Y the drop. */
async function undoDrops() {
  const scene = (id, performer) => ({
    id,
    title: `Scene ${id}`,
    paths: { stream: `/${id}` },
    files: [{ duration: 60 }],
    performers: performer ? [{ id: performer, name: performer }] : [],
  });
  const session = ["1", "2", "3", "4", "5", "6"].map(id => scene(id));
  const cast = ["101", "102", "103"].map(id => scene(id, "7"));
  const all = [...session, ...cast, scene("300")];
  const h = await start({
    scenes: all,
    settings: {
      rows: 1,
      columns: 2,
      sceneOrder: "list",
      splitScenes: true,
      avoidDuplicates: false,
      randomStart: false,
      skipSeen: false,
    },
    launch: { source: "selection", selectedIds: session.map(({ id }) => id) },
    graphql: (query, variables) => {
      const { page = 1, per_page: size = -1 } = variables.filter ?? {};
      const matches = variables.ids
        ? all.filter(item => variables.ids.includes(item.id))
        : variables.scene_filter?.performers
          ? cast
          : [];
      const scenes = size < 0 ? matches : matches.slice((page - 1) * size, page * size);
      return { findScenes: { count: matches.length, scenes } };
    },
  });
  const players = () => h.nodes(node => node.type === "native-player");
  const ids = () => players().map(node => node.props.scene.id);
  const next = async index => {
    players()[index].props.onNext();
    await h.flush();
  };
  const drop = (index, path) => linkDrag(path).drop(h, index, "center");
  const undo = () => pressKeys(h, "z");
  const redo = () => pressKeys(h, "y");
  const playAt = (screen, seconds) => {
    const [, pair] = [...h.media].find(
      ([address, value]) => address.match(/ms-native-(\d+)/)?.[1] === String(screen) && value.video.isConnected,
    );
    pair.video.currentTime = seconds;
    pair.player.emit("timeupdate");
  };
  const times = () => [...h.media.values()].filter(pair => pair.video.isConnected).map(pair => pair.video.currentTime);

  assert.deepEqual(ids(), ["1", "2"]);
  await next(0);
  assert.deepEqual(ids(), ["3", "2"]);
  playAt(0, 21.5);
  await drop(0, "/performers/7");
  assert.deepEqual(ids(), ["101", "2"]);
  await next(0);
  assert.deepEqual(ids(), ["102", "2"]);
  playAt(0, 7.25);
  await undo();
  assert.deepEqual(ids(), ["3", "2"], "the screen returns to the video it had");
  assert.ok(times().includes(21.5), "at the time it had reached");
  await next(0);
  assert.deepEqual(ids(), ["5", "2"], "in the queue it had");
  await redo();
  assert.deepEqual(ids(), ["102", "2"], "Ctrl+Y returns to where the dropped queue was");
  assert.ok(times().includes(7.25));
  await next(0);
  assert.deepEqual(ids(), ["103", "2"], "with that queue");
  await undo();
  assert.deepEqual(ids(), ["5", "2"]);

  // Steps taken before the video reports its time keep the time it is on its way to.
  playAt(0, 33.5);
  await drop(0, "/performers/7");
  await undo();
  await redo();
  await undo();
  assert.deepEqual(ids(), ["5", "2"]);
  assert.ok(times().includes(33.5));

  // The same scene dropped at another time starts again there, and goes back.
  await drop(0, "/scenes/5?t=42");
  assert.deepEqual(ids(), ["5", "2"]);
  assert.ok(times().includes(42));
  await undo();
  assert.ok(times().includes(33.5) && !times().includes(42));

  // Each drop is its own step, back through a queue another drop brought.
  await drop(0, "/performers/7");
  await drop(0, "/scenes/300");
  assert.equal(ids()[0], "300");
  await undo();
  assert.equal(ids()[0], "101");
  await next(0);
  assert.equal(ids()[0], "102");
  await undo();
  assert.equal(ids()[0], "5");

  // A drop that plays nothing is no change.
  await drop(0, "/images/3");
  await redo();
  assert.equal(ids()[0], "102", "so what could be redone still can");
  await undo();

  // Reshuffling loads the grid again, so there is nothing left to take back.
  await drop(0, "/performers/7");
  assert.equal(ids()[0], "101");
  shuffleWith(h, "random");
  await h.flush();
  await h.flush();
  const dealt = ids();
  assert.notEqual(dealt[0], "101");
  await undo();
  assert.deepEqual(ids(), dealt);
  assert.deepEqual(h.errors, []);
  await h.unmount();
}
(async () => {
  await registration();
  await contextsAndCounts();
  await pluginLists();
  await foreignFilters();
  await navigationSetting();
  await playbackAndCleanup();
  await markersAndLoops();
  await markerSeeking();
  await stablePaneSubscriptions();
  await counters();
  await visibleCounterSetting();
  await sceneHeaderActions();
  await gridsAndAsync();
  await playableStartupAndTranscodeClock();
  await independentNativePlayerIdentities();
  await staleCounts();
  await sceneSearch();
  await fixedSessionSearch();
  await searchRandomActions();
  await independentCatalogs();
  await searchDuringMarkersAndPaging();
  await searchedQueueNavigation();
  await searchedPlaces();
  await performerNavigation();
  await performerNavigationFromPerformer();
  await performerNavigationKeepsTheQueue();
  await performerNavigationSetting();
  await screenButtonsControl();
  await buttonOrders();
  await studioNavigation();
  await pagedPerformerNavigation();
  await searchFocusAfterClosing();
  await performerNavigationAcrossPagesAndReopen();
  await pagedPlayback();
  await avoidsDuplicateScenes();
  await skipsSeenVideos();
  await reshuffleMenu();
  await playbackMenu();
  await tvModePlayback();
  await heldVideos();
  await oneAudio();
  await pauseAll();
  await blockedSound();
  await presentationMode();
  await unscopedLibraryPaging();
  await sessionRestore();
  await editMode();
  await rightClickOptions();
  await longPressOptions();
  await cropPan();
  await undoScreenChanges();
  await gridPickerAndSwap();
  await editingClickAway();
  await fitVideos();
  await fittedPlaces();
  await closeScreens();
  await streamsWarning();
  await customRows();
  await fittedDivider();
  await cornerResize();
  await moveWithoutEditing();
  await addScreens();
  await rotation();
  await savedGrids();
  await savedLayouts();
  await gridPerAddress();
  await tabsKeepTheirScreens();
  await twoTabsSaveInTurn();
  await addressGridSaves();
  await recentGrids();
  await draggedCards();
  await droppedLinks();
  await screenMoves();
  await carriedOrders();
  await undoDrops();
  console.log("DirtyMultiscreen compiled registration, navigation, players, grid, counters and cleanup passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
