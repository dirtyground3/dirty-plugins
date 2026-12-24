import { ChartPage, useChartPage, usePageChart } from "./ChartPage";
import { useAgePerformerFilter } from "./Filters";
import { StatsState } from "./Primitives";
import { aggregateAges, scenesAtAge } from "../domain/ages";
import { filterAgeScenes, performerVariables } from "../domain/analytics";
import { ageOption } from "../domain/chartOptions";
import { usePageLoad } from "../domain/data";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import { themeColor } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";
import type { StatsPerformer, StatsScene } from "../types";

export function AgePage(props: PageProps): R.ReactElement | null {
  const performerModel = useAgePerformerFilter();
  const performerKey = JSON.stringify(performerModel ? performerVariables(performerModel, 1) : null);
  const loaded = useChartPage<StatsScene & StatsPerformer, number>({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsAges($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id date performers{id birthdate}}}}",
    resetOn: [performerKey],
  });
  const [matchingIds, setMatchingIds] = React.useState<string[] | null>(null);
  const [matchingLoading, setMatchingLoading] = React.useState(false);
  const [matchingError, setMatchingError] = React.useState("");
  usePageLoad<StatsPerformer>(
    {
      query:
        "query DirtyStatsAgePerformers($filter:FindFilterType!,$performerFilter:PerformerFilterType){findPerformers(filter:$filter,performer_filter:$performerFilter){count performers{id}}}",
      variables: number => {
        const variables = performerVariables(performerModel!, number);
        variables.filter.sort = "id";
        variables.filter.direction = "ASC";
        return variables;
      },
      collection: response => {
        const batch = response.findPerformers;
        return { count: batch!.count, rows: batch!.performers };
      },
      failureLabel: "The performer list changed while loading. Try Refresh.",
      enabled: Boolean(performerModel),
      onDisabled: () => {
        setMatchingIds(null);
      },
      onError: () => {
        setMatchingIds([]);
      },
      setLoading: setMatchingLoading,
      setError: setMatchingError,
      publish: result => {
        setMatchingIds(result.map(performer => performer.id));
      },
    },
    [performerKey, loaded.refreshes],
  );
  const page = { ...loaded, loading: loaded.loading || matchingLoading };
  const { rows: scenes, selected } = page;
  const matchingScenes = React.useMemo(() => filterAgeScenes(scenes, matchingIds), [scenes, matchingIds]);
  const selectedScenes = React.useMemo(() => scenesAtAge(matchingScenes, selected), [matchingScenes, selected]);
  const stats = React.useMemo(() => aggregateAges(matchingScenes), [matchingScenes]);
  usePageChart(
    page,
    {
      shown: true,
      option: () => ageOption(stats),
      seriesData: () =>
        stats.rows.map(row => ({
          value: row.count,
          itemStyle: { color: themeColor(selected === row.age ? "accent" : "primary") },
        })),
      clicks: chart =>
        chart.on("click", event => {
          if (event.componentType === "series" && Number.isFinite(Number(event.name)))
            page.setSelected(Number(event.name));
        }),
    },
    [stats],
  );
  return (
    <ChartPage
      page={page}
      alwaysPanel={true}
      summary={
        page.loading
          ? "Loading scene ages..."
          : formatCount(stats.countedScenes) +
            " of " +
            formatCount(stats.scenes) +
            " matching scenes have a performer age"
      }
      notice={
        matchingError ? (
          <StatsState detail={"Performer filters: " + matchingError} role="alert" title="Performer filter error" />
        ) : null
      }
      failure="scene ages"
      label="Scenes by performer age"
      shown={stats.rows.length}
      filename="DirtyStats-age-at-scene.png"
      image="Histogram of performer age in completed years at scene date versus distinct scene count."
      imageClass="dirty-stats-growth-chart dirty-stats-age-chart"
      empty={<StatsState title="No scenes with valid dates and performer birthdates match these filters." />}
      about="Click an age bar to show its scenes below. Each bar counts the matching scenes with a performer of that age on the scene date. A scene with performers of different ages appears in each of their bars."
      omitted={
        stats.missingSceneDates || stats.missingBirthdates
          ? formatCount(stats.missingSceneDates) +
            " scenes without valid full dates and " +
            formatCount(stats.missingBirthdates) +
            " performer appearances without usable birthdates were excluded."
          : null
      }
      scenes={selectedScenes}
      title={selected == null ? "Scenes" : "Scenes with a performer aged " + selected}
      clearLabel="Show all ages"
    />
  );
}
