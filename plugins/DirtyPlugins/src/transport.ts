import { CONFIGURATION_CHANGED_EVENT } from "./constants";
import { debugDescribe, debugGraphqlOperationName, debugLog, debugLogThrottled, debugNow } from "./debug";
import { applyVisualTheme } from "./theme";
import { asObject, pluginResult } from "./shared/values";

type GraphqlOptions = { signal?: AbortSignal };
type SettingsCopy = Record<string, { settings: Record<string, unknown>; revision: number }>;
const pluginRevisionCache: Record<string, number> = Object.create(null);
/**
 * Every plugin's saved settings, loaded in one backend call and shared by all getPluginSettings
 * callers: each backend call starts a Python process. A write, a configuration event or a hidden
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

export function runPluginOperation<T = Record<string, unknown>>(
  pluginId: string,
  args: Record<string, unknown>,
): Promise<T> {
  return graphql<{ runPluginOperation: unknown }>(
    "mutation DirtyPluginsOperation($pluginId:ID!,$args:Map!){" + "runPluginOperation(plugin_id:$pluginId,args:$args)}",
    { pluginId, args },
  ).then(data => pluginResult(data.runPluginOperation) as T);
}

export function runSharedOperation<T = Record<string, unknown>>(args: Record<string, unknown>): Promise<T> {
  return runPluginOperation<T>("dirtyPlugins", args).catch(error => {
    // Stash reports a failed launch with the full server path. Show only the generated filename.
    const message = error instanceof Error ? error.message : String(error);
    const hub = message.match(/\bdirty-plugins-hub-(?:local|[0-9a-f]{4,64})-[0-9a-f]{12}(?:\.exe)?\b/i);
    if (hub && /fork\/exec|exec:/i.test(message)) {
      throw new Error(
        "Stash could not start " +
          hub[0] +
          " on the Stash server. Check its execution permissions and antivirus quarantine, and on Linux or macOS /bin/sh and noexec mounts. The name changes with each update; reinstall DirtyPlugins if the file is missing.",
      );
    }
    throw error;
  });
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
      const copy: SettingsCopy = Object.create(null);
      for (const pluginId of new Set([...Object.keys(settings), ...Object.keys(revisions)]))
        copy[pluginId] = { settings: asObject(settings[pluginId]), revision: Number(revisions[pluginId]) || 0 };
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
    const stored = copy[pluginId];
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
