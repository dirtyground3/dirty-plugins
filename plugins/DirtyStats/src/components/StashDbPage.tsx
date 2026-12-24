import { SelectControl } from "../dashboard/Controls";
import { useChartPage } from "./ChartPage";
import { StatsState, pageHeading } from "./Primitives";
import { NO_FILTER, docsCaptureEnabled } from "../domain/filters";
import { CASTS, LIBRARY_LINKS_QUERY } from "../domain/missing";
import { React } from "../runtime";
import { getStatsSettingExtra, setStatsSettingExtra, statsSettingsReady } from "../settings";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";
import type { StatsScene } from "../types";

export interface StashDbContentProps {
  scenes: StatsScene[];
  cast: string;
  /** Ask StashDB again instead of using the answers of today. */
  refresh: boolean;
}

/** A page that compares the library with StashDB: loads the library first, so that StashDB is asked once. */
export function StashDbPage(
  props: UnfilteredPageProps & {
    title: string;
    className: string;
    /** Where the choice of performers is remembered. */
    setting: string;
    content: R.ComponentType<StashDbContentProps>;
  },
): R.ReactElement | null {
  const page = useChartPage({ filter: NO_FILTER, entity: "scenes", query: LIBRARY_LINKS_QUERY });
  const [cast, setCast] = React.useState("");
  React.useEffect(() => {
    let active = true;
    void statsSettingsReady.then(() => {
      if (active) setCast(getStatsSettingExtra(props.setting, "all"));
    });
    return () => {
      active = false;
    };
  }, []);
  const Content = props.content;
  let content: R.ReactNode;
  if (docsCaptureEnabled(window.location.search))
    content = (
      <StatsState title={props.title + " hidden"} detail="Pictures are hidden while capturing documentation." />
    );
  else if (page.error)
    content = <StatsState detail={page.error + " Use Refresh to retry."} role="alert" title="Could not load scenes" />;
  else if (page.loading || !cast) content = <StatsState title="Loading your library…" />;
  else content = <Content scenes={page.rows} cast={cast} refresh={page.refreshes > 0} />;
  return (
    <section className={"dirty-stats-content dirty-stats-hl-page dirty-stats-stashdb-page " + props.className}>
      {pageHeading(
        props.selector,
        page.loading,
        page.refresh,
        <SelectControl
          label="Performers"
          value={cast || "all"}
          values={Object.keys(CASTS)}
          labels={CASTS}
          onChange={value => {
            setCast(String(value));
            setStatsSettingExtra(props.setting, value);
          }}
        />,
      )}
      {content}
    </section>
  );
}

/** What to show instead of a comparison that has no answer. */
export function stashDbState(state: { error: string; loading: boolean }) {
  if (state.loading) return <StatsState title="Asking StashDB…" />;
  if (state.error) return <StatsState title="Could not ask StashDB" detail={state.error} role="alert" />;
  return (
    <StatsState title="Nothing to compare yet" detail="Link your scenes and performers to StashDB with the Tagger." />
  );
}
