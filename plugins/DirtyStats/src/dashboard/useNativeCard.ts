import { React, api, hub } from "../runtime";

/** Loads one of Stash's own card components, which it only fetches with the list pages that use them. */
export function useNativeCard(loadable: string, name: "PerformerCard" | "SceneCard", wanted: boolean) {
  const [ready, setReady] = React.useState(Boolean(api.components[name]));
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    if (!wanted) return;
    if (api.components[name]) {
      setReady(true);
      return;
    }
    let active = true;
    hub.native
      .ensureComponents(loadable, [name])
      .then(() => {
        if (active) setReady(true);
      })
      .catch(loadError => {
        if (active) setError(loadError.message || String(loadError));
      });
    return () => {
      active = false;
    };
  }, [loadable, name, wanted]);
  return { ready, error };
}
