import { CONFIGURATION_CHANGED_EVENT } from "./constants";
import { debugDescribe, debugGraphqlOperationName, debugLog, debugLogThrottled, debugNow } from "./debug";
import { applyVisualTheme } from "./theme";
import { showMissingHub } from "./shared/missingHub";
import { asObject, pluginResult } from "./shared/values";

type GraphqlOptions = { signal?: AbortSignal };
type SettingsCopy = {
  settings: Record<string, { settings: Record<string, unknown>; revision: number }>;
  versions: Record<string, unknown>;
};
const pluginRevisionCache: Record<string, number> = Object.create(null);
/**
 * Every plugin's saved settings, loaded in one backend call and shared by all getPluginSettings
 * callers: each backend call starts a process. A write, a configuration event or a hidden
 * tab marks the copy out of date, and the next read loads it again.
 */
let settingsCopy: SettingsCopy | null = null;
let settingsLoad: Promise<SettingsCopy> | null = null;

export function rememberPluginRevision(pluginId: string, revision: unknown) {
  const value = Number(revision);
  if (Number.isFinite(value)) pluginRevisionCache[pluginId] = Math.max(pluginRevisionCache[pluginId] || 0, value);
}

export function graphql<T = Record<string, unknown>>(
  query: string,
  variables?: Record<string, unknown>,
  options?: GraphqlOptions,
): Promise<T> {
  return fetch("/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    signal: options && options.signal,
    body: JSON.stringify({ query, variables: variables || {} }),
  })
    .then(response => {
      if (!response.ok) throw new Error("Stash returned HTTP " + response.status);
      return response.json();
    })
    .then(result => {
      if (result.errors && result.errors.length) {
        throw new Error(result.errors.map((error: { message: string }) => error.message).join("; "));
      }
      if (!result.data) throw new Error("GraphQL response did not include data.");
      return result.data as T;
    });
}

/** The public client: graphql with throttled request/response debug entries. */
export function loggedGraphql<T = Record<string, unknown>>(
  query: string,
  variables?: Record<string, unknown>,
  options?: GraphqlOptions,
): Promise<T> {
  const operationName = debugGraphqlOperationName(query),
    started = debugNow();
  const elapsedMs = () => Math.round(debugNow() - started);
  debugLogThrottled(
    "graphql",
    "request " + operationName,
    {
      path: (window.location && window.location.pathname) || "",
      variables: debugDescribe(variables),
    },
    250,
  );
  return graphql<T>(query, variables, options).then(
    data => {
      debugLogThrottled("graphql", "response " + operationName, { elapsedMs: elapsedMs() }, 250);
      return data;
    },
    error => {
      debugLog("graphql", "FAILED " + operationName, {
        elapsedMs: elapsedMs(),
        error: String((error && error.message) || error),
      });
      throw error;
    },
  );
}

export async function runPluginOperation<T = Record<string, unknown>>(
  pluginId: string,
  args: Record<string, unknown>,
): Promise<T> {
  // The hub checks its own operations' versions, so a call such as the autosave sent while a tab
  // hides needs no settings read first; a hub without the operation reports an unsupported mode.
  if (typeof args.backendVersion === "number" && pluginId !== "dirtyPlugins") {
    const { versions } = await loadSettingsCopy();
    if (!(Number(versions[pluginId]) >= args.backendVersion)) {
      throw new Error("Update DirtyPlugins and refresh this page to run the " + pluginId + " backend.");
    }
  }
  try {
    const data = await graphql<{ runPluginOperation: unknown }>(
      "mutation DirtyPluginsOperation($pluginId:ID!,$args:Map!){" +
        "runPluginOperation(plugin_id:$pluginId,args:$args)}",
      { pluginId, args },
    );
    return pluginResult(data.runPluginOperation) as T;
  } catch (error) {
    // Native plugin manifests share the hub's filename. Never echo the server path.
    const message = error instanceof Error ? error.message : String(error);
    const hub = message.match(/\bdirty-plugins-hub(?:\.exe)?\b/i);
    if (hub && /fork\/exec|exec:/i.test(message)) {
      throw new Error(
        "Stash could not start " +
          hub[0] +
          ". Check execution permissions and antivirus quarantine, and on Linux or macOS check /bin/sh and noexec mounts. If the file is missing, wait for running tasks to finish, reinstall DirtyPlugins and refresh this page.",
      );
    }
    // A tab may still have the hub's JS after Stash removed its package.
    if (/plugin dirtyPlugins is disabled/i.test(message)) {
      showMissingHub();
      throw new Error("Enable DirtyPlugins in Stash and refresh this page.");
    }
    if (/internal system error|internal server error|invalid memory address|plugin .*not found/i.test(message)) {
      const current = await graphql<{ plugins: { id: string; enabled: boolean }[] }>("{plugins{id enabled}}").catch(
        () => null,
      );
      if (current?.plugins && !current.plugins.some(plugin => plugin.id === "dirtyPlugins" && plugin.enabled)) {
        showMissingHub();
        throw new Error("Enable or reinstall DirtyPlugins and refresh this page.");
      }
    }
    throw error;
  }
}

