import { ChartPage, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { aggregateStudios, loadStudioImage, studioSeriesData } from "../domain/analytics";
import { studioOption } from "../domain/chartOptions";
import { docsCaptureEnabled } from "../domain/filters";
import { formatBytes } from "../domain/growth";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import { useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";

export function StudioValuePage(props: PageProps): R.ReactElement | null {
  const [minScenes] = useStatsSetting("studioMinScenes");
  const [logoVersion, setLogoVersion] = React.useState(0);
  const docsCapture = React.useMemo(() => docsCaptureEnabled(window.location.search), []);
  const page = useChartPage({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsStudios($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id rating100 studio{id name image_path} files{id size}}}}",
    resetOn: [minScenes],
  });
  const { rows: scenes, selected, loading, error } = page;
  const stats = React.useMemo(() => aggregateStudios(scenes), [scenes]);
  const points = React.useMemo(
    () => stats.points.filter(point => point.rating != null && point.scenes >= minScenes),
    [stats, minScenes],
  );
  const maxBytes = React.useMemo(() => points.reduce((max, point) => Math.max(max, point.bytes), 0), [points]);
  const selectedStudio = React.useMemo(
    () => (selected == null ? null : stats.points.find(point => point.id === selected)),
    [stats, selected],
  );
  const matching = React.useMemo(
    () => (selected == null ? scenes : scenes.filter(scene => scene.studio && String(scene.studio.id) === selected)),
    [scenes, selected],
  );
  React.useEffect(() => {
    if (loading || error || docsCapture || !points.length) return;
    let active = true;
    const paths = points.map(point => point.image).filter(Boolean);
    if (!paths.length) return;
    Promise.all(paths.map(loadStudioImage)).then(() => {
      if (active) setLogoVersion(version => version + 1);
    });
    return () => {
      active = false;
    };
  }, [points, loading, error, docsCapture]);
  usePageChart(
    page,
    {
      shown: points.length,
      option: () => studioOption(points, maxBytes, selected),
      seriesData: () => studioSeriesData(points, maxBytes, selected),
    },
    [points, maxBytes, logoVersion],
  );
  const unratedStudios = stats.points.filter(point => point.rating == null).length;
  return (
    <ChartPage
      page={page}
      summary={
        loading
          ? "Loading scenes..."
          : formatCount(points.length) +
            " studios · " +
            formatCount(stats.total) +
            " matching scenes · " +
            formatBytes(stats.totalBytes)
      }
      failure="scenes"
      label="Studio scene count versus average rating"
      shown={points.length}
      controls={
        <SettingSelect name="studioMinScenes" label="Minimum scenes" format={value => (value === 1 ? "All" : value)} />
      }
      filename="DirtyStats-studio-value.png"
      image="Scatter plot of studio scene count versus average scene rating. Bubble size represents total file size."
      empty={<StatsState title="No rated studios match these filters." />}
      about="Each bubble is a studio: scene count on the x-axis, average scene rating out of ten on the y-axis, and bubble size representing total file size. Highly rated studios with few scenes appear near the upper left. Click a bubble to show that studio's scenes below."
      omitted={
        stats.missingStudio || unratedStudios || stats.missingSizes
          ? formatCount(stats.missingStudio) +
            " scenes without a studio, " +
            formatCount(unratedStudios) +
            " studios without a rated scene and " +
            formatCount(stats.missingSizes) +
            " files with an unavailable size were omitted."
          : null
      }
      scenes={matching}
      title={selectedStudio ? "Scenes by " + selectedStudio.name : "Scenes"}
      clearLabel="Show all scenes"
    />
  );
}
