import { useDisplay } from "../display";
import { PluginApi, React } from "../runtime";

interface Performer {
  id: string;
  name: string;
  image_path?: string | null;
}

/** The scene's performers on one line that shortens with the card: names, small pictures or both. */
export function CardPerformers({ performers }: { performers?: Performer[] }) {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  const { scenePerformers, scenePerformerStyle: style } = useDisplay();
  if (!scenePerformers || !performers?.length) return null;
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
