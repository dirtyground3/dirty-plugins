import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { aggregateCountRating, countRatingLabel, countRatingSeriesData } from "../domain/analytics";
import { countRatingOption } from "../domain/chartOptions";
import { formatCount } from "../domain/totals";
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
      summary={page.loading ? "Loading scenes..." : formatCount(stats.points.length) + " rated scenes"}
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
      omitted={stats.missingRating ? formatCount(stats.missingRating) + " scenes without a rating were omitted." : null}
      scenes={matching}
      title={selected == null ? "Scenes" : "Selected scene"}
      clearLabel="Show all scenes"
    />
  );
}
