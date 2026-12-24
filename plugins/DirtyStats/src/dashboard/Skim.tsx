import { State, metric, widgetHeader } from "./Chart";
import { PlayBars } from "./Plays";
import { aggregateSkim, formatStay } from "../domain/skim";
import type { SkimGroup } from "../domain/skim";
import { formatCount, formatShare } from "../domain/totals";
import { React, api, hub } from "../runtime";
import type * as R from "react";
import type { DashboardSelection, DashboardWidgetModel, StatsScene } from "../types";

type Skim = ReturnType<typeof aggregateSkim>;

/** How long a play lasts beside the scene it belongs to. */
export function SkimReel(props: { stats: Skim }) {
  const { stay, length } = props.stats;
  return (
    <div className="dirty-stats-skim-reel" aria-hidden={true}>
      <i style={{ width: Math.min(100, (stay / length) * 100) + "%" }} />
    </div>
  );
}

/** Every watched scene, by how long a play of it lasts. */
export function SkimBands(props: { stats: Skim; selected?: string | null; onSelect?(name: string): void }) {
  const { bands, scenes } = props.stats;
  return (
    <div className="dirty-stats-skim-bands" role="group" aria-label="Scenes by how long a play lasts">
      {bands.map(band => (
        <button
          key={band.name}
          type="button"
          disabled={!band.ids.length || !props.onSelect}
          aria-pressed={band.name === props.selected}
          title={band.name + ": " + band.detail + " per play"}
          style={{ flexGrow: band.ids.length }}
          onClick={() => props.onSelect?.(band.name)}
        >
          <i />
          <strong>{formatShare(band.ids.length, scenes)}</strong>
          <span>{band.name}</span>
          <small>{band.detail}</small>
        </button>
      ))}
    </div>
  );
}

export function SkimStops(props: { stats: Skim }) {
  return (
    <PlayBars
      title="Where you leave a scene"
      counts={props.stats.stops}
      name={index => index * 10 + "–" + (index + 1) * 10 + "% in"}
      label={index => index * 10 + "%"}
      unit="scene"
      labelEvery={2}
    />
  );
}

export function SkimList(props: { title: string; entity: "tags" | "performers"; groups: SkimGroup[]; most?: number }) {
  if (!props.groups.length) return null;
  const most = props.most || props.groups[0].stay;
  return (
    <figure className="dirty-stats-skim-list">
      <figcaption>{props.title}</figcaption>
      <ol>
        {props.groups.map(group => (
          <li key={group.id} title={formatCount(group.scenes) + " scenes"}>
            <api.libraries.ReactRouterDOM.Link to={hub.captureUrl("/" + props.entity + "/" + group.id)}>
              {group.name}
            </api.libraries.ReactRouterDOM.Link>
            <b>{formatStay(group.stay)}</b>
            <i style={{ width: (group.stay / most) * 100 + "%" }} />
          </li>
        ))}
      </ol>
    </figure>
  );
}

export function skimWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: (selection: DashboardSelection) => void,
): R.ReactElement | null {
  const stats = aggregateSkim(scenes);
  if (!stats.scenes) return <State title="Nothing watched yet" detail="Play some of these scenes to see this." />;
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("per play", formatStay(stats.stay)),
        metric("average scene", formatStay(stats.length)),
        widget.size === "large" ? metric("scenes watched", stats.scenes) : null,
      )}
      <div className="dirty-stats-skim">
        <SkimBands
          stats={stats}
          onSelect={name =>
            select?.({
              title: name + ": " + stats.bands.find(band => band.name === name)!.detail + " per play",
              entity: "scenes",
              ids: stats.bands.find(band => band.name === name)!.ids,
            })
          }
        />
        {widget.size === "large" ? (
          <div className="dirty-stats-skim-duo">
            <SkimStops stats={stats} />
            <div className="dirty-stats-skim-lists">
              <SkimList title="Tags that make you stay" entity="tags" groups={stats.tags.stay} />
              <SkimList title="Performers who make you stay" entity="performers" groups={stats.performers.stay} />
            </div>
          </div>
        ) : null}
      </div>
    </React.Fragment>
  );
}
