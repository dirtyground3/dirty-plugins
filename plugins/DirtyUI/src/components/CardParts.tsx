import type { CSSProperties, MouseEvent, ReactNode } from "react";
import type { NativeProps } from "../../../DirtyPlugins/src/types";
import { useDisplay } from "../display";
import { isSide, NARROWEST, WIDEST_BESIDE, type Area, type CardKind, type Layout } from "../layout";
import { PluginApi, React } from "../runtime";
import { usesBox, type Display, type DisplayName } from "../settings";
import { cardStates, COUNTS, countNames, isSame, sizeOf, type CardState, type StateName } from "../states";
import { factText, fileOf, type CardItem } from "./CardFacts";
import { CardPerformers } from "./CardPerformers";
import { CardRating } from "./CardRating";
import { CardTags } from "./CardTags";

/** The names Stash gives picture sizes. */
const SIZES: Array<[number, string]> = [
  ...([
    [6144, "HUGE"],
    [3840, "8K"],
    [3584, "7K"],
    [3000, "6K"],
    [2560, "5K"],
    [1920, "4K"],
  ] as Array<[number, string]>),
  ...[1440, 1080, 720, 540, 480, 360, 240, 144].map((size): [number, string] => [size, size + "p"]),
];

function duration(seconds: number) {
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60];
  return (parts[0] ? parts : parts.slice(1))
    .map((part, index) => (index ? String(part).padStart(2, "0") : part))
    .join(":");
}

function fileSize(bytes: number) {
  const unit = Math.min(4, Math.floor(Math.log2(bytes) / 10));
  return Number((bytes / 1024 ** unit).toFixed(unit > 2 ? 1 : 0)) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][unit];
}

function Favorite({ performer }: { performer: CardItem }) {
  const [update] = PluginApi.GQL.usePerformerUpdateMutation();
  const { ReactFontAwesome, FontAwesomeSolid } = PluginApi.libraries;
  const favorite = Boolean(performer.favorite);
  return (
    <button
      type="button"
      className={"dui-favorite" + (favorite ? "" : " dui-favorite-off")}
      aria-label="Favourite"
      aria-pressed={favorite}
      onClick={() => void update({ variables: { input: { id: performer.id, favorite: !favorite } } })}
    >
      {ReactFontAwesome ? <ReactFontAwesome.FontAwesomeIcon icon={FontAwesomeSolid?.faHeart} /> : "♥"}
    </button>
  );
}

/** The studio's logo, or its name when it has none or the user asked Stash for names. */
function Studio({ studio, onClick }: { studio: CardItem; onClick(event: MouseEvent): void }) {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  const { configuration } = PluginApi.GQL.useConfigurationQuery().data || {};
  const logo = studio.image_path && !/[?&]default=true/.test(studio.image_path);
  return (
    <Link to={"/studios/" + studio.id} className="dui-studio" title={studio.name} onClick={onClick}>
      {logo && !configuration?.interface?.showStudioAsText ? (
        <img src={studio.image_path} alt={studio.name} loading="lazy" />
      ) : (
        studio.name
      )}
    </Link>
  );
}

/** Stash's select box, for a place of the user's choice. With shift it selects everything up to the last one. */
function SelectBox({ selected, title, onSelectedChanged }: NativeProps) {
  const shift = React.useRef(false);
  return (
    <input
      type="checkbox"
      className="dui-check"
      aria-label={"Select " + title}
      checked={Boolean(selected)}
      onChange={() => onSelectedChanged?.(!selected, shift.current)}
      onClick={event => {
        shift.current = event.shiftKey;
        event.stopPropagation();
      }}
    />
  );
}

/** What Stash gave its card frame, and the scene or performer the card is about. */
interface Card {
  kind: CardKind;
  item: CardItem;
  props: NativeProps;
}
/** Parts on a line of their own; the others stand side by side. */
const WIDE = new Set([
  ...["sceneTitle", "scenePerformers", "sceneTagNames", "sceneDescription", "sceneFilePath", "sceneCounts"],
  ...["performerAliases", "performerTagNames", "performerCounts"],
]);
/** Of those, the ones that stand beside others on the picture as long as they fit. */
const BESIDE = new Set(["scenePerformers", "sceneCounts", "performerCounts"]);
/** Text that needs the width of the picture, and a shade behind it; the rest are labels. */
const isText = ({ name, blank }: Placed) => !blank && (WIDE.has(name) || name === "performerName");

