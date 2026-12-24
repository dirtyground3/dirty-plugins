import { SuggestionTile, useSuggestions } from "../dashboard/Discover";
import { StashDbPage, stashDbState } from "./StashDbPage";
import type { StashDbContentProps } from "./StashDbPage";
import { React } from "../runtime";
import type * as R from "react";
import type { UnfilteredPageProps } from "../props";

function Suggestions(props: StashDbContentProps) {
  const { people, favorites, ...state } = useSuggestions(props.scenes, props.cast, props.refresh);
  if (!people.length) return stashDbState(state);
  return (
    <React.Fragment>
      <p className="dirty-stats-lead">
        Not in your library yet: <strong>{people[0].name}</strong> worked with{" "}
        <strong>{people[0].favorites.length}</strong> of your {favorites} most played performers.
      </p>
      <div className="dirty-stats-discover-grid">
        {people.map(person => (
          <SuggestionTile key={person.id} person={person} faces={true} />
        ))}
      </div>
    </React.Fragment>
  );
}

export function DiscoverPage(props: UnfilteredPageProps): R.ReactElement | null {
  return (
    <StashDbPage
      selector={props.selector}
      title="Performers"
      className="dirty-stats-discover-page"
      setting="discoverCast"
      content={Suggestions}
    />
  );
}
