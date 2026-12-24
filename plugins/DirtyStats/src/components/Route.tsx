import { DashboardPage } from "../dashboard/Page";
import { FilterStatisticSelector, StatisticSelector } from "./Filters";
import { HighlightsPage } from "./Highlights";
import { CareersPage } from "./Careers";
import { DiscoverPage } from "./Discover";
import { MissingPage } from "./Missing";
import { PlayActivityPage } from "./Plays";
import { CaptureBlur, StatsSaveStatus, StatsState } from "./Primitives";
import { RewindInvite } from "./Rewind";
import { SkimPage } from "./Skim";
import { LibraryTotalsPage } from "./Totals";
import { UpgradesPage } from "./Upgrades";
import { nativeFilterQuery, statisticFilterSearch } from "../domain/filters";
import { entries, statisticOrder } from "../domain/registry";
import { React, api, hub } from "../runtime";
import { setStatsSettingExtra, statsSettingsReady } from "../settings";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

/** Pages about the whole library or your own viewing. The others analyze a group chosen with Stash's filters. */
const UNFILTERED: Record<string, R.ComponentType<UnfilteredPageProps>> = {
  dashboard: DashboardPage,
  libraryTotals: LibraryTotalsPage,
  playActivity: PlayActivityPage,
  highlights: HighlightsPage,
  skim: SkimPage,
  upgrades: UpgradesPage,
  missing: MissingPage,
  careers: CareersPage,
  discover: DiscoverPage,
};

export function DirtyStatsRoute(): R.ReactElement | null {
  const page = React.useRef<HTMLElement>(null);
  const location = api.libraries.ReactRouterDOM.useLocation();
  const history = api.libraries.ReactRouterDOM.useHistory();
  const statistic = statisticOrder.find(key => entries[key].route === location.pathname) || "origin";
  hub.react.usePageTitle("DirtyStats", entries[statistic].label);
  const Unfiltered = UNFILTERED[statistic];
  const sceneView = entries[statistic].entity === "scenes";
  // Readiness belongs to the view that loaded its native components. A route
  // change renders before its effect runs, so a shared boolean can mount the
  // next view's controls while their lazy components are still undefined.
  const state = React.useState<string | null>(null),
    ready = state[0] === statistic,
    setReadyStatistic = state[1];
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let active = true;
    setReadyStatistic(null);
    setError("");
    if (Unfiltered)
      return () => {
        active = false;
      };
    (async () => {
      await statsSettingsReady;
      if (!active) return;
      const search = statisticFilterSearch(statistic, location.search);
      if (search !== location.search) history.replace(Object.assign({}, location, { search }));
      if (sceneView) {
        await hub.native.ensureComponents("SceneList", ["FilteredSceneList", "SceneCard"]);
      } else {
        await hub.native.ensureComponents("Performers", ["FilteredPerformerList", "PerformerCard"]);
      }
      if (statistic === "ages") await hub.native.ensureComponents("Performers", ["FilteredPerformerList"]);
      if (active) setReadyStatistic(statistic);
    })().catch(err => {
      if (active) setError(err.message);
    });
    return () => {
      active = false;
    };
  }, [sceneView, statistic]);
  React.useEffect(() => {
    if (!ready || Unfiltered) return;
    const query = nativeFilterQuery(location.search);
    if (query) setStatsSettingExtra("statisticFilter_" + statistic, query);
  }, [ready, statistic, location.search]);
  if (Unfiltered) {
    return (
      <main ref={page} className="dirty-stats-page dirty-stats-dashboard-page">
        <StatsSaveStatus />
        <Unfiltered selector={<StatisticSelector value={statistic} />} />
        <RewindInvite />
        <CaptureBlur />
      </main>
    );
  }
  return (
    <main ref={page} className="dirty-stats-page dirty-stats-native-filters">
      <StatsSaveStatus />
      {ready ? <FilterStatisticSelector page={page} value={statistic} /> : null}
      {error ? (
        <StatsState detail={error} role="alert" title="Could not load the native filters" />
      ) : ready &&
        (statistic !== "ages" || api.components.FilteredPerformerList) &&
        (sceneView ? api.components.FilteredSceneList : api.components.FilteredPerformerList) ? (
        React.createElement(sceneView ? api.components.FilteredSceneList : api.components.FilteredPerformerList, {
          key: statistic,
          view: sceneView ? "scenes" : "performers",
          alterQuery: true,
          extraCriteria: { dirtyStats: true },
        })
      ) : (
        <StatsState detail="Loading filters…" title="Loading" />
      )}
      <RewindInvite />
      <CaptureBlur />
    </main>
  );
}
