import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import {
  aggregateScatter,
  nearestScatterOption,
  scatterClickHitsPoint,
  scatterGuideForClick,
  scatterSeriesData,
} from "../domain/analytics";
import { scatterOption } from "../domain/chartOptions";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import { STATS_SETTING_SPECS, useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";

export function PerformerScatterPage(props: PageProps): R.ReactElement | null {
  const [minRating, setMinRating] = useStatsSetting("scatterMinRating");
  const [maxScenes, setMaxScenes] = useStatsSetting("scatterMaxScenes");
  const page = useChartPage({
    filter: props.filter,
    entity: "performers",
    query:
      "query DirtyStatsPerformerScatter($filter:FindFilterType!,$performerFilter:PerformerFilterType){findPerformers(filter:$filter,performer_filter:$performerFilter){count performers{id name rating100 scene_count}}}",
    resetOn: [minRating, maxScenes],
  });
  const { rows: performers, selected } = page;
  const stats = React.useMemo(
    () => aggregateScatter(performers, minRating, maxScenes),
    [performers, minRating, maxScenes],
  );
  usePageChart(
    page,
    {
      shown: stats.points.length,
      option: () => scatterOption(stats, selected, maxScenes, minRating),
      seriesData: () => scatterSeriesData(stats, selected),
      clicks: chart => {
        chart.on("click", event => {
          if (event.componentType === "series" && event.data?.id) page.toggle(event.data.id);
        });
        // A click on empty space near an axis moves that limit.
        chart.getZr().on("click", event => {
          const pixel = [event.offsetX, event.offsetY];
          if (!stats.points.length || !chart.containPixel({ gridIndex: 0 }, pixel)) return;
          if (scatterClickHitsPoint(chart, stats.points, pixel)) return;
          const value = chart.convertFromPixel({ gridIndex: 0 }, pixel);
          if (!value || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) return;
          let rect = { x: 0, y: 0, width: chart.getWidth(), height: chart.getHeight() };
          try {
            const gridModel = chart.getModel().getComponent("grid");
            if (gridModel && gridModel.coordinateSystem) rect = gridModel.coordinateSystem.getRect();
          } catch (_error) {
            /* keep the container fallback */
          }
          const guide = scatterGuideForClick(rect, pixel);
          if (guide === "scatterMinRating")
            setMinRating(nearestScatterOption(STATS_SETTING_SPECS.scatterMinRating.options, value[0]));
          else if (guide === "scatterMaxScenes")
            setMaxScenes(nearestScatterOption(STATS_SETTING_SPECS.scatterMaxScenes.options, value[1]));
        });
      },
    },
    [stats],
  );
  const hasLimits = minRating > 0 || maxScenes > 0;
  const matching = React.useMemo(() => {
    if (selected != null) return stats.points.filter(point => point.id === selected);
    return hasLimits ? stats.points.filter(point => point.highlight) : stats.points;
  }, [stats, selected, hasLimits]);
  return (
    <ChartPage
      page={page}
      summary={
        page.loading
          ? "Loading performers..."
          : formatCount(stats.points.length) +
            " rated performers · " +
            formatCount(stats.highlights) +
            " high rating, few scenes"
      }
      failure="performers"
      label="Performer rating versus scene count"
      shown={stats.points.length}
      controls={
        <React.Fragment>
          <SettingSelect
            name="scatterMinRating"
            label="Minimum rating"
            format={value => (value ? value + "+" : "Any")}
          />
          <SettingSelect name="scatterMaxScenes" label="Maximum scenes" format={value => value || "Any"} />
        </React.Fragment>
      }
      filename="DirtyStats-rating-vs-scenes.png"
      image="Scatter plot of performer rating out of ten versus number of scenes. Highlighted points have a high rating and few scenes."
      empty={<StatsState title="No rated performers match these filters." />}
      about="Each dot shows a performer's rating out of ten and their scene count. The cards below show performers who meet the selected limits. Click any dot to show that performer. Click empty space near the bottom to set the minimum rating or near the left to set the maximum scenes."
      omitted={
        stats.missingRating || stats.missingScenes
          ? formatCount(stats.missingRating) +
            " performers without a rating and " +
            formatCount(stats.missingScenes) +
            " with an unavailable scene count were omitted."
          : null
      }
      performers={matching}
      title={selected == null ? "Matching performers" : "Selected performer"}
      clearLabel="Clear selection"
    />
  );
}
