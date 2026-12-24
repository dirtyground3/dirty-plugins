import { ChartPage, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { STUDIO_TREE_LEVELS, aggregateStudioTree, studioPath } from "../domain/analytics";
import { studioTreeOption } from "../domain/chartOptions";
import { STUDIO_TREE_QUERY } from "../domain/data";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { PageProps } from "../props";

export function StudioTreePage(props: PageProps): R.ReactElement | null {
  const page = useChartPage({ filter: props.filter, entity: "scenes", query: STUDIO_TREE_QUERY });
  const { rows: scenes, selected, setSelected } = page;
  // Remounting is how the chart leaves a studio it zoomed into on its own.
  const [view, setView] = React.useState(0);
  const stats = React.useMemo(() => aggregateStudioTree(scenes), [scenes]);
  const matching = React.useMemo(
    () =>
      selected == null ? scenes : scenes.filter(scene => studioPath(scene.studio).some(item => item.id === selected)),
    [scenes, selected],
  );
  const selectedStudio = matching.length ? studioPath(matching[0].studio).find(item => item.id === selected) : null;
  usePageChart(
    page,
    {
      shown: stats.nodes.length,
      option: () => studioTreeOption(stats.nodes, stats.total),
      // Fires for every zoom, including the center click that goes back up to the whole chart.
      clicks: chart =>
        chart.on("sunburstroottonode", event => {
          const id = event.targetNode?.getId();
          setSelected(id && scenes.some(scene => studioPath(scene.studio).some(item => item.id === id)) ? id : null);
        }),
    },
    [stats, view],
  );
  return (
    <ChartPage
      page={page}
      summary={
        page.loading
          ? "Loading scenes..."
          : formatCount(stats.studios) + " studios · " + formatCount(stats.total) + " matching scenes"
      }
      failure="scenes"
      label="Scenes per studio"
      shown={stats.nodes.length}
      filename="DirtyStats-scenes-per-studio.png"
      image="Multi-level pie chart of matching scenes per studio, with sub-studios in the outer rings."
      empty={<StatsState title="No studios match these filters." detail="None of the matching scenes has a studio." />}
      about={
        "The inner ring holds top-level studios and each ring outward holds their sub-studios, up to " +
        STUDIO_TREE_LEVELS +
        " levels. A gap in a ring is the share of scenes directly in the parent studio. Click a segment to zoom into that studio and show its scenes below; click the center to go back up."
      }
      omitted={
        (stats.missingStudio ? formatCount(stats.missingStudio) + " scenes without a studio were omitted. " : "") +
        (stats.merged
          ? formatCount(stats.merged) +
            " scenes from studios below level " +
            STUDIO_TREE_LEVELS +
            " count toward their level " +
            STUDIO_TREE_LEVELS +
            " studio."
          : "")
      }
      scenes={matching}
      title={selectedStudio ? "Scenes in " + selectedStudio.name : "Scenes"}
      clear={() => {
        setSelected(null);
        setView(current => current + 1);
      }}
      clearLabel="Show all scenes"
    />
  );
}