export function runSharedOperation<T = Record<string, unknown>>(args: Record<string, unknown>): Promise<T> {
  return runPluginOperation<T>("dirtyPlugins", args);
}

/** The next read loads every plugin's settings again; a load already under way is not kept. */
export function markSettingsOutOfDate() {
  settingsCopy = null;
  settingsLoad = null;
}

/** Plugins and other tabs announce their saves, and a tab coming back may have missed some. */
export function watchSettingsChanges() {
  window.addEventListener(CONFIGURATION_CHANGED_EVENT, markSettingsOutOfDate);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) markSettingsOutOfDate();
  });
}

function loadSettingsCopy(): Promise<SettingsCopy> {
  if (settingsCopy) return Promise.resolve(settingsCopy);
  if (settingsLoad) return settingsLoad;
  const load: Promise<SettingsCopy> = runSharedOperation({ mode: "getAllSettings", definitions: false }).then(
    snapshot => {
      const settings = asObject(snapshot.settings),
        revisions = asObject(snapshot.pluginRevisions);
      const copy: SettingsCopy = { settings: Object.create(null), versions: asObject(snapshot.backendVersions) };
      for (const pluginId of new Set([...Object.keys(settings), ...Object.keys(revisions)]))
        copy.settings[pluginId] = {
          settings: asObject(settings[pluginId]),
          revision: Number(revisions[pluginId]) || 0,
        };
      if (settingsLoad === load) settingsCopy = copy;
      return copy;
    },
  );
  settingsLoad = load;
  const settled = () => {
    if (settingsLoad === load) settingsLoad = null;
  };
  load.then(settled, settled);
  return load;
}

export function getPluginSettings(pluginId: string) {
  return loadSettingsCopy().then(copy => {
    const stored = copy.settings[pluginId];
    rememberPluginRevision(pluginId, stored ? stored.revision : 0);
    // Each caller gets its own object, so one caller's changes never reach another.
    return JSON.parse(JSON.stringify(stored ? stored.settings : {})) as Record<string, unknown>;
  });
}

export function configurePlugin(pluginId: string, input: Record<string, unknown>, expectedRevision?: number) {
  const args: Record<string, unknown> = { mode: "setSettings", pluginId, settings: asObject(input) };
  // Guard the read-modify-write cycle so a stale tab cannot overwrite a
  // newer value written by another session. Callers that merged a specific
  // read pass its revision; otherwise the latest read is used.
  const revisionToken = expectedRevision === undefined ? pluginRevisionCache[pluginId] : expectedRevision;
  if (revisionToken !== undefined && revisionToken !== null) args.expectedRevision = revisionToken;
  return runSharedOperation<{ revision: number; settings?: Record<string, unknown> }>(args).then(
    result => {
      markSettingsOutOfDate();
      rememberPluginRevision(pluginId, result && result.revision);
      if (pluginId === "dirtyPlugins") applyVisualTheme(input && input.visualTheme);
      return result;
    },
    error => {
      // A conflict means another tab saved: the caller's retry must read what it saved.
      markSettingsOutOfDate();
      throw error;
    },
  );
}