function part(name: string, { kind, item, props }: Card, display: Display, locale: string): ReactNode {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  // While cards are being selected, a click selects the card instead of opening a page.
  const onClick = (event: MouseEvent) => props.selecting && event.preventDefault();
  const video = fileOf(item);
  switch (name) {
    case "sceneRating":
    case "performerRating":
      return <CardRating item={item} kind={kind} />;
    case "sceneSelect":
    case "performerSelect":
      // Not every list can select its cards.
      return (props.onSelectedChanged || item.duiPreview) && <SelectBox {...props} />;
    case "sceneTitle":
    case "performerName":
      return (
        <Link to={props.url} className="dui-title" onClick={onClick}>
          {props.title}
        </Link>
      );
    case "sceneCounts":
    case "performerCounts":
      return props.popovers;
    case "scenePerformers":
      return item.performers?.length ? <CardPerformers performers={item.performers} /> : null;
    case "sceneTagNames":
    case "performerTagNames":
      return item.tags?.length ? <CardTags tags={item.tags} /> : null;
    case "sceneStudio":
      return item.studio ? <Studio studio={item.studio} onClick={onClick} /> : null;
    case "sceneResolution":
      return SIZES.find(([size]) => Math.min(video.width, video.height) >= size)?.[1];
    case "sceneDuration":
      return video.duration > 0 && duration(video.duration);
    case "sceneFileSize":
      return video.size > 0 && fileSize(video.size);
    case "sceneDate":
      return display.sceneDate === "year" ? String(item.date || "").slice(0, 4) : item.date;
    case "sceneDescription":
      return item.details && <div className="scene-card__description dui-description">{item.details}</div>;
    case "sceneFilePath":
      return video.path;
    case "performerFavorite":
      return display.cardFavoriteIcon !== "none" && <Favorite performer={item} />;
    case "performerFlag":
      return item.country && <span className={"fi fi-" + item.country.toLowerCase()} title={item.country} />;
    case "performerGender":
      return item.gender && props.pretitleIcon;
    case "performerAge":
      return item.birthdate && props.details;
    default:
      // A date that only the other state leaves out is a whole one here.
      return factText(name as DisplayName, item, {
        locale,
        value: display[name as DisplayName] === "none" ? "full" : display[name as DisplayName],
      });
  }
}

interface Placed {
  name: string;
  content: ReactNode;
  /** The counts that are switched on, for the part that holds them all. */
  counts?: string[];
  /** Counts that are all switched off or zero. Another plugin may have added one, so they stay but take no room. */
  blank?: boolean;
  /** In percent of its usual size. */
  size?: number;
  /** Whether it is not in this place in the card's other state, and so comes softly. */
  fresh?: boolean;
  /** Its size in the card's other state compared with this one, from which it grows or shrinks. */
  from?: number;
  /** Only the card's other state shows it here; this one keeps its room, so that nothing beside it moves. */
  ghost?: boolean;
}
const isSeen = ({ blank }: Placed) => !blank;

/** What one state of the card shows in some of its places. */
interface Layer {
  places: Placed[][];
  widths: Layout["widths"];
  /** The class by which styles show one state and hide the other. */
  look: string;
}

const TOUCH = Boolean(window.matchMedia?.("(hover: none)").matches);

/** What these places hold: once if the pointer changes nothing there, else for both states. The first is the one seen. */
function useLayers(card: Card, areas: Area[]): Layer[] {
  const { kind, item, props } = card;
  const display = useDisplay();
  const { locale } = PluginApi.libraries.Intl.useIntl();
  const states = cardStates(kind, display);
  const preview: StateName | undefined = item.duiPreview;
  const layer = ({ layout, shown }: CardState, look = "", other?: CardState): Layer => ({
    look,
    widths: layout.widths,
    places: areas.map(area =>
      layout[area].flatMap((name): Placed | Placed[] => {
        // Switched off, the select box still marks what is selected.
        if (name.endsWith("Select") ? !usesBox(display) || !(shown.has(name) || props.selected) : !shown.has(name))
          return [];
        const content = part(name, card, display, locale);
        const counts = name.endsWith("Counts") ? countNames(kind).filter(count => shown.has(count)) : undefined;
        const size = layout.sizes[name];
        // In the settings' preview a part without anything to show is still there to be moved.
        if (preview) return { name, content, counts, size };
        const blank = counts && !counts.some(count => COUNTS[kind][count]!(item));
        const fresh = other && !(other.shown.has(name) && other.layout[area].includes(name));
        // A ribbon has its place from the picture's corner, which it would lose while it grows.
        const grows = other && !fresh && !(name.endsWith("Rating") && display.cardRating === "ribbon");
        const from = grows ? sizeOf(other.layout, name) / sizeOf(layout, name) : 1;
        return content ? { name, content, counts, size, blank, fresh, from } : [];
      }),
    ),
  });
  const { normal, hover, both } = states;
  if (preview) {
    const [seen, other] = preview === "hover" ? [hover, normal] : [normal, hover];
    return [layer(seen), layer(other, "dui-idle")];
  }
  if (TOUCH) return [layer(both)];
  return isSame(states, areas)
    ? [layer(normal)]
    : [layer(normal, "dui-rest", hover), layer(hover, "dui-pointed", normal)];
}

