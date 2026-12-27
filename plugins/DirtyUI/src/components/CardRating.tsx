import { useDisplay } from "../display";
import type { CardKind } from "../layout";
import { ratingColour, ratingOf, ratingText } from "../rating";
import { PluginApi, React } from "../runtime";
import { stashRating } from "../settings";
import type { CardItem } from "./CardFacts";

/** The colour of the rating, the one its drawing starts from, and an ink that can be read on it. */
function colours(value: number, scale: string) {
  const [red, green, blue] = ratingColour(value, scale);
  return {
    "--dui-rate": value,
    "--dui-rate-colour": `rgb(${red}, ${green}, ${blue})`,
    "--dui-rate-from": `rgb(${ratingColour(Math.max(0, value - 10), scale).join(", ")})`,
    "--dui-rate-on": red * 0.3 + green * 0.59 + blue * 0.11 > 150 ? "#14171a" : "#fff",
  };
}

/** The chosen field as a rating, in the chosen style; without a value there is nothing to show. */
export function CardRating({ item, kind }: { item?: CardItem; kind: CardKind }) {
  const display = useDisplay();
  const { configuration } = PluginApi.GQL.useConfigurationQuery().data || {};
  const intl = PluginApi.libraries.Intl.useIntl();
  const shown = ratingOf(item, display[`${kind}RatingField`]);
  if (!shown) return null;
  const system = configuration?.ui?.ratingSystemOptions;
  const text = ratingText(shown, display.cardRatingScale, system);
  const name = shown.name || intl.formatMessage({ id: "rating" });
  // A count has no best value to fill a drawing to.
  const style = shown.count && !["ribbon", "badge"].includes(display.cardRating) ? "number" : display.cardRating;
  const banner = style === "ribbon" || style === "badge";
  // Stash colours whole stars and finer ratings differently.
  const whole = system?.type !== "decimal" && (system?.starPrecision || "full").toLowerCase() === "full";
  const level = shown.count ? "100-0" : whole ? Math.round(shown.value / 20) : "100-" + Math.trunc(shown.value / 5);
  return (
    <div
      className={
        `dui-rating dui-rating-${style}` +
        (banner ? " rating-banner rating-" + level : "") +
        (shown.count ? " dui-rating-count" : "")
      }
      style={colours(shown.count ? 0 : shown.value, display.cardRatingColor) as object}
      title={name + ": " + text}
    >
      {style === "stars" ? (
        <span aria-label={text}>★★★★★</span>
      ) : banner ? (
        // A ribbon across the corner has room for a short name only.
        (name.length > 9 && style === "ribbon" ? "" : name + ": ") + text
      ) : (
        <span>{text}</span>
      )}
    </div>
  );
}

/** DirtyUI's rating where Stash has its own, for a field or a style that Stash's cannot show. */
export function RatingInPlace({ item, kind }: { item?: CardItem; kind: CardKind }) {
  const display = useDisplay();
  return !display[`${kind}Rating`] || display[`${kind}Text`] === "own" || stashRating(display, kind) ? null : (
    <CardRating item={item} kind={kind} />
  );
}
