import { LibraryTotals } from "../dashboard/Totals";
import { StatsState, pageHeading } from "./Primitives";
import { LIBRARY_STATS_QUERY } from "../domain/totals";
import { React, hub } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";
import type { LibraryStats } from "../types";

/** Stash's own figures always cover the whole library, so this page has no filters. */
export function LibraryTotalsPage(props: UnfilteredPageProps): R.ReactElement | null {
  const [stats, setStats] = React.useState<LibraryStats | null>(null);
  const [error, setError] = React.useState("");
  const [refreshes, setRefreshes] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setStats(null);
    setError("");
    hub
      .graphql<{ stats: LibraryStats }>(LIBRARY_STATS_QUERY, {}, { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setStats(result.stats);
      })
      .catch(loadError => {
        if (!controller.signal.aborted) setError(loadError.message || String(loadError));
      });
    return () => controller.abort();
  }, [refreshes]);
  return (
    <section className="dirty-stats-dashboard" aria-label="Default stats">
      {pageHeading(props.selector, !stats && !error, () => setRefreshes(refreshes + 1))}
      {error ? (
        <StatsState detail={error + " Use Refresh to retry."} role="alert" title="Could not load the default stats" />
      ) : stats ? (
        <LibraryTotals stats={stats} />
      ) : (
        <StatsState title="Loading default stats…" />
      )}
    </section>
  );
}
