import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { aggregateRatings, ratingBars, ratingSeriesData, sceneRating } from "../domain/analytics";
import { ratingOption } from "../domain/chartOptions";
import { onPlotClick } from "../domain/charts";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import { useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";

export function RatingPage(props: PageProps): R.ReactElement | null {
  const performerMode = Boolean(props.performerMode),
    entity = performerMode ? "performers" : "scenes",
    label = performerMode ? "Performer ratings" : "Scene ratings",
    setting = performerMode ? "performerRatingRounding" : "sceneRatingRounding";
  const [rounding] = useStatsSetting(setting);
  const page = useChartPage({
    filter: props.filter,
    resetOnRefresh: true,
    entity,
    query: performerMode
      ? "query DirtyStatsPerformerRatings($filter:FindFilterType!,$performerFilter:PerformerFilterType){findPerformers(filter:$filter,performer_filter:$performerFilter){count performers{id rating100}}}"
      : "query DirtyStatsRatings($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id rating100}}}",
    resetOn: [rounding],
  });
  const { rows, selected } = page;
  const stats = React.useMemo(() => aggregateRatings(rows, rounding), [rows, rounding]);
  const bars = React.useMemo(() => ratingBars(stats.rows, rounding, true), [stats, rounding]);
  const matching = React.useMemo(
    () => (selected == null ? rows : rows.filter(row => sceneRating(row, rounding) === selected)),
    [rows, selected, rounding],
  );
  usePageChart(
    page,
    {
      shown: stats.total,
      option: () => ratingOption(bars, stats.total, entity),
      seriesData: () => ratingSeriesData(bars, selected),
      clicks: chart =>
        onPlotClick(chart, ([index]) => {
          if (bars[index]?.value) page.toggle(bars[index].name);
        }),
    },
    [bars],
  );
  return (
    <ChartPage
      page={page}
      summary={page.loading ? "Loading " + entity + "..." : formatCount(stats.total) + " matching " + entity}
      failure={entity}
      label={label}
      shown={stats.total}
      controls={
        <SettingSelect name={setting} label="Rating rounding" format={value => (value === 0 ? "Exact" : value)} />
      }
      filename={performerMode ? "DirtyStats-performer-ratings.png" : "DirtyStats-scene-ratings.png"}
      image={"Bar chart of distinct " + entity + " by rating out of ten, including unrated " + entity + "."}
      empty={<StatsState title={"No " + entity + " match these filters."} />}
      {...(performerMode ? { performers: matching } : { scenes: matching })}
      title={
        selected == null ? undefined : selected === "Unrated" ? "Unrated " + entity : label + ": " + selected + "/10"
      }
      clearLabel="Show all ratings"
    />
  );
}
