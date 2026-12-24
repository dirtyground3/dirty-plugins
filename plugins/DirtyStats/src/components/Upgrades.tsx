import { Picture } from "../dashboard/Highlights";
import { useChartPage } from "./ChartPage";
import { CardLink } from "./Highlights";
import { Section } from "./Missing";
import { StatsState, pageHeading } from "./Primitives";
import { NO_FILTER, docsCaptureEnabled } from "../domain/filters";
import { formatCount } from "../domain/totals";
import { UPGRADES_QUERY, likelyUpgrades } from "../domain/upgrades";
import type { Upgrade } from "../domain/upgrades";
import { React } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

const SHOWN = 12;

function UpgradeCards(props: { title: string; scenes: Upgrade[] }) {
  const [shown, setShown] = React.useState(SHOWN);
  if (!props.scenes.length) return null;
  return (
    <Section title={props.title + " (" + formatCount(props.scenes.length) + ")"} note="Your favorites first">
      <ul className="dirty-stats-upgrades">
        {props.scenes.slice(0, shown).map(scene => (
          <li key={scene.id}>
            <CardLink card={{ entity: "scenes", id: scene.id }}>
              <span className="dirty-stats-hl-thumb">
                <Picture image={scene.image} />
                <b>{scene.step}</b>
              </span>
              <strong>{scene.name}</strong>
            </CardLink>
            <span>{scene.reason}</span>
            <small>{scene.detail}</small>
            {scene.link ? (
              <a
                className="btn btn-secondary dirty-ui-button"
                href={scene.link.url}
                target="_blank"
                rel="noreferrer"
                title={"Look for a better version of " + scene.name}
              >
                {"Check " + scene.link.site}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
      {props.scenes.length > shown ? (
        <button
          type="button"
          className="btn btn-secondary dirty-ui-button dirty-stats-upgrades-more"
          onClick={() => setShown(shown + 2 * SHOWN)}
        >
          Show more
        </button>
      ) : null}
    </Section>
  );
}

export function UpgradesPage(props: UnfilteredPageProps): R.ReactElement | null {
  const page = useChartPage({ filter: NO_FILTER, entity: "scenes", query: UPGRADES_QUERY });
  const { rows, loading, error } = page;
  const upgrades = React.useMemo(() => likelyUpgrades(rows), [rows]);
  let content: R.ReactNode;
  if (loading) content = <StatsState title="Looking for better versions…" />;
  else if (error)
    content = <StatsState detail={error + " Use Refresh to retry."} role="alert" title="Could not load scenes" />;
  else if (!upgrades.length)
    content = (
      <StatsState
        title="Nothing to upgrade"
        detail="A scene shows here when you have an older one by the same studio in better quality."
      />
    );
  else
    content = (
      <React.Fragment>
        <p className="dirty-stats-lead">
          <strong>{formatCount(upgrades.length)}</strong> of your scenes probably exist in better quality, because their
          studio was already releasing in it.
        </p>
        {docsCaptureEnabled(window.location.search) ? (
          <StatsState title="Scenes hidden" detail="Pictures are hidden while capturing documentation." />
        ) : (
          <React.Fragment>
            <UpgradeCards title="Below Full HD" scenes={upgrades.filter(scene => scene.belowFullHd)} />
            <UpgradeCards title="Full HD, likely in 4K" scenes={upgrades.filter(scene => !scene.belowFullHd)} />
          </React.Fragment>
        )}
      </React.Fragment>
    );
  return (
    <section className="dirty-stats-content dirty-stats-hl-page">
      {pageHeading(props.selector, loading, page.refresh)}
      {content}
    </section>
  );
}
