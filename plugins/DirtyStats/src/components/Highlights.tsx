import { Picture, PlayPulse, highlightUrl } from "../dashboard/Highlights";
import { useChartPage } from "./ChartPage";
import { StatsState, pageHeading } from "./Primitives";
import { RewindButton } from "./Rewind";
import { PLAYS_QUERY } from "../domain/data";
import { NO_FILTER, docsCaptureEnabled } from "../domain/filters";
import { activityScore, highlightLists } from "../domain/highlights";
import type { Highlight } from "../domain/highlights";
import { playDates } from "../domain/plays";
import { rewindYear } from "../domain/rewind";
import { formatCount } from "../domain/totals";
import { React, api } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

export function CardLink(props: { card: Pick<Highlight, "entity" | "id">; className?: string; children: R.ReactNode }) {
  return (
    <api.libraries.ReactRouterDOM.Link className={props.className} to={highlightUrl(props.card)}>
      {props.children}
    </api.libraries.ReactRouterDOM.Link>
  );
}

function Section(props: { title: string; note: string; className?: string; children: R.ReactNode }) {
  return (
    <section className={"dirty-stats-hl-section " + (props.className || "")} aria-label={props.title}>
      <header>
        <h2>{props.title}</h2>
        <p>{props.note}</p>
      </header>
      {props.children}
    </section>
  );
}

const playWord = (count: number) => (count === 1 ? "play" : "plays");

/** The scene of the month over its own picture, with who is in it and when it was played. */
function Hero(props: { card: Highlight }) {
  const { card } = props;
  return (
    <article className="dirty-stats-hl-hero">
      <Picture image={card.image} />
      <div className="dirty-stats-hl-over">
        <small className="dirty-stats-hl-tag">{card.label}</small>
        <h2>
          <CardLink card={card} className="dirty-stats-hl-stretched">
            {card.name}
          </CardLink>
        </h2>
        <div className="dirty-stats-hl-people">
          {card.people.slice(0, 4).map(person => (
            <CardLink key={person.id} card={{ entity: "performers", id: person.id }}>
              <Picture image={person.image} />
              {person.name}
            </CardLink>
          ))}
        </div>
        <div className="dirty-stats-hl-figures">
          <span>
            <strong>{formatCount(card.recent.plays)}</strong> {playWord(card.recent.plays)} this month
          </span>
          <span>
            <strong>{formatCount(card.ever.plays)}</strong> {playWord(card.ever.plays)} in total
          </span>
          {card.ever.os ? (
            <span>
              <strong>{formatCount(card.ever.os)}</strong> O count
            </span>
          ) : null}
          {card.rating ? (
            <span>
              <strong>{card.rating}</strong> rating
            </span>
          ) : null}
          <PlayPulse pulse={card.pulse} />
        </div>
      </div>
    </article>
  );
}

/** One forgotten favorite at a time. */
function AnotherLook(props: { cards: Highlight[] }) {
  const [index, setIndex] = React.useState(0);
  const card = props.cards[index % props.cards.length];
  return (
    <article className="dirty-stats-hl-again">
      <Picture key={card.id} image={card.image} />
      {props.cards.length > 1 ? (
        <button type="button" className="btn btn-secondary dirty-ui-button" onClick={() => setIndex(index + 1)}>
          Show another
        </button>
      ) : null}
      <div className="dirty-stats-hl-over">
        <b className="dirty-stats-hl-score">{card.rating}</b>
        <div>
          <strong>
            <CardLink card={card} className="dirty-stats-hl-stretched">
              {card.name}
            </CardLink>
          </strong>
          <span>{card.detail}</span>
        </div>
      </div>
    </article>
  );
}

