import type { NativeComponent } from "../../../DirtyPlugins/src/types";
import { hub, React } from "../runtime";

/** One of Stash's own components, once the bundle that holds it is there. */
export function useNative(bundle: string, name: string) {
  const [Component, setComponent] = React.useState<NativeComponent | null>(null);
  React.useEffect(() => {
    let active = true;
    hub.native.ensureComponents(bundle, [name]).then(
      ([loaded]) => {
        if (active) setComponent(() => loaded);
      },
      error => console.error("DirtyUI could not load Stash's " + name, error),
    );
    return () => {
      active = false;
    };
  }, [bundle, name]);
  return Component;
}
