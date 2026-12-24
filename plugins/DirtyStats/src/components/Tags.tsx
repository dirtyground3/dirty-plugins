import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import {
  TAG_DNA_VIEW_LABELS,
  aggregateTagClusters,
  aggregateTagDna,
  tagBarSeriesData,
  tagDnaMetricLabel,
  tagDnaScenes,
  tagDnaSeriesData,
} from "../domain/analytics";
import { tagBarOption, tagClusterOption, tagDnaOption } from "../domain/chartOptions";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import { useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";

export function TagDnaPage(props: PageProps): R.ReactElement | null {
  const [view] = useStatsSetting("tagDnaView");
  const [metric] = useStatsSetting("tagDnaColorMetric");
  const [maxTags] = useStatsSetting("tagDnaMaxTags");
  const page = useChartPage({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsTagDna($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id rating100 play_count tags{id name}}}}",
  });
  const { rows: scenes, selected, setSelected, chartRef, chartTheme } = page;
  const stats = React.useMemo(() => aggregateTagDna(scenes), [scenes]);
  const data = React.useMemo(
    () => tagDnaSeriesData(stats, metric, maxTags, selected),
    [stats, metric, maxTags, selected, chartTheme],
  );
  const clusters = React.useMemo(
    () => (view === "clusters" ? aggregateTagClusters(scenes, stats, maxTags) : null),
    [view, scenes, stats, maxTags],
  );
  const bars = React.useMemo(
    () => (view === "bars" ? tagBarSeriesData(stats, maxTags, selected) : null),
    [view, stats, maxTags, selected, chartTheme],
  );
  const shownTags = clusters ? clusters.nodes : bars || data;
  const selectedTag = React.useMemo(
    () => (selected == null ? null : stats.rows.find(row => row.id === selected)),
    [stats, selected],
  );
  const matching = React.useMemo(() => tagDnaScenes(scenes, selected), [scenes, selected]);
  React.useEffect(() => {
    if (selected != null && !shownTags.some(item => item.id === selected)) setSelected(null);
  }, [selected, shownTags]);
  usePageChart(
    page,
    {
      shown: shownTags.length,
      option: () => (clusters ? tagClusterOption(clusters) : bars ? tagBarOption(bars) : tagDnaOption(data, metric)),
    },
    [stats, clusters, view, metric, maxTags],
  );
  // Selecting a tag must not rebuild the chart: bars keep their scroll position and clusters their layout.
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (clusters) {
      chart.dispatchAction({ type: "downplay", seriesIndex: 0 });
      const dataIndex = clusters.nodes.findIndex(item => item.id === selected);
      if (dataIndex >= 0) chart.dispatchAction({ type: "highlight", seriesIndex: 0, dataType: "node", dataIndex });
    } else chart.setOption({ series: [{ data: bars || data }] });
  }, [selected]);
  const metricLabel = tagDnaMetricLabel(metric).toLowerCase();
  return (
    <ChartPage
      page={page}
      summary={
        page.loading
          ? "Loading scene tags..."
          : formatCount(stats.tags) +
            " tags · " +
            formatCount(stats.taggedScenes) +
            " tagged scenes · " +
            formatCount(stats.untaggedScenes) +
            " untagged"
      }
      failure="scene tags"
      label={"Tag DNA " + TAG_DNA_VIEW_LABELS[view].toLowerCase()}
      shown={shownTags.length}
      controls={
        <React.Fragment>
          <SettingSelect name="tagDnaView" label="View" format={value => TAG_DNA_VIEW_LABELS[value]} />
          {clusters || bars ? null : (
            <SettingSelect name="tagDnaColorMetric" label="Color by" format={tagDnaMetricLabel} />
          )}
          <SettingSelect name="tagDnaMaxTags" label="Maximum tags" format={value => value || "All"} />
          {clusters ? null : (
            <span
              className="dirty-stats-tag-color-key"
              title={
                bars
                  ? "Darker bars have fewer scenes; brighter bars have more."
                  : "Darker cells have a lower value; gold cells have a higher value."
              }
            >
              <span>Lower</span>
              <i aria-hidden={true} />
              <span>Higher</span>
            </span>
          )}
        </React.Fragment>
      }
      filename="DirtyStats-tag-dna.png"
      image={
        clusters
          ? "Cluster plot of tags that often appear on the same scenes, sized by distinct scene count."
          : bars
            ? "Bar chart of tags by average rating, colored by distinct scene count."
            : "Treemap of tags sized by distinct scene count and colored by " + metricLabel + "."
      }
      imageClass="dirty-stats-growth-chart dirty-stats-tag-chart"
      empty={
        <StatsState title={bars ? "No rated tags match these filters." : "No tagged scenes match these filters."} />
      }
      about={
        (clusters
          ? "Tags that often appear on the same scenes are linked and grouped by color; dot size represents distinct scene count. Hover over a tag to see its links, including those to other groups. Showing "
          : bars
            ? "Bar length represents average rating out of ten. Color represents distinct scene count, from dark for few scenes to bright for many. Tags without rated scenes are left out. Showing "
            : "Rectangle area represents distinct scene count. Color represents " +
              metricLabel +
              "; gray tags have no rated scenes. Showing ") +
        formatCount(shownTags.length) +
        " of " +
        formatCount(stats.tags) +
        " tags. Click a tag to show its scenes below."
      }
      scenes={matching}
      title={selectedTag ? "Scenes tagged " + selectedTag.name : "Scenes"}
      clearLabel="Show all scenes"
    />
  );
}
