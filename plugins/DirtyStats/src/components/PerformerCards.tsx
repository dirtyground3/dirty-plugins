import { PerformerCards } from "./Cards";
import { useChartPage } from "./ChartPage";
import { StatsState, pageToolbar } from "./Primitives";
import { GROUP_REQUESTS } from "../domain/dashboard";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { PageProps } from "../props";

export function PerformerCardsPage(props: PageProps): R.ReactElement | null {
  const page = useChartPage({
    filter: props.filter,
    entity: "performers",
    query: GROUP_REQUESTS.performerCards.query,
  });
  const { rows: performers, loading, error } = page;
  return (
    <section className="dirty-stats-content">
      {pageToolbar(
        loading ? "Loading performers..." : formatCount(performers.length) + " matching performers",
        loading,
        page.refresh,
      )}
      {error ? (
        <StatsState detail={error + " Use Refresh to retry."} role="alert" title="Could not load performers" />
      ) : null}
      {!loading && !error ? <PerformerCards performers={performers} filter={props.filter} /> : null}
    </section>
  );
}
