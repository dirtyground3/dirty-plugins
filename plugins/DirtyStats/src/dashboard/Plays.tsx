import { State, metric, widgetHeader } from "./Chart";
import { aggregatePlays, scenesPlayedOn } from "../domain/plays";
import type { PlayDay } from "../domain/plays";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { DashboardSelection, DashboardWidgetModel, StatsScene } from "../types";

/** Fewest and most weeks a size shows. */
const WEEKS: Record<string, [number, number]> = { small: [13, 13], medium: [26, 26], large: [26, 53] };

export const dayName = (date: Date, options: Intl.DateTimeFormatOptions = {}) =>
  date.toLocaleDateString("en", { month: "short", day: "numeric", ...options });
export const playedOn = (date: Date) =>
  "Played on " + dayName(date, { weekday: "long", month: "long", year: "numeric" });
const plays = (count: number, unit = "play") => formatCount(count) + " " + unit + (count === 1 ? "" : "s");

function Day(props: { day: PlayDay; selected: boolean; onSelect(): void }) {
  const { day, selected } = props;
  const className = "dirty-stats-plays-day dirty-stats-plays-level-" + day.level + (selected ? " selected" : "");
  const label = dayName(day.date, { weekday: "short", year: "numeric" }) + ": ";
  if (!day.plays) return <span className={className} title={label + "no plays"} />;
  const text = label + plays(day.plays) + " of " + formatCount(day.scenes) + (day.scenes === 1 ? " scene" : " scenes");
  return (
    <button
      type="button"
      className={className}
      title={text}
      aria-label={text}
      aria-pressed={selected}
      onClick={props.onSelect}
    />
  );
}

export function PlayCalendar(props: { weeks: PlayDay[][]; selected?: string | null; onSelect(day: PlayDay): void }) {
  const { weeks } = props;
  // A month is named above the first week that starts in it, unless the calendar opens with its last days.
  const months = weeks.map(week => week[0].date.getMonth());
  const named = months.map((month, index) =>
    index ? month !== months[index - 1] : months[0] === months[1] && months[0] === months[2],
  );
  const monthName = (date: Date) =>
    dayName(date, { day: undefined }) + (date.getMonth() ? "" : " " + date.getFullYear());
  return (
    <div className="dirty-stats-plays-scroll" style={{ flexBasis: weeks.length * 25 + "px" }}>
      <div
        className="dirty-stats-plays-calendar"
        role="group"
        aria-label="Plays per day"
        style={{
          gridTemplateColumns: "repeat(" + weeks.length + ", minmax(var(--dirty-stats-plays-cell, 13px), 24px))",
        }}
      >
        {weeks.map((week, index) => (
          <React.Fragment key={week[0].key}>
            <small>{named[index] ? monthName(week[0].date) : ""}</small>
            {week.map(day => (
              <Day key={day.key} day={day} selected={day.key === props.selected} onSelect={() => props.onSelect(day)} />
            ))}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

/** Bars for the hours of a day or the days of a week. */
export function PlayBars(props: {
  title: string;
  counts: number[];
  name(index: number): string;
  /** Under a bar, when its name is too long. */
  label?(index: number): string;
  unit?: string;
  labelEvery: number;
}) {
  const { unit = "play", label = (index: number) => props.name(index).replace(/^0?(\d+):00$/, "$1") } = props;
  const most = Math.max(1, ...props.counts);
  return (
    <figure className="dirty-stats-plays-hours">
      <figcaption>{props.title}</figcaption>
      <div>
        {props.counts.map((count, index) => (
          <span key={index} title={props.name(index) + ": " + plays(count, unit)}>
            <i style={{ height: (count / most) * 100 + "%" }} />
            <small>{index % props.labelEvery ? "" : label(index)}</small>
          </span>
        ))}
      </div>
    </figure>
  );
}
export const hourName = (hour: number) => String(hour).padStart(2, "0") + ":00";

/** The figures above the calendar; fewer in smaller widgets. */
export function playMetrics(stats: ReturnType<typeof aggregatePlays>, size: string) {
  return [
    metric("plays", stats.plays),
    metric("days watched", stats.activeDays),
    size === "small"
      ? null
      : metric("longest streak", stats.longestStreak + (stats.longestStreak === 1 ? " day" : " days")),
    size === "large" && stats.busiest
      ? metric("busiest day", dayName(stats.busiest.date) + " · " + formatCount(stats.busiest.plays))
      : null,
  ];
}

export function playActivityWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: (selection: DashboardSelection) => void,
): R.ReactElement | null {
  const [fewest, most] = WEEKS[widget.size];
  const stats = aggregatePlays(scenes, new Date(), fewest, most);
  return (
    <React.Fragment>
      {widgetHeader(widget, ...playMetrics(stats, widget.size))}
      {stats.plays ? (
        <div className="dirty-stats-plays">
          <PlayCalendar
            weeks={stats.weeks}
            onSelect={day =>
              select?.({
                title: playedOn(day.date),
                entity: "scenes",
                ids: scenesPlayedOn(scenes, day.key).map(scene => String(scene.id)),
              })
            }
          />
          {widget.size === "large" ? (
            <PlayBars title="When you watch" counts={stats.hours} name={hourName} labelEvery={6} />
          ) : null}
        </div>
      ) : (
        <State title="No plays yet" detail="The days you watch these scenes will show here." />
      )}
    </React.Fragment>
  );
}
