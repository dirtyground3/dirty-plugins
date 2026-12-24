import { CareerGrid, useCareers } from "../dashboard/Careers";
import { useNativeCard } from "../dashboard/useNativeCard";
import { useStashDb } from "../dashboard/useStashDb";
import { SceneCards } from "./Cards";
import { Section, Tiles } from "./Missing";
import { StatsState } from "./Primitives";
import { StashDbPage, stashDbState } from "./StashDbPage";
import type { StashDbContentProps } from "./StashDbPage";
import type { Career, CareerYear } from "../domain/careers";
import { NO_FILTER } from "../domain/filters";
import { remoteCard } from "../domain/missing";
import type { StashDbScene, libraryFavorites } from "../domain/missing";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

/** One year of a performer: what you don't have, then what you do. */
function Year(props: {
  library: ReturnType<typeof libraryFavorites>;
  career: Career;
  year: CareerYear;
  refresh: boolean;
  close(): void;
}) {
  const { career, year, library } = props;
  const { answer, error, loading } = useStashDb<StashDbScene[]>(
    { mode: "stashDbYear", performers: [career.remote], year: year.year },
    props.refresh,
  );
  const cards = useNativeCard("SceneList", "SceneCard", year.ids.length > 0);
  const missing = React.useMemo(() => {
    const names = new Map(library.performers.map(performer => [performer.remote, performer.name]));
    return (answer || []).filter(scene => !library.owned.has(scene.id)).map(scene => remoteCard(scene, names));
  }, [answer, library]);
  const mine = React.useMemo(() => year.ids.map(id => ({ id })), [year]);
  const title = career.name + " in " + year.year;
  // The chart can fill the screen, with this below it.
  const top = React.useRef<HTMLElement>(null);
  React.useEffect(() => top.current?.scrollIntoView({ behavior: "smooth" }), []);
  return (
    <article ref={top} className="dirty-stats-careers-scenes">
      <Section
        title={title}
        note={"You have " + formatCount(year.ids.length) + " of " + formatCount(year.total) + " scenes"}
      >
        {loading ? <StatsState title="Asking StashDB…" /> : null}
        {error ? <StatsState title="Could not ask StashDB" detail={error} role="alert" /> : null}
        {answer ? <Tiles scenes={missing.slice(0, 12)} /> : null}
      </Section>
      {cards.ready && mine.length ? (
        <SceneCards
          scenes={mine}
          filter={NO_FILTER}
          title={"Your scenes with " + title}
          selection={true}
          clearSelection={props.close}
          clearLabel="Close"
        />
      ) : null}
    </article>
  );
}

function Timeline(props: StashDbContentProps) {
  const { timeline, library, ...state } = useCareers(props.scenes, props.cast, props.refresh);
  const [selected, setSelected] = React.useState<{ career: Career; year: CareerYear } | null>(null);
  React.useEffect(() => setSelected(null), [timeline]);
  if (!timeline) return stashDbState(state);
  const key = selected ? selected.career.remote + selected.year.year : "";
  return (
    <React.Fragment>
      <p className="dirty-stats-lead">
        Your favorites were busiest in <strong>{timeline.busiest}</strong>,{" "}
        {timeline.yours === timeline.busiest ? (
          "and that’s the year you have the most from."
        ) : (
          <React.Fragment>
            but you have the most from <strong>{timeline.yours}</strong>.
          </React.Fragment>
        )}
      </p>
      <section className="dirty-stats-map-panel dirty-ui-panel" aria-label="Career timeline">
        <CareerGrid
          careers={timeline.careers}
          allYears={true}
          selected={key}
          onSelect={(career, year) => setSelected(key === career.remote + year.year ? null : { career, year })}
        />
        <div className="dirty-stats-careers-legend">
          <span>
            <i className="dirty-stats-career-year" /> Active, none in your library
          </span>
          <span>
            <i className="dirty-stats-career-year is-level-1" />
            <i className="dirty-stats-career-year is-level-2" />
            <i className="dirty-stats-career-year is-level-3" />
            <i className="dirty-stats-career-year is-level-4" /> The number of scenes you have
          </span>
        </div>
      </section>
      {selected ? (
        <Year
          key={key}
          library={library}
          career={selected.career}
          year={selected.year}
          refresh={props.refresh}
          close={() => setSelected(null)}
        />
      ) : (
        <p className="dirty-stats-careers-hint">Choose a year to see what you have and what you’re missing.</p>
      )}
    </React.Fragment>
  );
}

export function CareersPage(props: UnfilteredPageProps): R.ReactElement | null {
  return (
    <StashDbPage
      selector={props.selector}
      title="Career timeline"
      className="dirty-stats-careers-page"
      setting="careersCast"
      content={Timeline}
    />
  );
}
