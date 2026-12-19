import type { HubApi } from "../types";

/** Call a v2 operation even when the browser is running an older hub bundle. */
export function runHubOperation<T>(hub: Pick<HubApi, "runPluginOperation">, args: Record<string, unknown>) {
  return hub.runPluginOperation<T>("dirtyPlugins", { ...args, backendVersion: 2 }).catch(error => {
    if (String(error).includes("Unsupported DirtyPlugins operation mode: " + args.mode))
      throw new Error("Update DirtyPlugins and refresh this page.");
    throw error;
  });
}
