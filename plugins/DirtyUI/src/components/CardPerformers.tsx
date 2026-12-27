import { PluginApi, React } from "../runtime";

interface Performer {
  id: string;
  name: string;
}

/** The scene's performers by name, on one line that shortens with the card. */
export function CardPerformers({ performers }: { performers?: Performer[] }) {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  if (!performers?.length) return null;
  return (
    <div className="dui-card-performers" title={performers.map(performer => performer.name).join(", ")}>
      {performers.map((performer, index) => (
        <React.Fragment key={performer.id}>
          {index > 0 && ", "}
          <Link to={"/performers/" + performer.id}>{performer.name}</Link>
        </React.Fragment>
      ))}
    </div>
  );
}