/** How much larger than usual the largest of these parts is. */
const growth = (parts: Placed[]) => Math.max(100, ...parts.filter(isSeen).map(({ size }) => size || 100)) / 100;

/** How wide the three places of a row are at least, in percent; each grows with the largest part in it. */
function roomsOf(areas: Area[], places: Placed[][], widths: Layout["widths"]) {
  // Beside a part that was made larger, an empty place gives up its room.
  const larger = growth(places.flat()) > 1;
  const rooms = areas.map((area, index) =>
    larger && !places[index].some(isSeen) ? 0 : Math.min(100 - NARROWEST, (widths[area] || 0) * growth(places[index])),
  );
  // What is in the middle is in the middle of the picture, so both sides get the same.
  if (places[1].some(isSeen)) rooms[0] = rooms[2] = Math.min(WIDEST_BESIDE, Math.max(rooms[0], rooms[2]));
  return rooms;
}

/** The style that gives a place its room. A title also takes what is `free` beside it. */
function roomStyle(area: Area, parts: Placed[], room?: number, free?: boolean): CSSProperties | undefined {
  if (room && free && parts.some(({ name }) => name === "sceneTitle" || name === "performerName"))
    return { flexBasis: "auto", minWidth: room + "%" };
  if (room) return { flexBasis: room + "%" };
  const larger = growth(parts);
  if (larger === 1 || area === "below") return undefined;
  if (!parts.some(isText)) return { maxWidth: Math.min(100 - NARROWEST, 50 * larger) + "%" };
  return isSide(area) ? { flexBasis: "auto" } : undefined;
}

interface CardAreaProps {
  area: Area;
  parts: Placed[];
  /** In percent of the card. */
  room?: number;
  /** Whether nothing stands in the middle of its row. */
  free?: boolean;
  /** The state it belongs to, if the card has two. */
  look?: string;
}

/** The style of a part that has a size of its own, or another one in the card's other state. */
function partStyle(area: Area, size?: number, from = 1): CSSProperties | undefined {
  const zoom = size ? { zoom: size + "%" } : undefined;
  if (from === 1) return zoom;
  // It grows out of its place: the corner or the side of the picture that this is named by.
  const transformOrigin = area === "below" ? undefined : area.replace("-", " ");
  return { ...zoom, transformOrigin, "--dui-from": from } as CSSProperties;
}

function CardArea({ area, parts, room, free, look }: CardAreaProps) {
  const looks = [
    ...["dui-area", "dui-area-" + area],
    ...(parts.some(isText) ? [] : ["dui-area-labels"]),
    ...(parts.some(isSeen) ? ["dui-area-filled"] : []),
    ...(room ? ["dui-area-sized"] : []),
    ...(parts.some(({ name }) => name.endsWith("Rating")) ? ["dui-area-rating"] : []),
    ...(look ? [look] : []),
  ];
  const isWide = (name: string) => WIDE.has(name) && (area === "below" || !BESIDE.has(name));
  // What the preview does not show only keeps its room, and nothing can be dragged there.
  const idle = look === "dui-idle";
  return (
    <div className={looks.join(" ")} data-area={idle ? undefined : area} style={roomStyle(area, parts, room, free)}>
      {parts.map(({ name, content, counts, size, blank, fresh, from = 1, ghost }) => (
        <div
          key={name + (ghost ? "-ghost" : "")}
          className={
            "dui-part" +
            (blank ? " dui-part-blank" : isWide(name) ? " dui-part-wide" : "") +
            (ghost ? " dui-part-ghost" : fresh ? " dui-part-fresh" : from === 1 ? "" : " dui-part-grows")
          }
          data-part={idle || ghost ? undefined : name}
          data-counts={counts?.join(" ")}
          style={partStyle(area, size, from)}
        >
          {content}
        </div>
      ))}
    </div>
  );
}

