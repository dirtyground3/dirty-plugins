import { constants, defaults } from "@generated/dirtyStats.settings";
import { options as hubOptions } from "@generated/dirtyPlugins.settings";
import { React, hub } from "./runtime";
import type { SaveController } from "../../DirtyPlugins/src/save";
import type { HubApi } from "../../DirtyPlugins/src/types";
import type { SettingValue, StatsSettings } from "./types";
interface SaveRequest {
  names: string[];
  snapshot: Record<string, unknown>;
}
let loadGeneration = 0;
const PLUGIN_ID = "dirtyStats";
// Choices and defaults come from schemas/dirtyStats.settings.json; the suite theme keys from the hub's schema.
export const STATS_SETTING_SPECS = {
  visualTheme: { options: hubOptions.visualTheme.map(option => option.value) },
  showInMenu: { options: [false, true] },
  replaceStatsPage: { options: [false, true] },
  hideWidgetTitles: { options: [false, true] },
  ...(Object.fromEntries(Object.entries(constants.displayOptions).map(([name, options]) => [name, { options }])) as {
    [K in keyof typeof constants.displayOptions]: { options: (typeof constants.displayOptions)[K] };
  }),
};
export const statsSettings: StatsSettings = {
  visualTheme: hub?.theme.currentKey,
  showInMenu: defaults.showInMenu,
  replaceStatsPage: defaults.replaceStatsPage,
  hideWidgetTitles: defaults.hideWidgetTitles,
  ...constants.displayDefaults,
};
const statsSettingsListeners = new Set<() => void>();
let statsSettingsRevision = 0;
let statsSettingsSaveController: SaveController<SaveRequest, Awaited<ReturnType<HubApi["configurePlugin"]>>> | null =
  null;
const statsSettingsDirtyNames = new Set<string>();
let statsSettingsExtras: Record<string, unknown> = {};
let statsSettingsSaveStatus = { state: "", message: "" };
const statsSaveStatusListeners = new Set<() => void>();
let statsSaveStatusRevision = 0;
/** Chart colors the suite palette in dirtyPlugins.css has no role for. */
const CHART_COLORS: Record<string, { tagLow: number[]; tagHigh: number[]; palette: string[] }> = {
  classic: {
    tagLow: [54, 70, 85],
    tagHigh: [243, 199, 121],
    palette: ["#54d5ca", "#5687a2", "#f3c779", "#bc8542", "#8eb8f5", "#f29aaa", "#d9a6e8", "#aeb8c2"],
  },
  candy: {
    tagLow: [98, 69, 107],
    tagHigh: [255, 209, 102],
    palette: ["#ff82cb", "#7ee7e7", "#ffd166", "#b894ff", "#ff9f68", "#82e6a8", "#ff8fab", "#9eb5ff"],
  },
  tropical: {
    tagLow: [53, 111, 113],
    tagHigh: [255, 127, 110],
    palette: ["#65e8ca", "#ff7f6e", "#ffd166", "#49a9d8", "#f78fb3", "#8dd17e", "#f29e4c", "#8c9eff"],
  },
  arcade: {
    tagLow: [73, 52, 103],
    tagHigh: [249, 248, 113],
    palette: ["#2de2e6", "#ff3864", "#f9f871", "#8b5cf6", "#ff7edb", "#62ff91", "#ff9f1c", "#4d8cff"],
  },
  paper: {
    tagLow: [224, 207, 170],
    tagHigh: [231, 111, 81],
    palette: ["#0b7274", "#e76f51", "#f2b134", "#5c7cba", "#9b6aa2", "#6a994e", "#d76d93", "#657786"],
  },
  destijl: {
    tagLow: [220, 220, 220],
    tagHigh: [220, 94, 95],
    palette: ["#5b9acf", "#dc5e5f", "#282828", "#24577f", "#973637", "#8a8a8a", "#87b5da", "#e68c8d"],
  },
  "destijl-dark": {
    tagLow: [69, 69, 69],
    tagHigh: [220, 94, 95],
    palette: ["#5b9acf", "#dc5e5f", "#dcdcdc", "#87b5da", "#ee9293", "#8a8a8a", "#a4c8e4", "#b8b8b8"],
  },
  stockstash: {
    tagLow: [57, 75, 89],
    tagHigh: [72, 175, 240],
    palette: ["#48aff0", "#ffb366", "#3dcc91", "#ff7373", "#ad99ff", "#2ee6d6", "#ffc940", "#a7b6c2"],
  },
};
export function chartColors() {
  return CHART_COLORS[statsSettings.visualTheme] || CHART_COLORS.classic;
}

/** A color of the current suite theme: its --dirty-theme-* role in dirtyPlugins.css. */
export function themeColor(role: string) {
  return hub.theme.readRole(document.documentElement, "--dirty-theme-" + role);
}

export function parseStatsSetting(name: string, value: unknown) {
  const spec = (STATS_SETTING_SPECS as Record<string, { options: SettingValue[] }>)[name];
  if (!spec) return null;
  for (let index = 0; index < spec.options.length; index += 1) {
    if (spec.options[index] === value) return spec.options[index];
  }
  for (let stringIndex = 0; stringIndex < spec.options.length; stringIndex += 1) {
    if (String(spec.options[stringIndex]) === String(value)) return spec.options[stringIndex];
  }
  return null;
}

function notifyStatsSettings() {
  statsSettingsRevision += 1;
  statsSettingsListeners.forEach(listener => {
    listener();
  });
}

export function syncSuiteTheme(key: string) {
  const next = hub.theme.normalizeKey(key);
  if (!next || statsSettings.visualTheme === next) return;
  statsSettings.visualTheme = next;
  notifyStatsSettings();
}

