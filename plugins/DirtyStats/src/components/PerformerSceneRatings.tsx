import { ChartPage, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { aggregatePerformerSceneRatings, performerVariables } from "../domain/analytics";
import { performerSceneRatingOption, performerSceneRatingSeriesData } from "../domain/chartOptions";
import { PERFORMER_SCENE_RATINGS_QUERY } from "../domain/data";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { PageProps } from "../props";
import type { StatsPerformerWithSceneRatings } from "../types";

export function PerformerSceneRatingsPage(props: PageProps): R.ReactElement | null {
  const page = useChartPage<StatsPerformerWithSceneRatings>({
    filter: props.filter,
    resetOnRefresh: true,
    entity: "performers",
    query: PERFORMER_SCENE_RATINGS_QUERY,
    // Every performer carries all their scenes, so the pages are small.
    variables: number => {
      const variables = performerVariables(props.filter, number);
      return { ...variables, filter: { ...variables.filter, per_page: 100, sort: "id", direction: "ASC" } };
    },
  });
  const { rows: performers, selected } = page;
  const stats = React.useMemo(() => aggregatePerformerSceneRatings(performers), [performers]);
  usePageChart(
    page,
    {
      shown: stats.points.length,
      option: () => performerSceneRatingOption(stats, selected),
      seriesData: () => performerSceneRatingSeriesData(stats, selected),
    },
    [stats],
  );
  const matching = React.useMemo(
    () => (selected == null ? stats.points : stats.points.filter(point => point.id === selected)),
    [stats, selected],
  );
  return (
    <ChartPage
      page={page}
      summary={
        page.loading ? "Loading performers..." : formatCount(stats.points.length) + " performers with rated scenes"
      }
      failure="performers"
      label="Performer rating versus average scene rating"
      shown={stats.points.length}
      filename="DirtyStats-performer-vs-scene-rating.png"
      image="Scatter plot of performer rating versus average rating of their rated scenes, both out of ten."
      empty={<StatsState title="No performers with both a rating and rated scenes match these filters." />}
      about="Each dot is a distinct performer: performer rating on the x-axis and the average rating of their scenes on the y-axis, both out of ten. The average includes all rated scenes featuring that performer; unrated scenes are excluded. The dotted diagonal marks equal ratings: performers above it have a higher scene average than their own rating; performers below it have a lower scene average. Click a dot to show that performer below, or click it again to clear the selection."
      omitted={
        stats.missingRating || stats.missingScenes
          ? formatCount(stats.missingRating) +
            " performers without a rating and " +
            formatCount(stats.missingScenes) +
            " without rated scenes were omitted."
          : null
      }
      performers={matching}
      title={selected == null ? "Performers" : "Selected performer"}
      clearLabel="Show all performers"
    />
  );
}
