import { useDisplay } from "../display";
import { CRITERION_MARK } from "../rating";
import { PluginApi, React } from "../runtime";

/** More than fit on a line, so a scene with a hundred tags does not slow its page. */
const PER_LINE = 8;

/** The names of a card's tags on as many lines as chosen. A tag that holds a rating is not one to read. */
export function CardTags({ tags }: { tags: Array<{ id: string; name: string }> }) {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  const { cardTagLines: lines } = useDisplay();
  const names = tags.filter(tag => !tag.name.includes(CRITERION_MARK));
  return names.length ? (
    <div className={"dui-tags" + (lines ? " dui-tags-cut" : "")}>
      {names.slice(0, lines ? lines * PER_LINE : undefined).map(({ id, name }) => (
        <Link key={id} to={"/tags/" + id} className="dui-tag" title={name}>
          {name}
        </Link>
      ))}
    </div>
  ) : null;
}

/** The tags under Stash's own texts, on a card that is not arranged by the user. */
export function TagsInPlace({ item, kind }: { item?: Record<string, any>; kind: "scene" | "performer" }) {
  const display = useDisplay();
  return display[`${kind}TagNames`] && display[`${kind}Text`] !== "own" && item?.tags?.length ? (
    <CardTags tags={item.tags} />
  ) : null;
}