function setStatsSettingsSaveStatus(state: string, message: string) {
  statsSettingsSaveStatus = { state, message };
  statsSaveStatusRevision += 1;
  statsSaveStatusListeners.forEach(listener => {
    listener();
  });
}

export function scheduleStatsSettingsSave() {
  if (!statsSettingsSaveController)
    statsSettingsSaveController = hub.createSaveController({
      delay: 400,
      save: request => {
        request.names.forEach(name => {
          const current = Object.prototype.hasOwnProperty.call(statsSettings, name)
            ? statsSettings[name]
            : statsSettingsExtras[name];
          if (current === request.snapshot[name]) statsSettingsDirtyNames.delete(name);
        });
        return hub.configurePlugin(PLUGIN_ID, request.snapshot).catch(() => {
          // Reload and merge only this tab's changed keys on a revision conflict.
          return hub.getPluginSettings(PLUGIN_ID).then(latest => {
            const merged = Object.assign({}, latest || {});
            request.names.forEach(name => {
              merged[name] = request.snapshot[name];
            });
            return hub.configurePlugin(PLUGIN_ID, merged);
          });
        });
      },
      onError: (error, request) => {
        request.names.forEach(name => {
          statsSettingsDirtyNames.add(name);
        });
        console.warn("DirtyStats could not save its settings", error);
        hub.ui.notify("DirtyStats settings could not be saved. Retry or reload this page.", { tone: "error" });
      },
      onStatus: value => {
        const message =
          value.state === "pending"
            ? "Unsaved settings."
            : value.state === "saving"
              ? "Saving settings…"
              : value.state === "saved"
                ? "Settings saved."
                : "Could not save settings. Retry or reload this page.";
        setStatsSettingsSaveStatus(value.state, message);
      },
    });
  statsSettingsSaveController.schedule({
    names: Array.from(statsSettingsDirtyNames),
    snapshot: Object.assign({}, statsSettingsExtras, statsSettings),
  });
}

export function setStatsSetting(name: string, value: unknown) {
  const next = parseStatsSetting(name, value);
  if (next === null || statsSettings[name] === next) return;
  statsSettings[name] = next;
  statsSettingsDirtyNames.add(name);
  notifyStatsSettings();
  setStatsSettingsSaveStatus("pending", "Unsaved settings.");
  scheduleStatsSettingsSave();
}

export function statsSettingsFromStorage(stored: Record<string, unknown> | null) {
  const source = stored && typeof stored === "object" ? stored : {};
  const parsed: Partial<StatsSettings> = {};
  Object.keys(statsSettings).forEach(name => {
    const value = parseStatsSetting(name, source[name]);
    if (value !== null) parsed[name] = value;
  });
  return parsed;
}

export function loadStatsSettings() {
  const generation = ++loadGeneration;
  return hub
    .getPluginSettings(PLUGIN_ID)
    .then(stored => {
      if (generation !== loadGeneration) return;
      const parsed = statsSettingsFromStorage(stored);
      let changed = false;
      statsSettingsExtras = {};
      Object.keys(stored || {}).forEach(name => {
        if (!Object.prototype.hasOwnProperty.call(statsSettings, name)) statsSettingsExtras[name] = stored[name];
      });
      Object.keys(parsed).forEach(name => {
        if (statsSettings[name] !== parsed[name]) {
          statsSettings[name] = parsed[name]!;
          changed = true;
        }
      });
      if (changed) notifyStatsSettings();
      return hub.theme.ready.then(key => {
        if (generation === loadGeneration) syncSuiteTheme(key);
      });
    })
    .catch(error => {
      console.warn("DirtyStats could not load its display settings", error);
    });
}

export function useStatsSetting<K extends keyof StatsSettings & string>(
  name: K,
): [StatsSettings[K], (value: unknown) => void] {
  const [, setRevision] = React.useState(statsSettingsRevision);
  React.useEffect(() => {
    const listener = () => {
      setRevision(statsSettingsRevision);
    };
    statsSettingsListeners.add(listener);
    return () => {
      statsSettingsListeners.delete(listener);
    };
  }, [setRevision]);
  return [
    statsSettings[name],
    value => {
      setStatsSetting(name, value);
    },
  ];
}

export function useChartTheme() {
  // Rebuild chart options when the suite theme changes without refetching data.
  return useStatsSetting("visualTheme")[0];
}

export function getStatsSettingExtra<T>(name: string, fallback: T): T {
  return Object.prototype.hasOwnProperty.call(statsSettingsExtras, name) ? (statsSettingsExtras[name] as T) : fallback;
}

export function setStatsSettingExtra(name: string, value: unknown) {
  if (
    Object.prototype.hasOwnProperty.call(statsSettingsExtras, name) &&
    JSON.stringify(statsSettingsExtras[name]) === JSON.stringify(value)
  )
    return;
  statsSettingsExtras[name] = value;
  statsSettingsDirtyNames.add(name);
  setStatsSettingsSaveStatus("pending", "Unsaved settings.");
  scheduleStatsSettingsSave();
}

export function getSaveStatus() {
  return { ...statsSettingsSaveStatus };
}

export function subscribeSaveStatus(listener: () => void) {
  statsSaveStatusListeners.add(listener);
  return () => {
    statsSaveStatusListeners.delete(listener);
  };
}

export function getSaveStatusRevision() {
  return statsSaveStatusRevision;
}

/** Settles once the stored display settings have been read (or failed to load). */
export let statsSettingsReady: Promise<void> = Promise.resolve();

export function startStatsSettings() {
  statsSettingsReady = loadStatsSettings();
  return statsSettingsReady;
}
