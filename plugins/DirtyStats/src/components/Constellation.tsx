import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { aggregateConstellation, constellationScenes } from "../domain/analytics";
import { constellationOption } from "../domain/chartOptions";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import { useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";
import type { ConstellationSelection, StatsPerformer, StatsScene } from "../types";

export function ConstellationPage(props: PageProps): R.ReactElement | null {
  const [maxPerformers] = useStatsSetting("constellationMaxPerformers");
  const [minShared] = useStatsSetting("constellationMinShared");
  const page = useChartPage<StatsScene & StatsPerformer, ConstellationSelection>({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsConstellation($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id performers{id name gender}}}}",
    resetOn: [maxPerformers, minShared],
  });
  const { rows: scenes, selected, setSelected, chartRef, chartTheme } = page;
  const stats = React.useMemo(
    () => aggregateConstellation(scenes, maxPerformers, minShared),
    [scenes, maxPerformers, minShared],
  );
  const matching = React.useMemo(() => constellationScenes(scenes, selected), [scenes, selected]);
  usePageChart(
    page,
    {
      shown: stats.nodes.length,
      option: () => constellationOption(stats),
      clicks: chart =>
        chart.on("click", event => {
          if (event.componentType !== "series") return;
          const choice =
            event.dataType === "edge"
              ? {
                  type: "pair",
                  ids: [event.data.source, event.data.target],
                  label: event.data.sourceName + " + " + event.data.targetName,
                  key: "pair:" + event.data.id,
                }
              : {
                  type: "performer",
                  ids: [event.data.id],
                  label: event.data.name,
                  key: "performer:" + event.data.id,
                };
          setSelected(current => (current && current.key === choice.key ? null : choice));
        }),
    },
    [stats],
  );
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.dispatchAction({ type: "downplay", seriesIndex: 0 });
    if (!selected) return;
    const dataType = selected.type === "pair" ? "edge" : "node";
    const dataIndex =
      dataType === "edge"
        ? stats.links.findIndex(link => "pair:" + link.id === selected.key)
        : stats.nodes.findIndex(item => "performer:" + item.id === selected.key);
    if (dataIndex >= 0) chart.dispatchAction({ type: "highlight", seriesIndex: 0, dataType, dataIndex });
  }, [selected, stats, chartTheme]);
  return (
    <ChartPage
      page={page}
      summary={
        page.loading
          ? "Building constellation..."
          : formatCount(stats.totalScenes) +
            " matching scenes · " +
            formatCount(stats.totalPerformers) +
            " performers · " +
            formatCount(stats.nodes.length) +
            " shown · " +
            formatCount(stats.totalConnections) +
            " connections · " +
            formatCount(stats.links.length) +
            " shown" +
            (stats.hiddenConnections ? " · " + formatCount(stats.hiddenConnections) + " hidden" : "")
      }
      failure="scenes"
      label="Cast constellation"
      shown={stats.nodes.length}
      controls={
        <React.Fragment>
          <SettingSelect
            name="constellationMaxPerformers"
            label="Maximum performers"
            format={value => value || "All"}
          />
          <SettingSelect name="constellationMinShared" label="Minimum shared scenes" />
        </React.Fragment>
      }
      filename="DirtyStats-cast-constellation.png"
      image="Network of performers connected by matching scenes. Larger performers appear in more scenes; thicker lines represent more shared scenes."
      imageClass="dirty-stats-constellation-chart"
      empty={<StatsState title="No performers occur in the matching scenes." />}
      about={
        !page.loading && !page.error && stats.nodes.length
          ? (stats.hiddenConnections
              ? "The display keeps strongest connections and a spanning forest within 5,000 edges. Collaborator counts include hidden connections. "
              : "") +
            "Click a performer to show their scenes, or click a connection to show shared scenes. Click the same item again to clear it. Drag performers to rearrange the graph; scroll to zoom and drag the background to pan."
          : null
      }
      scenes={matching}
      title={
        !selected
          ? "Scenes"
          : selected.type === "pair"
            ? "Scenes shared by " + selected.label
            : "Scenes with " + selected.label
      }
      clearLabel="Show all scenes"
    />
  );
}
