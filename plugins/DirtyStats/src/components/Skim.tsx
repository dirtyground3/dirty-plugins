import { SkimBands, SkimList, SkimReel, SkimStops } from "../dashboard/Skim";
import { useNativeCard } from "../dashboard/useNativeCard";
import { SceneCards } from "./Cards";
import { useChartPage } from "./ChartPage";
import { StatsState, pageHeading } from "./Primitives";
import { NO_FILTER, docsCaptureEnabled } from "../domain/filters";
import { SKIM_QUERY, aggregateSkim, formatStay } from "../domain/skim";
import { React } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

export function SkimPage(props: UnfilteredPageProps): R.ReactElement | null {
  const page = useChartPage({ filter: NO_FILTER, entity: "scenes", query: SKIM_QUERY });
  const { rows: scenes, loading, error, selected } = page;
  const stats = React.useMemo(() => aggregateSkim(scenes), [scenes]);
  const band = stats.bands.find(item => item.name === selected);
  const shown = React.useMemo(() => {
    const byId = new Map(scenes.map(scene => [String(scene.id), scene]));
    return (band ? band.ids : stats.ids).map(id => byId.get(id)!);
  }, [scenes, stats, band]);
  const ready = !loading && !error;
  const cards = useNativeCard("SceneList", "SceneCard", !docsCaptureEnabled(window.location.search));
  const lists = (entity: "tags" | "performers", stay: string, skim: string) => (
    <React.Fragment>
      <SkimList title={stay} entity={entity} groups={stats[entity].stay} />
      <SkimList title={skim} entity={entity} groups={stats[entity].skim} most={stats[entity].stay[0]?.stay} />
    </React.Fragment>
  );
  return (
    <section className="dirty-stats-content dirty-stats-skim-page">
      {pageHeading(props.selector, loading, page.refresh)}
      {loading ? <StatsState title="Loading your watch time…" /> : null}
      {error ? (
        <StatsState detail={error + " Use Refresh to retry."} role="alert" title="Could not load scenes" />
      ) : null}
      {ready && stats.scenes ? (
        <section className="dirty-stats-map-panel dirty-ui-panel" aria-label="Skim or stay">
          <p className="dirty-stats-lead">
            You stay <strong>{formatStay(stats.stay)}</strong> per play, in scenes that last{" "}
            <strong>{formatStay(stats.length)}</strong>.
          </p>
          <SkimReel stats={stats} />
          <SkimBands stats={stats} selected={selected} onSelect={page.toggle} />
          <div className="dirty-stats-skim-lists">
            {lists("tags", "Tags that make you stay", "Tags you skim")}
            {lists("performers", "Performers who make you stay", "Performers you skim")}
          </div>
          <SkimStops stats={stats} />
        </section>
      ) : null}
      {ready && !stats.scenes ? (
        <StatsState title="Nothing watched yet" detail="Play some scenes to see how long you stay." />
      ) : null}
      {cards.error ? <StatsState detail={cards.error} role="alert" title="Could not load scene cards" /> : null}
      {ready && stats.scenes && (cards.ready || docsCaptureEnabled(window.location.search)) ? (
        <SceneCards
          scenes={shown}
          filter={NO_FILTER}
          title={band ? band.name + ": " + band.detail + " per play" : "Scenes that hold you longest"}
          selection={band != null}
          clearSelection={() => page.setSelected(null)}
          clearLabel="Show all scenes"
        />
      ) : null}
    </section>
  );
}
