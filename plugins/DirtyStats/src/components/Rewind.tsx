import { Picture, highlightUrl } from "../dashboard/Highlights";
import { hourName } from "../dashboard/Plays";
import { entityRows, fetchAllPages } from "../domain/data";
import { docsCaptureEnabled } from "../domain/filters";
import { activityText } from "../domain/highlights";
import { inRewindSeason, rewindStats, rewindYear } from "../domain/rewind";
import type { RewindEntry, RewindStats } from "../domain/rewind";
import { formatCount } from "../domain/totals";
import { React, api, hub, ui } from "../runtime";
import { chartColors, getStatsSettingExtra, setStatsSettingExtra, statsSettingsReady } from "../settings";
import type * as R from "react";
import type { EntityResponse, StatsScene } from "../types";

const QUERY =
  "query DirtyStatsRewind($filter:FindFilterType!){findScenes(filter:$filter){count scenes{id title play_history o_history paths{screenshot} tags{id name} performers{id name image_path}}}}";
const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const monthName = (month: number, style: "long" | "narrow") =>
  new Date(2026, month, 1).toLocaleDateString("en", { month: style });

async function loadRewind(year: number, signal: AbortSignal) {
  const scenes = await fetchAllPages<StatsScene>({
    graphql: (query, variables, config) => hub.graphql<EntityResponse<StatsScene>>(query, variables, config),
    query: QUERY,
    variables: page => ({ filter: { page, per_page: 500, sort: "id", direction: "ASC" } }),
    signal,
    collection: response => entityRows(response, "scenes"),
    failureLabel: "The library changed while your rewind was loading. Try again.",
  });
  return rewindStats(scenes, year, new Date());
}