const BELOW: Area[] = ["below"];

/** The text under the picture. Both states stand on the same place, so the card keeps its height. */
function TextBelow({ card }: { card: Card }) {
  const areas = useLayers(card, BELOW).map(({ places, look }) => (
    <CardArea key={look} area="below" parts={places[0]} look={look} />
  ));
  return areas.length > 1 ? <div className="dui-states">{areas}</div> : areas[0];
}

const ROWS: Array<[string, Area[]]> = [
  ["top", ["top-left", "top", "top-right"]],
  ["bottom", ["bottom-left", "bottom", "bottom-right"]],
];

/** Both rows of places on the picture. What they hold is told by classes: finding out by style is slow. */
function PictureLayer({ places, widths, look }: Layer) {
  return (
    <div className={"dui-areas" + (look ? " " + look : "")}>
      {ROWS.map(([row, areas], index) => {
        const parts = places.slice(index * 3, index * 3 + 3);
        const rooms = roomsOf(areas, parts, widths);
        const looks = [
          ...["dui-row", "dui-row-" + row],
          ...(parts.flat().some(part => !part.ghost && isText(part)) ? ["dui-row-text", "dui-row-text-" + row] : []),
          ...(parts[1].some(isSeen) ? ["dui-row-middle"] : []),
          ...(rooms[0] || rooms[2] ? ["dui-row-sized"] : []),
        ];
        return (
          <div key={row} className={looks.join(" ")}>
            {areas.map((area, place) => (
              <CardArea key={area} area={area} parts={parts[place]} room={rooms[place]} free={!parts[1].some(isSeen)} />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** The layer with the room of what only the other one shows beside something that is in the middle of both. */
function withGhosts(layer: Layer, other?: Layer): Layer {
  if (!other) return layer;
  const places = layer.places.map((parts, index) => {
    const middle = index < 3 ? 1 : 4;
    const has = (parts: Placed[], name: string) => parts.some(part => part.name === name && isSeen(part));
    if (index === middle || !layer.places[middle].some(({ name }) => has(other.places[middle], name))) return parts;
    const missing = other.places[index].filter(part => part.content && isSeen(part) && !has(parts, part.name));
    return [...parts, ...missing.map(part => ({ ...part, ghost: true }))];
  });
  return { ...layer, places };
}

const ON_PICTURE = ROWS.flatMap(([, areas]) => areas);

function OnPicture({ card }: { card: Card }) {
  const layers = useLayers(card, ON_PICTURE).map((layer, index, both) => withGhosts(layer, both[1 - index]));
  const preview = Boolean(card.item.duiPreview);
  // Nothing has to stand in for an empty picture, but in the preview it is where parts are dropped.
  const seen = preview ? layers.slice(0, 1) : layers.filter(({ places }) => places.some(parts => parts.length));
  return (
    <React.Fragment>
      {seen.map(layer => (
        <PictureLayer key={layer.look} {...layer} />
      ))}
    </React.Fragment>
  );
}

/** Which card Stash's frame is around, if it is one that can be arranged. */
export function cardOf(props: NativeProps): Card | null {
  const { scene, performer } = props.image?.props || {};
  if (scene && /^scene-card\b/.test(props.className)) return { kind: "scene", item: scene, props };
  if (performer && /^performer-card\b/.test(props.className)) return { kind: "performer", item: performer, props };
  return null;
}

/** The same frame with its texts, labels and counts in the chosen places; the picture stays Stash's. */
export function arrangeCard(card: Card): NativeProps {
  return {
    ...card.props,
    className: card.props.className + " dui-own",
    pretitleIcon: undefined,
    title: "",
    popovers: undefined,
    details: (
      <React.Fragment>
        <TextBelow card={card} />
        {/* Stash's texts, which have a place of their own now, and what other plugins put beside them. */}
        <div className="dui-extra">{card.props.details}</div>
      </React.Fragment>
    ),
    overlays: (
      <React.Fragment>
        {card.props.overlays}
        <OnPicture card={card} />
      </React.Fragment>
    ),
  };
}