export function HighlightsPage(props: UnfilteredPageProps): R.ReactElement | null {
  const page = useChartPage({ filter: NO_FILTER, entity: "scenes", query: PLAYS_QUERY });
  const { rows: scenes, loading, error } = page;
  const lists = React.useMemo(() => highlightLists(scenes, new Date()), [scenes]);
  const { recent, stars, again, arrivals, ever } = lists;
  // Offered once there are plays from that year; capture mode hides its pictures as well.
  const played = React.useMemo(
    () =>
      !docsCaptureEnabled(window.location.search) &&
      scenes.some(scene => playDates(scene).some(date => date.getFullYear() === rewindYear(new Date()))),
    [scenes],
  );
  let content: R.ReactNode;
  if (loading) content = <StatsState title="Loading highlights…" />;
  else if (error)
    content = <StatsState detail={error + " Use Refresh to retry."} role="alert" title="Could not load scenes" />;
  else if (docsCaptureEnabled(window.location.search))
    content = <StatsState title="Highlights hidden" detail="Pictures are hidden while capturing documentation." />;
  else if (!Object.values(lists).some(list => list.length))
    content = <StatsState title="No highlights yet" detail="Play or rate some scenes to see them here." />;
  else
    content = (
      <React.Fragment>
        {recent.length ? (
          <div className="dirty-stats-hl-stage">
            <Hero card={recent[0]} />
            {recent.length > 1 ? (
              <ol className="dirty-stats-hl-next" start={2} aria-label="More top scenes this month">
                {recent.slice(1, 6).map((card, index) => (
                  <li key={card.id}>
                    <CardLink card={card} className="dirty-stats-hl-row">
                      <b>{index + 2}</b>
                      <span className="dirty-stats-hl-thumb">
                        <Picture image={card.image} />
                      </span>
                      <span>
                        <strong>{card.name}</strong>
                        <span>{card.detail}</span>
                      </span>
                    </CardLink>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}
        {stars.length ? (
          <Section
            title="Performers of the month"
            note="Taller means more plays and a higher O count in the last 30 days"
          >
            <div className="dirty-stats-hl-skyline">
              {stars.slice(0, 8).map((card, index) => (
                <CardLink key={card.id} card={card}>
                  <b>
                    {formatCount(card.recent.plays)}
                    <small>
                      {" " +
                        playWord(card.recent.plays) +
                        (card.recent.os ? " · " + formatCount(card.recent.os) + " O" : "")}
                    </small>
                  </b>
                  <span
                    className="dirty-stats-hl-star"
                    title={card.name + ": " + card.detail}
                    style={{ height: 30 + 60 * (activityScore(card.recent) / activityScore(stars[0].recent)) + "%" }}
                  >
                    <Picture image={card.image} />
                    <span className="dirty-stats-hl-over">
                      <small>{index + 1}</small>
                      <strong>{card.name}</strong>
                    </span>
                  </span>
                </CardLink>
              ))}
            </div>
          </Section>
        ) : null}
        <div className="dirty-stats-hl-duo">
          {again.length ? (
            <Section title="Worth another look" note="Rated 8 or more, not played for two months">
              <AnotherLook cards={again} />
            </Section>
          ) : null}
          {arrivals.length ? (
            <Section title="Best new arrivals" note="Added in the last 30 days">
              <div className="dirty-stats-hl-arrivals">
                {arrivals.slice(0, 4).map(card => (
                  <CardLink key={card.id} card={card} className="dirty-stats-hl-tile">
                    <Picture image={card.image} />
                    <b className="dirty-stats-hl-score">{card.rating}</b>
                    <span className="dirty-stats-hl-over">
                      <strong>{card.name}</strong>
                      <span>{card.detail}</span>
                    </span>
                  </CardLink>
                ))}
              </div>
            </Section>
          ) : null}
        </div>
        {ever.length ? (
          <Section title="All-time top ten" note="By plays and O count. One O counts as ten plays">
            <ol className="dirty-stats-hl-ranking">
              {ever.map((card, index) => (
                <li key={card.id}>
                  <b aria-hidden={true}>{index + 1}</b>
                  <CardLink card={card}>
                    <span className="dirty-stats-hl-thumb">
                      <Picture image={card.image} />
                    </span>
                    <strong>{card.name}</strong>
                    <span>{card.detail}</span>
                  </CardLink>
                </li>
              ))}
            </ol>
          </Section>
        ) : null}
      </React.Fragment>
    );
  return (
    <section className="dirty-stats-content dirty-stats-hl-page">
      {pageHeading(props.selector, loading, page.refresh, played ? <RewindButton /> : null)}
      {content}
    </section>
  );
}
