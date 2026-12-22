import type { ComponentType, ReactNode } from "react";
import { hub, React, ui } from "./host";

interface LazyText {
  loading: string;
  failed: string;
  /** Places the loading and error states, for example inside the page's own container. */
  frame?(state: ReactNode): ReactNode;
}

/** A component from an on-demand chunk: loaded when first shown, kept, and retried after a failed load. */
export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { loading, failed, frame = state => state }: LazyText,
): ComponentType<P> {
  let loaded: Promise<ComponentType<P>> | null = null;
  const loadOnce = () =>
    (loaded ||= load().catch(error => {
      loaded = null;
      throw error;
    }));
  return function Lazy(props: P) {
    const [Component, setComponent] = React.useState<ComponentType<P> | null>(null);
    const [error, setError] = React.useState("");
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
      let active = true;
      loadOnce().then(
        component => {
          if (active) setComponent(() => component);
        },
        failure => {
          if (active) setError(failure instanceof Error ? failure.message : String(failure));
        },
      );
      return () => {
        active = false;
      };
    }, [attempt]);
    if (Component) return <Component {...props} />;
    if (!error) return <>{frame(<ui.StateView title={loading} />)}</>;
    const retry = () => {
      setError("");
      setAttempt(value => value + 1);
    };
    return (
      <>
        {frame(
          <ui.StateView
            title={failed}
            detail={hub.captureEnabled(window.location.search) ? "Details hidden" : error}
            role="alert"
            actions={<ui.Button onClick={retry}>Retry</ui.Button>}
          />,
        )}
      </>
    );
  };
}
