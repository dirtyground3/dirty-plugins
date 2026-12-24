import { State, metric, widgetHeader } from "./Chart";
import { Picture } from "./Highlights";
import { useStashDb } from "./useStashDb";
import { careerTimeline } from "../domain/careers";
import type { Career, CareerAnswer, CareerYear } from "../domain/careers";
import { docsCaptureEnabled } from "../domain/filters";
import { libraryFavorites } from "../domain/missing";
import { formatCount } from "../domain/totals";
import { React, api, hub } from "../runtime";
import type * as R from "react";
import type { DashboardSelection, DashboardWidgetModel, StatsScene } from "../types";

const ROWS: Record<string, number> = { small: 5, medium: 5, large: 15 };
const YEARS: Record<string, number> = { small: 10, medium: 18, large: 30 };

export function useCareers(scenes: StatsScene[], cast: string, refresh = false) {
  const library = React.useMemo(() => libraryFavorites(scenes, cast), [scenes, cast]);
  const { answer, error, loading } = useStashDb<CareerAnswer>(
    library.performers.length
      ? { mode: "stashDbCareers", performers: library.performers.map(performer => performer.remote) }
      : null,
    refresh,
  );
  const timeline = React.useMemo(() => {
    const result = answer && careerTimeline(library, answer);
    return result?.careers.length ? result : null;
  }, [library, answer]);
  return { timeline, library, error, loading };
}

/** One to four, from a single scene to eight or more. */
const level = (count: number) => (count >= 8 ? 4 : count >= 4 ? 3 : count >= 2 ? 2 : 1);

/** A row per performer and a column per year; brighter where you have more of them. */
export function CareerGrid(props: {
  careers: Career[];
  selected?: string;
  /** Also for years you have nothing of. */
  allYears?: boolean;
  onSelect(career: Career, year: CareerYear): void;
}) {
  const years = props.careers[0].years;
  const { Link } = api.libraries.ReactRouterDOM;
  // Where the years don't fit, start with the latest.
  const grid = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (grid.current) grid.current.scrollLeft = grid.current.scrollWidth;
  }, [years.length]);
  return (
    <div
      ref={grid}
      className="dirty-stats-careers"
      role="group"
      aria-label="Scenes per year"
      style={{ "--dirty-stats-years": years.length } as R.CSSProperties}
    >
      {props.careers.map(career => (
        <React.Fragment key={career.remote}>
          <Link to={hub.captureUrl("/performers/" + career.id)}>
            <Picture image={career.image} />
            <span>{career.name}</span>
          </Link>
          {career.years.map(year => {
            if (!year.total) return <i key={year.year} />;
            const mine = year.ids.length;
            const text =
              career.name + " in " + year.year + ": you have " + formatCount(mine) + " of " + formatCount(year.total);
            const className = "dirty-stats-career-year" + (mine ? " is-level-" + level(mine) : "");
            if (!mine && !props.allYears) return <i key={year.year} className={className} title={text} />;
            return (
              <button
                key={year.year}
                type="button"
                className={className}
                title={text}
                aria-label={text}
                aria-pressed={props.selected === career.remote + year.year}
                onClick={() => props.onSelect(career, year)}
              >
                {props.allYears && mine ? mine : null}
              </button>
            );
          })}
        </React.Fragment>
      ))}
      <span />
      {years.map(({ year }) => (
        <small key={year}>{year % 5 ? "" : year}</small>
      ))}
    </div>
  );
}

function CareersWidget(props: {
  scenes: StatsScene[];
  widget: DashboardWidgetModel;
  select?: (selection: DashboardSelection) => void;
}) {
  const { widget } = props;
  const { timeline, error, loading } = useCareers(props.scenes, widget.options.cast);
  if (loading) return <State title="Asking StashDB…" />;
  if (error) return <State title="Could not ask StashDB" detail={error} role="alert" />;
  if (!timeline)
    return <State title="No careers to show" detail="Link your scenes and performers to StashDB to compare them." />;
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("their busiest year", String(timeline.busiest)),
        metric("your best year", String(timeline.yours)),
      )}
      <CareerGrid
        careers={timeline.careers
          .slice(0, ROWS[widget.size])
          .map(career => ({ ...career, years: career.years.slice(-YEARS[widget.size]) }))}
        onSelect={(career, year) =>
          props.select?.({ title: career.name + " in " + year.year, entity: "scenes", ids: year.ids })
        }
      />
    </React.Fragment>
  );
}

export function careersWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: (selection: DashboardSelection) => void,
): R.ReactElement | null {
  if (docsCaptureEnabled(window.location.search))
    return <State title="Career timeline hidden" detail="Pictures are hidden while capturing documentation." />;
  return <CareersWidget scenes={scenes} widget={widget} select={select} />;
}
