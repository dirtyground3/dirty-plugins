import { runHubOperation } from "../../../DirtyPlugins/src/shared/hubOperations";
import { React, hub } from "../runtime";

export interface StashDbState<T> {
  answer: T | null;
  error: string;
  loading: boolean;
}

/** Asks StashDB through the hub, which keeps its answers for a day; a refresh asks again. Null asks nothing. */
export function useStashDb<T>(question: Record<string, unknown> | null, refresh = false): StashDbState<T> {
  const [state, setState] = React.useState<StashDbState<T> & { key: string }>({
    key: "",
    answer: null,
    error: "",
    loading: true,
  });
  const key = question ? JSON.stringify(question) : "";
  React.useEffect(() => {
    if (!key) return;
    let active = true;
    runHubOperation<T>(hub, { ...JSON.parse(key), refresh })
      .then(answer => {
        if (active) setState({ key, answer, error: "", loading: false });
      })
      .catch(error => {
        if (active) setState({ key, answer: null, error: error.message || String(error), loading: false });
      });
    return () => {
      active = false;
    };
  }, [key, refresh]);
  // An answer to an earlier question is not one to this.
  return key === state.key ? state : { answer: null, error: "", loading: key !== "" };
}
