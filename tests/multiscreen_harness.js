"use strict";
const vm = require("node:vm"),
  { sourceFor } = require("./load_plugin_scripts");
const { createRenderer, findAll, text, events } = require("./ui_harness"),
  { installRegistration } = require("./shared_runtime");
/** Like the browser's, it reaches every other open channel of its name, in any window, once the sender is done. */
class FakeBroadcastChannel {
  static open = new Set();
  constructor(name) {
    this.name = name;
    FakeBroadcastChannel.open.add(this);
  }
  postMessage(data) {
    for (const other of [...FakeBroadcastChannel.open])
      if (other !== this && other.name === this.name)
        void Promise.resolve().then(() => FakeBroadcastChannel.open.has(other) && other.onmessage?.({ data }));
  }
  close() {
    FakeBroadcastChannel.open.delete(this);
  }
}
function createMultiscreenHarness(options = {}) {
  let mounted = true,
    mode = options.mode || "route",
    path = options.path || "/scenes",
    nextTimer = 0,
    now = 0;
  const routes = [],
    patches = new Map(),
    patchNames = [],
    calls = [],
    errors = [],
    timers = new Map(),
    observers = [],
    media = new Map(),
    screens = new Map(),
    nativeCalls = [],
    // What a video or a press finds as its screen.
    cells = new Map(),
    cellOf = screen => {
      if (!cells.has(screen)) cells.set(screen, { dataset: { msScreen: String(screen) } });
      return cells.get(screen);
    },
    // The burger's toggle, which takes focus back when the saved-grids dialog closes.
    menuToggle = { className: "dirty-ui-action-menu-toggle" },
    screenMenu = {
      offsetWidth: 180,
      offsetHeight: 200,
      offsetParent: { clientWidth: 400, clientHeight: 300 },
      focused: 0,
      focus() {
        this.focused++;
      },
    };
  const renderer = createRenderer({
    keyedAddress: true,
    host(node, address) {
      // Native tiles get a fake player and video per keyed tile; the grid gets its container.
      if (node.props.ref && node.props.className?.includes("ms-native-tile")) {
        if (!media.has(address) || !media.get(address).video.isConnected) media.set(address, newMedia());
        node.props.ref.current = media.get(address).tile;
        const pair = media.get(address);
        // A video loading behind the one on show, which people neither see nor reach.
        pair.waiting = node.props.className.includes("ms-next-video");
        pair.screen = Number(address.match(/ms-native-(\d+)/)?.[1]);
        pair.video.closest = selector =>
          selector === ".ms-next-video" ? (pair.waiting ? {} : null) : cellOf(pair.screen);
      }
      if (node.props.ref && node.props.className?.includes("ms-screen-buttons"))
        node.props.ref.current = options.buttonRow;
      if (node.props.ref && /^ms-route\b/.test(node.props.className || "")) node.props.ref.current = route;
      if (node.props.ref && node.props.className?.includes("ms-native-grid")) node.props.ref.current = grid;
      // Each screen listens to the wheel itself, measures itself and finds its video; suites set both per screen.
      if (node.props.ref && /^ms-cell\b/.test(node.props.className || "")) {
        const index = node.props["data-ms-screen"];
        if (!screens.has(index))
          screens.set(
            index,
            events({
              bounds: { left: 0, top: 0, width: 0, height: 0 },
              video: null,
              getBoundingClientRect() {
                return this.bounds;
              },
              querySelector(selector) {
                return selector === "video" ? this.video : null;
              },
            }),
          );
        node.props.ref.current = screens.get(index);
      }
      if (node.props.ref && node.props.className === "ms-main-menu-anchor")
        node.props.ref.current = {
          querySelector: selector => (selector === ".dirty-ui-action-menu-toggle" ? menuToggle : null),
        };
      // The right-click menu measures itself against its screen.
      if (node.props.ref && node.props.className === "ms-screen-menu") node.props.ref.current = screenMenu;
      // A screen's buttons: one group at its top left.
      if (node.props.ref && /^ms-pane-navigation/.test(node.props.className || ""))
        node.props.ref.current = { getBoundingClientRect: () => ({ left: 10, right: 120, top: 8, bottom: 40 }) };
      // The main buttons' row in the window's top-right corner.
      if (node.props.ref && node.props.className?.startsWith("ms-floating"))
        node.props.ref.current = {
          getBoundingClientRect: () => ({
            left: window.innerWidth - 124,
            right: window.innerWidth - 14,
            top: 14,
            bottom: 46,
          }),
        };
    },
  });
  const React = {
    ...renderer.hooks,
    Fragment: "fragment",
    createElement: (type, props, ...children) => ({ type, props: { ...props, children }, children }),
  };
  class Video {
    constructor() {
      events(this);
      this.currentTime = 0;
      this.duration = 10;
      this.videoWidth = 0;
      this.videoHeight = 0;
      this.paused = false;
      this.ended = false;
      this.seeking = false;
      this.readyState = options.readyState ?? 4;
      this.isConnected = true;
      this.playCount = 0;
      this.pauseCount = 0;
    }
    pause() {
      this.paused = true;
      this.pauseCount++;
      this.tile.emit("pause", { target: this });
    }
    play() {
      this.paused = false;
      this.playCount++;
      this.tile.emit("playing", { target: this });
      return Promise.resolve();
    }
  }
  function FakePlayer() {}
  FakePlayer.players = {};
  function newMedia() {
    const video = new Video(),
      element = { id: "VideoJsPlayer", playerId: "VideoJsPlayer" },
      persist = { enabled: true, ready() {} },
      // Stash's A/B loop plugin: merged options, then its change callback.
      abLoopPlugin = {
        options: { start: 0, end: false, enabled: false },
        getOptions() {
          return { ...this.options };
        },
        setOptions(change) {
          this.options = { ...this.options, ...change };
          this.onOptionsChange?.();
        },
      },
      player = events({
        constructor: FakePlayer,
        id_: "VideoJsPlayer",
        options_: { id: "VideoJsPlayer" },
        id() {
          return this.id_;
        },
        el: () => element,
        tech_: {
          id_: "VideoJsPlayer_html5_api",
          options_: { playerId: "VideoJsPlayer", techId: "VideoJsPlayer_html5_api" },
          el: () => video,
        },
        disposed: false,
        v: 1,
        m: false,
        currentTime(value) {
          if (value === undefined) return video.currentTime;
          video.currentTime = value;
        },
        duration: () => video.duration,
        play: () => video.play(),
        readyState: () => options.readyState ?? 4,
        seeking: () => video.seeking,
        isDisposed() {
          return this.disposed;
        },
        persistVolume: () => persist,
        abLoopPlugin,
        ready(fn) {
          this.readyCallback = fn;
          (this.readyCallbacks ||= []).push(fn);
          fn();
        },
        volume(v) {
          if (v === undefined) return this.v;
          this.v = v;
          this.emit("volumechange");
        },
        muted(v) {
          if (v === undefined) return this.m;
          this.m = v;
          this.emit("volumechange");
        },
      });
    FakePlayer.players[player.id()] = player;
    // Previous and Next, which Stash adds to its player's control bar.
    const skipButtons = [0, 1].map(() => ({
      setAttribute(name, value) {
        this[name] = value;
      },
    }));
    const tile = events({
      querySelector: selector => (selector === "video" ? video : selector === "video-js" ? { player } : null),
      querySelectorAll: selector => (selector === ".vjs-skip-button" ? skipButtons : []),
    });
    video.tile = tile;
    return { video, player, persist, tile, skipButtons };
  }
  const scenes = options.scenes || [
    { id: "a", title: "Alpha", paths: { stream: "/a" }, files: [{ duration: 10 }] },
    { id: "b", title: "Beta", paths: { stream: "/b" }, files: [{ duration: 20 }] },
  ];
  function NativePlayer(props) {
    nativeCalls.push(props);
    const address = renderer.owner.address;
    const current = media.get(address); // native shares its tile by prefix below
    const pair = current || [...media].find(([key]) => address.startsWith(key + "/"))?.[1];
    if (pair) pair.video.duration = props.scene.files?.[0]?.duration || 10;
    props.sendSetTimestamp(seconds => {
      if (pair) pair.player.currentTime(seconds);
    });
    React.useEffect(
      () => () => {
        if (pair) {
          pair.player.disposed = true;
          FakePlayer.players[pair.player.id()] = null;
          pair.video.isConnected = false;
        }
      },
      [],
    );
    return React.createElement("native-player", props);
  }
  const controls = Object.fromEntries(
    [
      "IconButton",
      "StateView",
      "NavAction",
      "NavIcon",
      "Dialog",
      "Field",
      "Button",
      "Pagination",
      "ActionMenu",
      "Glyph",
      "NativeSceneFilter",
      "SettingsToggle",
    ].map(name => [name, props => React.createElement(name, props, props.children)]),
  );
  // Like the hub's field, an action sits beside the control.
  controls.Field = props => React.createElement("Field", props, props.children, props.action);
  // Like the hub's menu, content in it (a picker) renders and can close it; suites choose items through their props.
  const menuCloses = [];
  controls.ActionMenu = props => {
    const contents = [];
    const visit = items =>
      (items || []).forEach(item => {
        if (!item) return;
        if (item.content)
          contents.push(
            typeof item.content === "function" ? item.content(() => menuCloses.push(props.ariaLabel)) : item.content,
          );
        visit(item.items);
      });
    visit(props.items);
    return React.createElement("ActionMenu", props, ...contents);
  };
  const saved = [],
    // With holdSaves, each settings write waits here until the test releases it.
    heldSaves = [],
    notices = [],
    operations = [],
    confirms = [];
  // With settingsStore, harnesses share settings and, like the hub, refuse a save from one that has not read the
  // latest: { revision, settings }.
  const store = options.settingsStore;
  let knownRevision = 0;
  // Stands in for the saved-grids backend; pass one harness's map to the next to keep its grids.
  const grids = options.grids || new Map();
  const layouts = options.layouts || new Map();
  // The grid size of each address Stash is opened at; pass one map to harnesses at several addresses.
  const gridSizes = options.gridSizes || new Map();
  const origin = options.origin ?? "http://localhost:9999";
  function gridOperation(args) {
    const summary = ({ data, ...row }) => row;
    const cleanName = name => String(name).split(/\s+/).filter(Boolean).join(" ");
    const found = () => {
      const row = grids.get(args.id);
      if (!row) throw new Error("This saved grid no longer exists");
      return row;
    };
    const nextId = () => Math.max(0, ...grids.keys()) + 1;
    const store = (id, recent) => {
      const row = {
        id,
        name: cleanName(args.name),
        rows: args.rows,
        columns: args.columns,
        data: args.data,
        // One clock for every harness that shares these grids.
        updatedAt: Math.max(0, ...[...grids.values()].map(other => other.updatedAt)) + 1,
        recent,
      };
      grids.set(id, row);
      return row;
    };
    // Like the backend: only the newest recent grids stay.
    const trim = keep =>
      [...grids.values()]
        .filter(row => row.recent)
        .sort((first, second) => second.updatedAt - first.updatedAt)
        .slice(keep)
        .forEach(row => grids.delete(row.id));
    if (args.mode === "gridList") {
      if (args.keepRecent !== undefined) trim(args.keepRecent);
      const rows = [...grids.values()].map(summary);
      return {
        grids: [
          ...rows.filter(row => row.recent).sort((first, second) => second.updatedAt - first.updatedAt),
          ...rows.filter(row => !row.recent).sort((first, second) => first.name.localeCompare(second.name)),
        ],
      };
    }
    if (args.mode === "gridGet") return { ...found() };
    if (args.mode === "gridSave") {
      if (args.id !== undefined) found();
      return summary(store(args.id ?? nextId(), false));
    }
    if (args.mode === "gridRecent") {
      if (!args.keep) {
        trim(0);
        return { grid: null };
      }
      const row = store(grids.get(args.id)?.recent ? args.id : nextId(), true);
      trim(args.keep);
      return { grid: summary(row) };
    }
    if (args.mode === "gridKeep") {
      const row = found();
      const name = cleanName(args.name);
      // Like the hub, only the confirmed grid of that name goes; another one refuses the request.
      const same = other => !other.recent && other.name.toLowerCase() === name.toLowerCase();
      const replaced = grids.get(args.replaceId);
      if (replaced && same(replaced)) grids.delete(replaced.id);
      else if ([...grids.values()].some(same)) throw new Error('Another saved grid is named "' + name + '"');
      Object.assign(row, { name, recent: false });
      return summary(row);
    }
    if (args.mode === "gridRename") {
      found().name = cleanName(args.name);
      return summary(found());
    }
    if (args.mode === "gridDelete") return { deleted: grids.delete(args.id) };
    // Layouts come by name, each with its data, like the backend's.
    const layout = () => {
      const row = layouts.get(args.id);
      if (!row) throw new Error("This saved layout no longer exists");
      return row;
    };
    if (args.mode === "layoutList")
      return {
        layouts: [...layouts.values()]
          .sort((first, second) => first.name.localeCompare(second.name))
          .map(row => ({ ...row })),
      };
    if (args.mode === "layoutSave") {
      if (args.id !== undefined) layout();
      const id = args.id ?? Math.max(0, ...layouts.keys()) + 1;
      const updatedAt = Math.max(0, ...[...layouts.values()].map(other => other.updatedAt)) + 1;
      layouts.set(id, { id, name: cleanName(args.name), screens: args.screens, data: args.data, updatedAt });
      return { ...layouts.get(id) };
    }
    if (args.mode === "layoutRename") {
      layout().name = cleanName(args.name);
      return { ...layout() };
    }
    if (args.mode === "layoutDelete") return { deleted: layouts.delete(args.id) };
    throw new Error("Unsupported DirtyMultiscreen operation");
  }
  const settingControls = [];
  const hub = {
    react: { ...controls, usePageTitle() {} },
    registerSettingControl: (id, settings, component) => settingControls.push({ id, settings, component }),
    ui: { notify: (message, tone) => notices.push({ message, tone }) },
    configurePlugin: async (id, settings) => {
      saved.push({ id, settings });
      if (options.holdSaves) await new Promise(resolve => heldSaves.push(resolve));
      if (options.saveFails) throw new Error("conflict");
      if (store) {
        if (knownRevision !== store.revision) throw new Error("Settings for " + id + " changed in another session");
        store.settings = JSON.parse(JSON.stringify(settings));
        knownRevision = ++store.revision;
      }
      return { revision: saved.length + 1, settings };
    },
    runPluginOperation: async (id, args) => {
      // Kept apart from the saved-grid operations that tests list; gridSizeFails names the modes that fail.
      if (options.gridSizeFails?.includes(args.mode)) throw new Error("The database is busy");
      if (args.mode === "gridSizeGet") return { grid: gridSizes.get(args.address) ?? null };
      if (args.mode === "gridSizeSave") {
        gridSizes.set(args.address, { rows: args.rows, columns: args.columns });
        return { grid: gridSizes.get(args.address) };
      }
      operations.push({ id, args });
      if (options.operationFails) throw new Error(options.operationFails);
      return gridOperation(args);
    },
    captureEnabled: () => !!options.capture,
    debugLog() {},
    native: { loadComponent: async () => NativePlayer },
    getPluginSettings: async () =>
      store
        ? ((knownRevision = store.revision), JSON.parse(JSON.stringify(store.settings)))
        : options.loadSettings
          ? options.loadSettings()
          : options.settings || {
              rows: 1,
              columns: 2,
              sceneOrder: "list",
              avoidDuplicates: false,
              skipSeen: false,
              randomStart: false,
              loopScenes: false,
            },
    graphql: async (query, variables, requestOptions) => {
      calls.push({ query, variables });
      // Stash answers the connection check at once unless a test takes every connection.
      if (query.includes("MultiscreenConnectionCheck"))
        return options.connectionCheck ? options.connectionCheck(requestOptions) : { version: { version: "v0.32.0" } };
      if (options.graphql) return options.graphql(query, variables, requestOptions);
      // Like Stash, matching IDs page by page; the search term matches titles.
      if (query.includes("MultiscreenSceneIds") || query.includes("MultiscreenMarkerIds")) {
        const marker = query.includes("MultiscreenMarkerIds");
        const q = String(variables.filter.q || "").toLowerCase();
        const { page, per_page: size } = variables.filter;
        const rows = (marker ? options.markers || [] : scenes)
          .filter(row => !q || [row.title, row.scene?.title].some(title => title?.toLowerCase().includes(q)))
          .slice((page - 1) * size, size < 0 ? undefined : page * size);
        return marker
          ? { findSceneMarkers: { scene_markers: rows.map(row => ({ id: row.id, scene: { id: row.scene.id } })) } }
          : { findScenes: { scenes: rows.map(row => ({ id: row.id })) } };
      }
      if (query.includes("MultiscreenMarkers"))
        return {
          findSceneMarkers: {
            count: options.markers?.length || 0,
            scene_markers: (options.markers || []).filter(
              marker => !variables.ids || variables.ids.includes(marker.id),
            ),
          },
        };
      if (query.includes("MultiscreenScenes")) {
        const selected = scenes.filter(scene => !variables.ids || variables.ids.includes(scene.id));
        return { findScenes: { count: selected.length, scenes: selected } };
      }
      if (query.includes("MultiscreenPerformerScenes")) {
        const [performer] = variables.scene_filter.performers.value;
        const selected = scenes.filter(scene => scene.performers?.some(({ id }) => id === performer));
        return { findScenes: { count: selected.length, scenes: selected } };
      }
      if (query.includes("MultiscreenSceneSearch")) return { findScenes: { count: scenes.length, scenes } };
      if (query.includes("MultiscreenSceneCount")) return { findScenes: { count: scenes.length } };
      if (query.includes("MultiscreenMarkerCount"))
        return { findSceneMarkers: { count: options.markers?.length || 0 } };
      if (query.includes("MultiscreenPerformers")) return { findPerformers: { performers: [{ id: "p1" }] } };
      if (query.includes("MultiscreenStudios")) return { findStudios: { studios: [{ id: "s1" }] } };
      if (query.includes("MultiscreenTags")) return { findTags: { tags: [{ id: "t1" }] } };
      return {};
    },
  };
  // One tab's own storage, which a reload keeps: pass it on with localStorage to reload the tab.
  const storage = options.storage || new Map();
  if (options.launch) storage.set("multiscreen.launchContext", JSON.stringify(options.launch));
  // Survives a closed tab: pass one harness's map to the next to reopen it.
  const localStorage = options.localStorage || new Map();
  const document = events({ hidden: !!options.hidden }),
    grid = events({
      getBoundingClientRect: () => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }),
      querySelector: selector => {
        const index = selector.match(/data-ms-screen="(\d+)"/)?.[1];
        return (
          [...media].find(
            ([address, pair]) => address.includes("ms-native-" + index + "/") && pair.video.isConnected,
          )?.[1].video ?? null
        );
      },
      querySelectorAll: () => [...media.values()].map(pair => pair.video).filter(video => video.isConnected),
      contains: node =>
        !!node?.inGrid || [...media.values()].some(pair => pair.video === node && pair.video.isConnected),
    });
  const route = events({
    querySelector: () => null,
    querySelectorAll: selector =>
      selector === "video"
        ? grid.querySelectorAll()
        : [...new Set([...media.values()].map(pair => cellOf(pair.screen)))],
  });
  const window = events({
    innerWidth: options.width ?? 1600,
    innerHeight: options.height ?? 900,
    DirtyPlugins: hub,
    location: {
      origin,
      get pathname() {
        return path;
      },
      search: options.capture ? "?docsCapture=1" : "",
      assign: value => {
        path = value;
      },
    },
    history: { length: 1, back() {} },
    confirm(message) {
      confirms.push(message);
      return options.confirm ?? true;
    },
    setTimeout(fn, delay) {
      const id = ++nextTimer;
      timers.set(id, { fn, delay, due: now + delay });
      return id;
    },
    clearTimeout: id => timers.delete(id),
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    localStorage: {
      getItem: key => localStorage.get(key) ?? null,
      setItem: (key, value) => localStorage.set(key, value),
    },
    PluginApi: {
      React,
      components: { ScenePlayer: NativePlayer },
      utils: {
        StashService: {
          useFindScene: id => ({ loading: false, data: { findScene: scenes.find(scene => scene.id === id) } }),
          // Stash's own client, which another plugin's list filter answers in `options.nativeQuery`.
          getClient: () => ({
            query: async request => {
              if (!options.nativeQuery) throw new Error("Response not successful: Received status code 400");
              return { data: await options.nativeQuery(request) };
            },
          }),
        },
      },
      libraries: {
        ReactRouterDOM: {
          NavLink: props => React.createElement("NavLink", props, props.children),
          useLocation: () => ({ pathname: path }),
        },
        FontAwesomeSolid: {},
        Apollo: { gql: source => source },
      },
      register: {
        route(...args) {
          routes.push(args);
          options.register?.();
        },
      },
      patch: {
        before(name, fn) {
          patchNames.push(name);
          patches.set(name, fn);
          options.patch?.(name);
        },
      },
    },
  });
  installRegistration(window, { error: (...args) => errors.push(args) });
  class Observer {
    constructor(callback) {
      this.callback = callback;
      this.connected = false;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
      this.connected = true;
    }
    disconnect() {
      this.connected = false;
    }
  }
  // Set once the page has had a click or key press that counts for the browser.
  const navigator = { userActivation: { hasBeenActive: false } };
  /** With soundBlocked it refuses sound, as browsers do on a page nobody has pressed yet. */
  class Audio {
    play() {
      if (!options.soundBlocked || navigator.userActivation.hasBeenActive) return new Promise(() => {});
      return Promise.reject(Object.assign(new Error("play() failed"), { name: "NotAllowedError" }));
    }
  }
  const context = vm.createContext({
    window,
    document,
    navigator,
    Audio,
    HTMLVideoElement: Video,
    performance: {
      now: () => now,
      // How the page reached Stash: HTTP/2 unless a test says otherwise.
      getEntriesByType: type => (type === "navigation" ? [{ nextHopProtocol: options.protocol ?? "h2" }] : []),
    },
    MutationObserver: Observer,
    console: { error: (...args) => errors.push(args) },
    URL,
    BroadcastChannel: FakeBroadcastChannel,
    URLSearchParams,
    AbortController,
    Set,
  });
  const load = () => vm.runInContext(sourceFor("DirtyMultiscreen"), context);
  // Something to show instead of the page, such as a control of the settings tab.
  let shown = null;
  function render() {
    if (shown) return renderer.render(shown());
    const native = React.createElement("original-nav", {});
    return renderer.render(
      mounted
        ? mode === "route" && routes[0]
          ? React.createElement(routes[0][1], {})
          : patches.get("MainNavBar.UtilityItems")?.({ children: native })[0].children
        : null,
    );
  }
  const flush = () => renderer.flush(render, 80);
  return {
    owners: renderer.owners,
    window,
    document,
    navigator,
    grid,
    route,
    cellOf,
    show(view) {
      shown = view;
      renderer.invalidate();
      return flush();
    },
    context,
    React,
    hub,
    routes,
    patches,
    patchNames,
    settingControls,
    calls,
    saved,
    heldSaves,
    notices,
    operations,
    confirms,
    grids,
    layouts,
    gridSizes,
    errors,
    timers,
    observers,
    media,
    screens,
    /** The players of a screen: the one on show, then any that loads behind it. */
    playersOf: screen =>
      [...media.values()]
        .filter(pair => pair.screen === screen && pair.video.isConnected)
        .sort((a, b) => a.waiting - b.waiting),
    nativeCalls,
    menuCloses,
    menuToggle,
    screenMenu,
    storage,
    localStorage,
    load,
    flush,
    get tree() {
      return renderer.tree;
    },
    nodes: predicate => findAll(renderer.tree, predicate),
    async resize(width, height) {
      window.innerWidth = width;
      window.innerHeight = height;
      window.emit("resize");
      await flush();
    },
    button: label => findAll(renderer.tree, node => node.type === "IconButton" && node.props.ariaLabel === label)[0],
    async tick(delay) {
      for (const [id, timer] of [...timers])
        if (delay === undefined || timer.delay === delay) {
          timers.delete(id);
          timer.fn();
        }
      await flush();
    },
    async advanceTime(milliseconds) {
      now += milliseconds;
      for (const [id, timer] of [...timers]) {
        if (timer.due > now || !timers.delete(id)) continue;
        timer.fn();
      }
      await flush();
    },
    async path(value) {
      path = value;
      renderer.invalidate();
      await flush();
    },
    async mode(value) {
      mode = value;
      renderer.invalidate();
      await flush();
    },
    async rerender() {
      renderer.invalidate();
      await flush();
    },
    async unmount() {
      mounted = false;
      renderer.invalidate();
      await flush();
    },
    text: () => text(renderer.tree),
    replacePlayer(pair) {
      const next = newMedia();
      pair.player = next.player;
      pair.persist = next.persist;
      pair.tile.querySelector = next.tile.querySelector;
      pair.video = next.video;
      pair.video.tile = pair.tile;
      for (const observer of observers) if (observer.connected) observer.callback();
      return pair;
    },
  };
}
module.exports = { createMultiscreenHarness, FakeBroadcastChannel };
