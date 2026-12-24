// The Stats pages, compiled as their own file (assets/dirtyStatsPages.js) that loads when one opens.
import { onSettingsChanged } from "../../DirtyPlugins/src/shared/settingsChanged";
import { AgePage } from "./components/Ages";
import { BirthdayPage } from "./components/Birthdays";
import { ConstellationPage } from "./components/Constellation";
import { CountRatingPage } from "./components/Counters";
import { DashboardFilterCapture, PerformerFilterCapture } from "./components/Filters";
import { GrowthPage } from "./components/Growth";
import { StatsPage } from "./components/Origin";
import { PerformerCardsPage } from "./components/PerformerCards";
import { PerformerSceneRatingsPage } from "./components/PerformerSceneRatings";
import { QualityEfficiencyPage } from "./components/Quality";
import { RatingPage } from "./components/Ratings";
import { PerformerScatterPage } from "./components/Scatter";
import { StudioTreePage } from "./components/StudioTree";
import { StudioValuePage } from "./components/Studios";
import { TagDnaPage } from "./components/Tags";
import { entries } from "./domain/registry";
import { filterBridge, hub, installCharts, PLUGIN_ID, React } from "./runtime";
import { loadStatsSettings, startStatsSettings, syncSuiteTheme } from "./settings";
import type { ComponentType } from "react";
import type { PageProps } from "./props";
import type { StatsFilter } from "./runtime";

export { DirtyStatsRoute } from "./components/Route";

const PerformerRatingPage = (props: PageProps) => <RatingPage {...props} performerMode={true} />;

// Each statistic renders inside Stash's native list of its entity, on its own route.
const PAGES: Record<string, ComponentType<PageProps>> = {
  performerCards: PerformerCardsPage,
  origin: StatsPage,
  performerRatings: PerformerRatingPage,
  performerScatter: PerformerScatterPage,
  performerSceneRatings: PerformerSceneRatingsPage,
  birthdays: BirthdayPage,
  constellation: ConstellationPage,
  ratings: RatingPage,
  ages: AgePage,
  growth: GrowthPage,
  studios: StudioValuePage,
  studioTree: StudioTreePage,
  tags: TagDnaPage,
  countRating: CountRatingPage,
  qualityEfficiency: QualityEfficiencyPage,
};

interface NativeListProps {
  filter?: StatsFilter;
  extraCriteria?: { dirtyStats?: boolean; dirtyStatsAgeFilters?: boolean };
}

/** What a Stats page shows in place of a native list's items, or null to keep Stash's own list. */
export function renderList(entity: "performers" | "scenes", props: NativeListProps | undefined) {
  const filter = props?.filter,
    path = window.location.pathname;
  if (!filter) return null;
  if (path === entries.dashboard.route && filterBridge.activeEntity === entity)
    return <DashboardFilterCapture entity={entity} filter={filter} />;
  if (entity === "performers" && path === entries.ages.route && props.extraCriteria?.dirtyStatsAgeFilters)
    return <PerformerFilterCapture filter={filter} />;
  const key = Object.keys(PAGES).find(key => entries[key].route === path && entries[key].entity === entity);
  // Stash passes a list's extraCriteria to performer items but not to scene items.
  if (!key || (entity === "performers" && !props.extraCriteria?.dirtyStats)) return null;
  const Page = PAGES[key];
  return <Page filter={filter} />;
}

/** Runs once, when this file and the charts have loaded. */
export function start(chartModule: Parameters<typeof installCharts>[0]) {
  installCharts(chartModule);
  onSettingsChanged(PLUGIN_ID, () => void loadStatsSettings());
  hub.theme.subscribe(syncSuiteTheme);
  void startStatsSettings();
}
