import { State } from "./Chart";
import { docsCaptureEnabled } from "../domain/filters";
import { highlights } from "../domain/highlights";
import type { Highlight } from "../domain/highlights";
import { React, api, hub } from "../runtime";
import type * as R from "react";
import type { DashboardWidgetModel, StatsScene } from "../types";

/** The first two fill the height as pictures; Large lists the others beside them. */
const SHOWN: Record<string, number> = { small: 1, medium: 2, large: 5 };

export const highlightUrl = (card: Pick<Highlight, "entity" | "id">) =>
  hub.captureUrl("/" + card.entity + "/" + card.id);

export function Picture(props: { image: string }) {
  return props.image ? <img src={props.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null;
}

/** Plays through the period, as small bars. */
export function PlayPulse(props: { pulse: number[] }) {
  const most = Math.max(1, ...props.pulse);
  return (
    <span className="dirty-stats-hl-pulse" aria-hidden={true}>
      {props.pulse.map((count, index) => (
        <i key={index} style={{ height: (count / most) * 100 + "%" }} />
      ))}
    </span>
  );
}

type PictureCard = Pick<Highlight, "entity" | "id" | "label" | "name" | "detail" | "image"> &
  Partial<Pick<Highlight, "rating" | "pulse">> & {
    /** On another site; without it the card opens in Stash. */
    url?: string;
  };

function PictureLink(props: { card: PictureCard; className: string; children: R.ReactNode }) {
  const { card, className, children } = props;
  if (card.url)
    return (
      <a className={className} href={card.url} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  return (
    <api.libraries.ReactRouterDOM.Link className={className} to={highlightUrl(card)}>
      {children}
    </api.libraries.ReactRouterDOM.Link>
  );
}

/** Pictures for the first two cards and, on a large widget, rows for the others. */
export function PictureCards(props: { cards: PictureCard[]; size: string }) {
  const cards = props.cards.slice(0, SHOWN[props.size]);
  const rows = cards.slice(2);
  return (
    <div className="dirty-stats-hl-widget">
      {cards.slice(0, 2).map((card, index) => (
        <PictureLink
          key={card.entity + card.id}
          card={card}
          className={"dirty-stats-hl-tile is-" + card.entity + (index ? "" : " is-first")}
        >
          <Picture image={card.image} />
          <span className="dirty-stats-hl-over">
            <small>{card.label}</small>
            <strong>{card.name}</strong>
            <span>{card.detail}</span>
            {card.pulse?.length ? <PlayPulse pulse={card.pulse} /> : null}
          </span>
        </PictureLink>
      ))}
      {rows.length ? (
        <div className="dirty-stats-hl-rows">
          {rows.map(card => (
            <PictureLink key={card.entity + card.id} card={card} className="dirty-stats-hl-row">
              <span className="dirty-stats-hl-thumb">
                <Picture image={card.image} />
              </span>
              <span>
                <small>{card.label}</small>
                <strong>{card.name}</strong>
                <span>{(card.rating ? card.rating + "/10 · " : "") + card.detail}</span>
              </span>
            </PictureLink>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function highlightsWidget(scenes: StatsScene[], widget: DashboardWidgetModel): R.ReactElement | null {
  if (docsCaptureEnabled(window.location.search))
    return <State title="Highlights hidden" detail="Pictures are hidden while capturing documentation." />;
  const cards = highlights(scenes, new Date(), widget.options.period);
  if (!cards.length)
    return <State title="No highlights yet" detail="Play or rate some of these scenes to see them here." />;
  return <PictureCards cards={cards} size={widget.size} />;
}