/** Black or white, whichever reads better on a color. */
function inkOn(color: string) {
  const [red, green, blue] = [1, 3, 5].map(start => {
    const value = parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.179 ? "#141414" : "#ffffff";
}

interface Slide {
  name: string;
  /** Positions of the background and the contrasting color in the theme's palette. */
  colors: [number, number];
  content: R.ReactNode;
}

function slidesOf(stats: RewindStats, close: () => void, restart: () => void): Slide[] {
  const { Link } = api.libraries.ReactRouterDOM;
  const link = (entity: "scenes" | "performers", item: RewindEntry, children: R.ReactNode, className?: string) => (
    <Link key={item.id} className={className} to={highlightUrl({ entity, id: item.id })} onClick={close}>
      {children}
    </Link>
  );
  const [scene] = stats.topScenes,
    [star, ...costars] = stats.topPerformers;
  const most = Math.max(...stats.months);
  const ranking = (entity: "scenes" | "performers", title: string, items: RewindEntry[]) => (
    <section>
      <h3>{title}</h3>
      <ol>
        {items.map(item => (
          <li key={item.id}>{link(entity, item, item.name)}</li>
        ))}
      </ol>
    </section>
  );
  const slides: Array<Slide | null> = [
    {
      name: "cover",
      colors: [0, 1],
      content: (
        <React.Fragment>
          <p>Your year in review</p>
          <h2 aria-label={stats.year + " Rewind"}>
            {String(stats.year)
              .split("")
              .map((digit, index) => (
                <span key={index} style={{ animationDelay: 0.15 + index * 0.09 + "s" }}>
                  {digit}
                </span>
              ))}
          </h2>
          <p>Rewind</p>
        </React.Fragment>
      ),
    },
    {
      name: "plays",
      colors: [1, 2],
      content: (
        <React.Fragment>
          <p>You pressed play</p>
          <h2>{formatCount(stats.plays)}</h2>
          <p>times, on {formatCount(stats.scenes)} different scenes.</p>
          <dl>
            <div>
              <dt>days with a play</dt>
              <dd>{formatCount(stats.days)}</dd>
            </div>
            <div>
              <dt>days in a row</dt>
              <dd>{formatCount(stats.streak)}</dd>
            </div>
            {stats.os ? (
              <div>
                <dt>O count</dt>
                <dd>{formatCount(stats.os)}</dd>
              </div>
            ) : null}
          </dl>
        </React.Fragment>
      ),
    },
    {
      name: "months",
      colors: [2, 0],
      content: (
        <React.Fragment>
          <h2>{monthName(stats.topMonth, "long")} was your month</h2>
          <p>
            {formatCount(most)} plays.
            {stats.busiest
              ? " On " +
                stats.busiest.date.toLocaleDateString("en", { month: "long", day: "numeric" }) +
                " alone, you played " +
                formatCount(stats.busiest.plays) +
                "."
              : ""}{" "}
            You liked {WEEKDAYS[stats.topWeekday]} best, around {hourName(stats.topHour)}.
          </p>
          <div className="dirty-stats-rewind-months" aria-hidden={true}>
            {stats.months.map((count, month) => (
              <span key={month} className={month === stats.topMonth ? "is-top" : undefined}>
                <i style={{ height: (count / most) * 100 + "%", animationDelay: 0.2 + month * 0.04 + "s" }} />
                {monthName(month, "narrow")}
              </span>
            ))}
          </div>
        </React.Fragment>
      ),
    },
    {
      name: "scene",
      colors: [2, 1],
      content: (
        <React.Fragment>
          <Picture image={scene.image} />
          <div>
            <p>Your scene of the year</p>
            <h2>{link("scenes", scene, scene.name)}</h2>
            <p>{activityText(scene)}</p>
          </div>
        </React.Fragment>
      ),
    },
    star
      ? {
          name: "performers",
          colors: [3, 1],
          content: (
            <React.Fragment>
              {link("performers", star, <Picture image={star.image} />, "dirty-stats-rewind-star")}
              <div>
                <p>Your performer of the year</p>
                <h2>{star.name}</h2>
                <p>{activityText(star)}</p>
                <ol start={2}>
                  {costars.map((item, index) => (
                    <li key={item.id} style={{ animationDelay: 0.5 + index * 0.08 + "s" }}>
                      {link(
                        "performers",
                        item,
                        <React.Fragment>
                          <Picture image={item.image} />
                          <span>
                            {index + 2} {item.name}
                          </span>
                        </React.Fragment>,
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            </React.Fragment>
          ),
        }
      : null,
    stats.themes.length
      ? {
          name: "themes",
          colors: [0, 2],
          content: (
            <React.Fragment>
              <p>You kept coming back to</p>
              <ol>
                {stats.themes.map((tag, index) => (
                  <li key={tag.name} style={{ animationDelay: 0.15 + index * 0.12 + "s" }}>
                    <strong>{tag.name}</strong>
                    <span>
                      {tag.played} of your plays, {tag.owned} of your library
                    </span>
                  </li>
                ))}
              </ol>
            </React.Fragment>
          ),
        }
      : null,
    {
      name: "type",
      colors: [4, 0],
      content: (
        <React.Fragment>
          <p>So this year, you were</p>
          <h2>{stats.type.name}</h2>
          <p>{stats.type.reason}</p>
        </React.Fragment>
      ),
    },
    {
      name: "end",
      colors: [1, 0],
      content: (
        <React.Fragment>
          <h2>That was {stats.year}</h2>
          <div className="dirty-stats-rewind-lists">
            {ranking("scenes", "Top scenes", stats.topScenes)}
            {ranking("performers", "Top performers", stats.topPerformers)}
            <section>
              <h3>In numbers</h3>
              <p>
                {activityText(stats)}
                <br />
                {formatCount(stats.scenes)} scenes
                <br />
                {formatCount(stats.days)} days
                <br />
                {stats.type.name}
              </p>
            </section>
          </div>
          <div className="dirty-stats-rewind-actions">
            <button type="button" onClick={close}>
              Done
            </button>
            <button type="button" onClick={restart}>
              Watch again
            </button>
            <span>You can replay it from Highlights.</span>
          </div>
        </React.Fragment>
      ),
    },
  ];
  return slides.filter((slide): slide is Slide => Boolean(slide));
}

/** The year as a story: it plays by itself, and a tap on either side moves through it. */
export function Rewind(props: { stats: RewindStats; onClose: () => void }): R.ReactElement | null {
  const [index, setIndex] = React.useState(0);
  const [paused, setPaused] = React.useState(false);
  const slides = slidesOf(props.stats, props.onClose, () => setIndex(0));
  const last = slides.length - 1;
  const move = (step: number) => setIndex(current => Math.max(0, Math.min(last, current + step)));
  const palette = chartColors().palette,
    slide = slides[index],
    [background, contrast] = slide.colors.map(position => palette[position]);
  const style = {
    "--rewind-bg": background,
    "--rewind-ink": inkOn(background),
    "--rewind-pop": contrast,
    "--rewind-pop-ink": inkOn(contrast),
  } as R.CSSProperties;
  return (
    <ui.Dialog
      ariaLabel={"Your " + props.stats.year + " Rewind"}
      backdropClassName="dirty-stats-rewind-layer"
      className="dirty-stats-rewind"
      id="dirty-stats-rewind"
      onClose={props.onClose}
    >
      <div
        className={"dirty-stats-rewind-stage is-" + slide.name + (paused ? " is-paused" : "")}
        style={style}
        onKeyDown={event => {
          if (event.key === "ArrowRight") move(1);
          if (event.key === "ArrowLeft") move(-1);
        }}
      >
        <button
          type="button"
          className="dirty-stats-rewind-back"
          aria-label="Previous"
          disabled={!index}
          onClick={() => move(-1)}
        />
        <button
          type="button"
          className="dirty-stats-rewind-next"
          aria-label="Next"
          disabled={index === last}
          onClick={() => move(1)}
        />
        <div key={slide.name} className="dirty-stats-rewind-slide" aria-live="polite">
          {slide.content}
        </div>
        <div className="dirty-stats-rewind-bar">
          <div className="dirty-stats-rewind-progress" aria-hidden={true}>
            {slides.map((item, position) => (
              <span key={item.name} className={position < index ? "is-done" : position === index ? "is-current" : ""}>
                <i onAnimationEnd={() => move(1)} />
              </span>
            ))}
          </div>
          {index < last ? (
            <button type="button" onClick={() => setPaused(!paused)}>
              {paused ? "Play" : "Pause"}
            </button>
          ) : null}
          <button type="button" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
      <div hidden={true}>
        {[props.stats.topScenes[0], ...props.stats.topPerformers].map((item, position) => (
          <img key={position} src={item.image} alt="" />
        ))}
      </div>
    </ui.Dialog>
  );
}

/** Opens the rewind the first time DirtyStats is visited in its season, once per year. */
export function RewindInvite(): R.ReactElement | null {
  const [stats, setStats] = React.useState<RewindStats | null>(null);
  React.useEffect(() => {
    const now = new Date(),
      year = rewindYear(now),
      controller = new AbortController();
    if (docsCaptureEnabled(window.location.search) || !inRewindSeason(now)) return;
    (async () => {
      await statsSettingsReady;
      if (controller.signal.aborted || getStatsSettingExtra("rewindSeen", 0) >= year) return;
      const loaded = await loadRewind(year, controller.signal);
      if (controller.signal.aborted || !loaded) return;
      setStatsSettingExtra("rewindSeen", year);
      setStats(loaded);
    })().catch(error => {
      if (!controller.signal.aborted) console.warn("DirtyStats could not load the rewind", error);
    });
    return () => controller.abort();
  }, []);
  return stats ? <Rewind stats={stats} onClose={() => setStats(null)} /> : null;
}

/** Plays the latest rewind again. */
export function RewindButton(): R.ReactElement | null {
  const [stats, setStats] = React.useState<RewindStats | null>(null);
  const [loading, setLoading] = React.useState(false);
  const controller = React.useRef<AbortController | null>(null);
  const year = rewindYear(new Date());
  React.useEffect(() => () => controller.current?.abort(), []);
  function open() {
    const current = (controller.current = new AbortController());
    setLoading(true);
    loadRewind(year, current.signal)
      .then(loaded => {
        if (current.signal.aborted) return;
        setStats(loaded);
        if (!loaded) hub.ui.notify("There are too few plays in " + year + " for a rewind.");
      })
      .catch(error => {
        if (!current.signal.aborted) hub.ui.notify("Could not load your rewind. " + error.message, { tone: "error" });
      })
      .finally(() => {
        if (!current.signal.aborted) setLoading(false);
      });
  }
  return (
    <React.Fragment>
      <button
        type="button"
        className="btn btn-primary dirty-ui-button dirty-ui-control"
        disabled={loading}
        onClick={open}
      >
        {year} Rewind
      </button>
      {stats ? <Rewind stats={stats} onClose={() => setStats(null)} /> : null}
    </React.Fragment>
  );
}
