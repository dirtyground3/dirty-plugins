import { Picture } from "../dashboard/Highlights";
import { useMissing } from "../dashboard/Missing";
import { StashDbPage, stashDbState } from "./StashDbPage";
import type { StashDbContentProps } from "./StashDbPage";
import type { Missing, MissingScene, Share } from "../domain/missing";
import { formatCount, formatShare } from "../domain/totals";
import { React, api, hub } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

export function Section(props: { title: string; note: string; children: R.ReactNode }) {
  return (
    <section className="dirty-stats-hl-section" aria-label={props.title}>
      <header>
        <h2>{props.title}</h2>
        <p>{props.note}</p>
      </header>
      {props.children}
    </section>
  );
}

function SceneLink(props: { scene: MissingScene; className?: string; children: R.ReactNode }) {
  return (
    <a className={props.className} href={props.scene.url} target="_blank" rel="noreferrer">
      {props.children}
    </a>
  );
}

export function Tiles(props: { scenes: MissingScene[] }) {
  return (
    <div className="dirty-stats-missing-tiles">
      {props.scenes.map(scene => (
        <SceneLink key={scene.id} scene={scene} className="dirty-stats-hl-tile">
          <Picture image={scene.image} />
          <span className="dirty-stats-hl-over">
            <strong>{scene.name}</strong>
            <span>{scene.cast.join(", ")}</span>
            <span>{scene.detail}</span>
          </span>
        </SceneLink>
      ))}
    </div>
  );
}

function Shares(props: { title: string; entity: "performers" | "studios"; items: Share[] }) {
  const most = Math.max(...props.items.map(item => item.owned / item.total));
  return (
    <figure className="dirty-stats-missing-shares">
      <figcaption>{props.title}</figcaption>
      <ol>
        {props.items.map(item => (
          <li key={item.remote}>
            {props.entity === "performers" ? <Picture image={item.image} /> : null}
            <api.libraries.ReactRouterDOM.Link to={hub.captureUrl("/" + props.entity + "/" + item.id)}>
              {item.name}
            </api.libraries.ReactRouterDOM.Link>
            <span>
              {formatCount(item.owned)} of {formatCount(item.total)}
            </span>
            <b>{formatShare(item.owned, item.total)}</b>
            {/* Against the best of the list: nobody has most of what is out there. */}
            <i style={{ width: (item.owned / item.total / most) * 100 + "%" }} />
          </li>
        ))}
      </ol>
    </figure>
  );
}

function Content(props: { missing: Missing }) {
  const { missing } = props;
  const [first, ...rest] = missing.popular;
  return (
    <React.Fragment>
      <p className="dirty-stats-lead">
        <strong>{formatCount(missing.owned)}</strong> of the <strong>{formatCount(missing.total)}</strong> scenes your{" "}
        {missing.performers.length} most played performers made are in your library.
      </p>
      {first ? (
        <div className="dirty-stats-hl-stage">
          <article className="dirty-stats-hl-hero">
            <Picture image={first.image.replace("?size=600", "?size=1280")} />
            <div className="dirty-stats-hl-over">
              <small className="dirty-stats-hl-tag">Most popular scene you don’t have</small>
              <h2>
                <SceneLink scene={first} className="dirty-stats-hl-stretched">
                  {first.name}
                </SceneLink>
              </h2>
              <span>{[first.cast.join(", "), first.detail].filter(Boolean).join(" · ")}</span>
            </div>
          </article>
          {rest.length ? (
            <ol className="dirty-stats-hl-next" start={2} aria-label="More popular scenes you don’t have">
              {rest.slice(0, 5).map((scene, index) => (
                <li key={scene.id}>
                  <SceneLink scene={scene} className="dirty-stats-hl-row">
                    <b>{index + 2}</b>
                    <span className="dirty-stats-hl-thumb">
                      <Picture image={scene.image} />
                    </span>
                    <span>
                      <strong>{scene.name}</strong>
                      <span>{scene.cast.join(", ")}</span>
                    </span>
                  </SceneLink>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
      {missing.recent.length ? (
        <Section title="Just released" note="The newest scenes with your favorites">
          <Tiles scenes={missing.recent.slice(0, 8)} />
        </Section>
      ) : null}
      {missing.together.length ? (
        <Section title="Your favorites together" note="Scenes you don’t have with two or more of them">
          <Tiles scenes={missing.together.slice(0, 8)} />
        </Section>
      ) : null}
      <Section title="How much you have" note="Out of every scene StashDB lists">
        <div className="dirty-stats-missing-lists">
          <Shares title="Your most played performers" entity="performers" items={missing.performers} />
          {missing.studios.length ? (
            <Shares title="Your largest studios" entity="studios" items={missing.studios} />
          ) : null}
        </div>
      </Section>
    </React.Fragment>
  );
}

function Comparison(props: StashDbContentProps) {
  const { missing, ...state } = useMissing(props.scenes, props.cast, props.refresh);
  return missing ? <Content missing={missing} /> : stashDbState(state);
}

export function MissingPage(props: UnfilteredPageProps): R.ReactElement | null {
  return (
    <StashDbPage
      selector={props.selector}
      title="Missing scenes"
      className="dirty-stats-missing-page"
      setting="missingCast"
      content={Comparison}
    />
  );
}
