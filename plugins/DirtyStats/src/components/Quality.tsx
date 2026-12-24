import { ChartPage, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { aggregateQualityEfficiency } from "../domain/analytics";
import { qualityEfficiencyOption } from "../domain/chartOptions";
import { formatBytes } from "../domain/growth";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { PageProps } from "../props";
import type { ChartEvent } from "../types";

function tooltip(p: ChartEvent) {
  return (
    p.data.title +
    "\nRating " +
    p.value[1].toFixed(1) +
    "/10\n" +
    p.value[0].toFixed(1) +
    " min/GiB\n" +
    Math.round(p.data.duration / 60) +
    " min in " +
    formatBytes(p.data.bytes)
  );
}

export function QualityEfficiencyPage(props: PageProps): R.ReactElement | null {
  const page = useChartPage({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsQualityEfficiency($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id title rating100 files{id size duration}}}}",
  });
  const { rows: scenes, selected } = page;
  const stats = React.useMemo(() => aggregateQualityEfficiency(scenes), [scenes]);
  usePageChart(page, { shown: stats.points.length, option: () => qualityEfficiencyOption(stats, tooltip) }, [stats]);
  const matching = React.useMemo(() => {
    const eligible = new Set(stats.points.map(point => point.id));
    return scenes.filter(
      scene => eligible.has(String(scene.id)) && (selected == null || String(scene.id) === selected),
    );
  }, [scenes, selected, stats]);
  return (
    <ChartPage
      page={page}
      summary={page.loading ? "Calculating efficiency..." : formatCount(stats.points.length) + " comparable scenes"}
      failure="scenes"
      label="Scene quality and storage efficiency"
      shown={stats.points.length}
      filename="DirtyStats-quality-efficiency.png"
      image="Bubble plot of scene storage efficiency versus rating. Bubble area represents total file size."
      empty={
        <StatsState
          title="No comparable scenes match these filters."
          detail="A scene needs a rating plus file size and duration."
        />
      }
      about="Each bubble is a scene. Farther right means more playable minutes per GiB; higher means a better rating; bubble area represents its total file size. Click a bubble to show that scene below."
      omitted={
        stats.missingRating || stats.missingFileData
          ? formatCount(stats.missingRating) +
            " scenes without a rating and " +
            formatCount(stats.missingFileData) +
            " without usable file size and duration were omitted."
          : null
      }
      scenes={matching}
      title={selected == null ? "Scenes" : "Selected scene"}
      clearLabel="Show all scenes"
    />
  );
}
