import { State } from "./Chart";
import { Picture } from "./Highlights";
import { useStashDb } from "./useStashDb";
import { costarQuestion, suggestions } from "../domain/discover";
import type { CostarAnswer, Suggestion } from "../domain/discover";
import { docsCaptureEnabled } from "../domain/filters";
import { libraryFavorites, remoteId } from "../domain/missing";
import { formatCount } from "../domain/totals";
import { React } from "../runtime";
import type * as R from "react";
import type { DashboardWidgetModel, StatsScene } from "../types";

const SHOWN: Record<string, number> = { small: 2, medium: 4, large: 8 };
const FACES = 5;

/** The choice of performers is about who is suggested; your favorites are always all of them. */
export function useSuggestions(scenes: StatsScene[], cast: string, refresh = false) {
  const library = React.useMemo(() => libraryFavorites(scenes, "all"), [scenes]);
  const question = React.useMemo(() => {
    const known = new Set(scenes.flatMap(scene => (scene.performers || []).flatMap(person => remoteId(person) || [])));
    return costarQuestion(library, Array.from(known).sort(), cast);
  }, [scenes, library, cast]);
  const { answer, error, loading } = useStashDb<CostarAnswer[]>(question, refresh);
  const people = React.useMemo(() => (answer ? suggestions(library, answer) : []), [library, answer]);
  return { people, favorites: library.performers.length, error, loading };
}

export function SuggestionTile(props: { person: Suggestion; faces?: boolean }) {
  const { person } = props;
  const names = person.favorites.map(favorite => favorite.name).join(", ");
  return (
    <a
      className="dirty-stats-hl-tile"
      href={person.url}
      target="_blank"
      rel="noreferrer"
      title={person.name + " worked with " + names}
    >
      <Picture image={person.image} />
      <span className="dirty-stats-hl-over">
        <strong>{person.name}</strong>
        <span>Worked with {person.favorites.length} of your favorites</span>
        {props.faces ? (
          <React.Fragment>
            <span>{[formatCount(person.scenes) + " scenes", person.career].filter(Boolean).join(" · ")}</span>
            <span className="dirty-stats-discover-faces">
              {person.favorites.slice(0, FACES).map(favorite => (
                <Picture key={favorite.remote} image={favorite.image} />
              ))}
            </span>
          </React.Fragment>
        ) : null}
      </span>
    </a>
  );
}

function DiscoverWidget(props: { scenes: StatsScene[]; widget: DashboardWidgetModel }) {
  const { people, error, loading } = useSuggestions(props.scenes, props.widget.options.cast);
  if (loading) return <State title="Asking StashDB…" />;
  if (error) return <State title="Could not ask StashDB" detail={error} role="alert" />;
  if (!people.length)
    return <State title="Nobody new yet" detail="Link your scenes and performers to StashDB to find their co-stars." />;
  return (
    <div className="dirty-stats-discover-widget">
      {people.slice(0, SHOWN[props.widget.size]).map(person => (
        <SuggestionTile key={person.id} person={person} />
      ))}
    </div>
  );
}

export function discoverWidget(scenes: StatsScene[], widget: DashboardWidgetModel): R.ReactElement | null {
  if (docsCaptureEnabled(window.location.search))
    return <State title="Performers hidden" detail="Pictures are hidden while capturing documentation." />;
  return <DiscoverWidget scenes={scenes} widget={widget} />;
}
