import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import {
  aggregateCountRating,
  aggregateRepeatOffenders,
  countRatingLabel,
  countRatingSeriesData,
  repeatOffenderRowAtShare,
  repeatOffenderSeriesData,
} from "../domain/analytics";
import { countRatingOption, repeatOffenderOption } from "../domain/chartOptions";
import { React } from "../runtime";
import { useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";

export function CountRatingPage(props: PageProps): R.ReactElement | null {
  const [metric] = useStatsSetting("countRatingMetric");
  const page = useChartPage({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsCountRating($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id title rating100 play_count o_counter}}}",
    resetOn: [metric],
  });
  const { rows: scenes, selected } = page;
  const stats = React.useMemo(() => aggregateCountRating(scenes, metric), [scenes, metric]);
  usePageChart(
    page,
    {
      shown: stats.points.length,
      option: () => countRatingOption(stats, metric, selected),
      seriesData: () => countRatingSeriesData(stats, selected),
    },
    [stats, metric],
  );
  const matching = React.useMemo(
    () => (selected == null ? scenes : scenes.filter(scene => String(scene.id) === selected)),
    [scenes, selected],
  );
  const count = countRatingLabel(metric).toLowerCase();
  return (
    <ChartPage
      page={page}
      summary={page.loading ? "Loading scenes..." : stats.points.length + " rated scenes"}
      failure="scenes"
      label={"Scene rating versus " + count}
      shown={stats.points.length}
      controls={<SettingSelect name="countRatingMetric" label="Count" format={countRatingLabel} />}
      filename={"DirtyStats-" + metric + "-vs-scene-rating.png"}
      image={"Scatter plot of scene rating out of ten versus scene " + count + "."}
      empty={<StatsState title="No rated scenes match these filters." />}
      about={
        "Each dot is a distinct scene: scene rating out of ten on the x-axis and " +
        count +
        " on the y-axis. Use Count to switch between the scene's view count and its O count. Click a dot to show that scene below."
      }
      omitted={stats.missingRating ? stats.missingRating + " scenes without a rating were omitted." : null}
      scenes={matching}
      title={selected == null ? "Scenes" : "Selected scene"}
      clearLabel="Show all scenes"
    />
  );
}

export function RepeatOffenderPage(props: PageProps): R.ReactElement | null {
  const page = useChartPage({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsRepeatOffenders($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id title play_count}}}",
  });
  const { rows: scenes, selected } = page;
  const stats = React.useMemo(() => aggregateRepeatOffenders(scenes), [scenes]);
  usePageChart(
    page,
    {
      shown: stats.totalViews,
      option: () => repeatOffenderOption(stats, selected),
      seriesData: () => repeatOffenderSeriesData(stats, selected),
      clicks: chart =>
        chart.getZr().on("click", event => {
          const pixel = [event.offsetX, event.offsetY];
          if (!chart.containPixel({ gridIndex: 0 }, pixel)) return;
          const value = chart.convertFromPixel({ gridIndex: 0 }, pixel);
          const row = value && repeatOffenderRowAtShare(stats, value[0]);
          const rowPixel = row && chart.convertToPixel({ gridIndex: 0 }, [row.sceneShare, row.viewShare]);
          if (!rowPixel || Math.abs(rowPixel[0] - pixel[0]) > 12 || Math.abs(rowPixel[1] - pixel[1]) > 12) return;
          page.toggle(row!.id);
        }),
    },
    [stats],
  );
  const matching = React.useMemo(
    () => (selected == null ? scenes : scenes.filter(scene => String(scene.id) === selected)),
    [scenes, selected],
  );
  const topShare = Math.round(stats.topShare * 10) / 10;
  return (
    <ChartPage
      page={page}
      summary={
        page.loading
          ? "Loading scenes..."
          : stats.totalViews
            ? "Top 5% (" +
              stats.topCount +
              " scene" +
              (stats.topCount === 1 ? "" : "s") +
              ") account for " +
              topShare.toFixed(1) +
              "% of " +
              stats.totalViews +
              " recorded views"
            : stats.totalScenes + " scenes · no recorded views"
      }
      failure="scenes"
      label="Cumulative share of views by scene rank"
      shown={stats.totalViews}
      filename="DirtyStats-repeat-offender-curve.png"
      image="Curve showing the cumulative share of recorded views as scenes are added from most viewed to least viewed."
      empty={
        stats.totalScenes ? (
          <StatsState
            title="No recorded views match these filters."
            detail="Play some scenes to reveal how concentrated your viewing is."
          />
        ) : (
          <StatsState title="No scenes match these filters." />
        )
      }
      about="Scenes are ranked from most viewed to least viewed. A steep early rise means a small set receives most of your attention; the dashed diagonal shows an even distribution. Click a point on the curve to show that scene below."
      omitted={
        stats.totalViews
          ? stats.viewedScenes +
            " of " +
            stats.totalScenes +
            " scenes have at least one recorded view; " +
            (stats.totalScenes - stats.viewedScenes) +
            " have none."
          : null
      }
      scenes={matching}
      title={selected == null ? "Scenes" : "Selected scene"}
      clearLabel="Show all scenes"
    />
  );
}
