import { State, metric, widgetHeader } from "./Chart";
import { PictureCards } from "./Highlights";
import { docsCaptureEnabled } from "../domain/filters";
import { likelyUpgrades } from "../domain/upgrades";
import { React } from "../runtime";
import type * as R from "react";
import type { DashboardWidgetModel, StatsScene } from "../types";

export function upgradesWidget(scenes: StatsScene[], widget: DashboardWidgetModel): R.ReactElement | null {
  const all = likelyUpgrades(scenes),
    small = all.filter(upgrade => upgrade.belowFullHd),
    upgrades = widget.options.include === "belowFullHd" ? small : all;
  if (!upgrades.length)
    return <State title="Nothing to upgrade" detail="None of these scenes seems to exist in better quality." />;
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("likely in better quality", upgrades.length),
        upgrades === all ? metric("below Full HD now", small.length) : null,
      )}
      {docsCaptureEnabled(window.location.search) ? (
        <State title="Scenes hidden" detail="Pictures are hidden while capturing documentation." />
      ) : (
        <PictureCards
          cards={upgrades.slice(0, 5).map(({ id, name, image, step, reason }) => ({
            id,
            name,
            image,
            entity: "scenes" as const,
            label: step,
            detail: reason,
          }))}
          size={widget.size}
        />
      )}
    </React.Fragment>
  );
}
