import { useDisplay } from "../display";
import { PluginApi, React } from "../runtime";

interface Performer {
  id: string;
  name: string;
  image_path?: string | null;
}

/** A scene's performers on one line that shortens with the card: names, small pictures or both. */
export function CardPerformers({ performers }: { performers: Performer[] }) {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  const { scenePerformerStyle: style } = useDisplay();
  const names = style !== "pictures";
  return (
    <div className="dui-card-performers" title={performers.map(performer => performer.name).join(", ")}>
      {performers.map((performer, index) => (
        <React.Fragment key={performer.id}>
          {names && index > 0 && ", "}
          <Link to={"/performers/" + performer.id} aria-label={names ? undefined : performer.name}>
            {style !== "names" && performer.image_path && <img src={performer.image_path} alt="" loading="lazy" />}
            {names && performer.name}
          </Link>
        </React.Fragment>
      ))}
    </div>
  );
}

/** The performers above Stash's own texts, on a card that is not arranged by the user. */
export function PerformersInPlace({ performers }: { performers?: Performer[] }) {
  const { scenePerformers, sceneText } = useDisplay();
  return scenePerformers && sceneText !== "own" && performers?.length ? (
    <CardPerformers performers={performers} />
  ) : null;
}
