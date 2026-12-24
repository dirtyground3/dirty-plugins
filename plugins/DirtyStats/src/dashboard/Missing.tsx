import { State } from "./Chart";
import { PictureCards } from "./Highlights";
import { docsCaptureEnabled } from "../domain/filters";
import { libraryFavorites, missingScenes } from "../domain/missing";
import type { StashDbAnswer } from "../domain/missing";
import { React } from "../runtime";
import { useStashDb } from "./useStashDb";
import type * as R from "react";
import type { DashboardWidgetModel, StatsScene } from "../types";

/** What StashDB lists of your favorites. */
export function useMissing(scenes: StatsScene[], cast: string, refresh = false) {
  const library = React.useMemo(() => libraryFavorites(scenes, cast), [scenes, cast]);
  const { answer, error, loading } = useStashDb<StashDbAnswer>(
    library.performers.length
      ? {
          mode: "stashDbScenes",
          performers: library.performers.map(performer => performer.remote),
          studios: library.studios.map(studio => studio.remote),
        }
      : null,
    refresh,
  );
  const missing = React.useMemo(() => answer && missingScenes(library, answer, new Date()), [library, answer]);
  return { missing, error, loading };
}

function MissingWidget(props: { scenes: StatsScene[]; widget: DashboardWidgetModel }) {
  const { missing, error, loading } = useMissing(props.scenes, props.widget.options.cast);
  if (loading) return <State title="Asking StashDB…" />;
  if (error) return <State title="Could not ask StashDB" detail={error} role="alert" />;
  const used = new Set<string>();
  const cards = [
    { label: "Popular, and not yours yet", scenes: missing?.popular },
    { label: "Just released", scenes: missing?.recent },
    { label: "Your favorites together", scenes: missing?.together },
    { label: "Just released", scenes: missing?.recent },
    { label: "Popular, and not yours yet", scenes: missing?.popular },
  ].flatMap(({ label, scenes }) => {
    const scene = scenes?.find(candidate => !used.has(candidate.id));
    if (!scene) return [];
    used.add(scene.id);
    return [{ ...scene, label, entity: "scenes" as const, detail: scene.cast.join(", ") || scene.detail }];
  });
  if (!cards.length)
    return <State title="Nothing missing" detail="Link your scenes and performers to StashDB to compare them." />;
  return <PictureCards cards={cards} size={props.widget.size} />;
}

export function missingWidget(scenes: StatsScene[], widget: DashboardWidgetModel): R.ReactElement | null {
  if (docsCaptureEnabled(window.location.search))
    return <State title="Missing scenes hidden" detail="Pictures are hidden while capturing documentation." />;
  return <MissingWidget scenes={scenes} widget={widget} />;
}
