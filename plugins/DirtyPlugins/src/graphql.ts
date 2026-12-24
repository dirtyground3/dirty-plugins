import { pluginResult } from "./shared/values";

export type GraphqlOptions = { signal?: AbortSignal };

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

/** One plugin operation's own answer; a failure keeps the message Stash or the program gave. */
export async function callPlugin<T>(pluginId: string, args: Record<string, unknown>): Promise<T> {
  const data = await graphql<{ runPluginOperation: unknown }>(
    "mutation DirtyPluginsOperation($pluginId:ID!,$args:Map!){" + "runPluginOperation(plugin_id:$pluginId,args:$args)}",
    { pluginId, args },
  );
  return pluginResult(data.runPluginOperation) as T;
}
