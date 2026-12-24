import { PlayBars, PlayCalendar, hourName, playMetrics, playedOn } from "../dashboard/Plays";
import { useNativeCard } from "../dashboard/useNativeCard";
import { SceneCards } from "./Cards";
import { useChartPage } from "./ChartPage";
import { StatsState, pageHeading } from "./Primitives";
import { PLAYS_QUERY } from "../domain/data";
import { NO_FILTER, docsCaptureEnabled } from "../domain/filters";
import { aggregatePlays, scenesPlayedOn } from "../domain/plays";
import { React } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

/** The calendar scrolls back over this many weeks of history. */
const MOST_WEEKS = 520;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function PlayActivityPage(props: UnfilteredPageProps): R.ReactElement | null {
  const [now] = React.useState(() => new Date());
  const page = useChartPage({ filter: NO_FILTER, entity: "scenes", query: PLAYS_QUERY });
  const { rows: scenes, loading, error, selected } = page;
  const stats = React.useMemo(() => aggregatePlays(scenes, now, 53, MOST_WEEKS), [scenes, now]);
  const played = React.useMemo(() => scenesPlayedOn(scenes, selected), [scenes, selected]);
  const day = selected == null ? null : stats.weeks.flat().find(item => item.key === selected);
  const ready = !loading && !error;
  const cards = useNativeCard("SceneList", "SceneCard", !docsCaptureEnabled(window.location.search));
  return (
    <section className="dirty-stats-content dirty-stats-plays-page">
      {pageHeading(props.selector, loading, page.refresh)}
      {loading ? <StatsState title="Loading play activity…" /> : null}
      {error ? (
        <StatsState detail={error + " Use Refresh to retry."} role="alert" title="Could not load scenes" />
      ) : null}
      {ready && stats.plays ? (
        <section className="dirty-stats-map-panel dirty-ui-panel" aria-label="Play activity">
          <div className="dirty-stats-dashboard-metrics">{playMetrics(stats, "large")}</div>
          <div className="dirty-stats-plays">
            <PlayCalendar weeks={stats.weeks} selected={selected} onSelect={item => page.toggle(item.key)} />
            <div className="dirty-stats-plays-bars">
              <PlayBars title="Hours of the day" counts={stats.hours} name={hourName} labelEvery={3} />
              <PlayBars
                title="Days of the week"
                counts={stats.weekdays}
                name={index => WEEKDAYS[index]}
                labelEvery={1}
              />
            </div>
          </div>
        </section>
      ) : null}
      {ready && !stats.plays ? (
        <StatsState title="No plays yet" detail="The days you watch these scenes will show here." />
      ) : null}
      {cards.error ? <StatsState detail={cards.error} role="alert" title="Could not load scene cards" /> : null}
      {ready && stats.plays && (cards.ready || docsCaptureEnabled(window.location.search)) ? (
        <SceneCards
          scenes={played}
          filter={NO_FILTER}
          title={day ? playedOn(day.date) : "Most played scenes"}
          selection={selected != null}
          clearSelection={() => page.setSelected(null)}
          clearLabel="Show all days"
        />
      ) : null}
    </section>
  );
}
