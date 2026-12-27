import type { ReactNode, SyntheticEvent } from "react";
import type { QueryOptions } from "../../../DirtyPlugins/src/types";
import type { CardKind, Layout } from "../layout";
import { hub, PluginApi, React, ui } from "../runtime";
import type { StateName } from "../states";
import { partLabel, useArrange } from "./arrange";
import type { CardItem } from "./CardFacts";
import { isTight } from "./fits";
import { useNative } from "./native";

const { useFindScenesQuery, useFindPerformersQuery } = PluginApi.GQL;
type Answer = Record<string, Record<string, CardItem[]>>;
type Ids = Record<CardKind, number[]>;

/** What Stash calls each kind: its list query, its card and its search box with the bundle that brings it. */
const KINDS = {
  scene: {
    query: (options: QueryOptions) => useFindScenesQuery<Answer>(options),
    field: "findScenes",
    list: "scenes",
    ids: "scene_ids",
    card: ["SceneCard", "SceneCard"],
    select: ["SceneFileInfoPanel", "SceneSelect"],
    perRow: 2,
  },
  performer: {
    query: (options: QueryOptions) => useFindPerformersQuery<Answer>(options),
    field: "findPerformers",
    list: "performers",
    ids: "performer_ids",
    card: ["PerformerCard", "PerformerCard"],
    select: ["PerformerSelect", "PerformerSelect"],
    perRow: 3,
  },
};

const MOST_PLAYED = `query DirtyUIMostPlayed($filter: FindFilterType) {
  findScenes(filter: $filter) { scenes { id } }
  findPerformers(filter: $filter) { performers { id } }
}`;

async function mostPlayed(): Promise<Ids> {
  const filter = { sort: "play_count", direction: "DESC", per_page: 50 };
  const { findScenes, findPerformers } = await hub.graphql<Answer>(MOST_PLAYED, { filter });
  const ids = (items: CardItem[]) => items.map(item => Number(item.id));
  return { scene: ids(findScenes.scenes), performer: ids(findPerformers.performers) };
}

/** As many random ones as two rows of cards hold. */
function sample(kind: CardKind, from: number[]) {
  const left = [...from];
  const picked: number[] = [];
  while (left.length && picked.length < KINDS[kind].perRow * 2)
    picked.push(...left.splice(Math.floor(Math.random() * left.length), 1));
  return picked;
}

const stay = () => {};

function stop(event: SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/** What a card's own tab adds to its preview. */
export interface Arranging {
  /** The part that was clicked, whether it is larger than usual, and what changes it. */
  part: string;
  enlarged: boolean;
  editor(tight: boolean): ReactNode;
  onPart(part: string): void;
  /** A new arrangement, or none to begin with the first one. */
  onLayout(layout: Layout | null): void;
  /** What is to be said about a hover state that still follows the card at rest. */
  follows: string;
  /** Whether any of the counts is switched on. */
  counts: boolean;
}

interface PreviewCardsProps {
  kind: CardKind;
  ids: number[];
  onPick(id: number): void;
  onShuffle(): void;
  /** Whether the cards are shown at rest or pointed at, and the places the parts have then, once the user arranged them. */
  state: StateName;
  layout: Layout | null;
  /** Without it the first card is a selected one and the second a favourite, to show how those look. */
  arranging?: Arranging;
  glance?: boolean;
  /** What stands before the search box. */
  children?: ReactNode;
}

/** Names the parts that have nothing to show on this card, so that they can be moved too. */
function nameEmptyParts(cards: HTMLElement, counts: boolean) {
  const parts = Array.from(cards.querySelectorAll<HTMLElement>("[data-part]"));
  parts.forEach(part => delete part.dataset.label);
  const empty = parts.filter(part => !part.offsetHeight && (counts || !part.dataset.part!.endsWith("Counts")));
  empty.forEach(part => (part.dataset.label = partLabel(part.dataset.part!)));
}

/** Some of the library's scenes or performers on Stash's own cards. They answer the pointer, but not a click. */
function PreviewCards(props: PreviewCardsProps) {
  const { kind, ids, onPick, onShuffle, state, layout, arranging, glance, children } = props;
  const { query, field, list, ids: variable, card, select } = KINDS[kind];
  const Card = useNative(card[0], card[1]);
  const Select = useNative(select[0], select[1]);
  const { data, error } = query({ variables: { [variable]: ids } });
  // The last cards stay until the next ones are there, so the page does not jump.
  const last = React.useRef<CardItem[]>([]);
  if (data) last.current = data[field][list];
  const items = ids.flatMap(id => last.current.find(item => Number(item.id) === id) || []);
  const icons = PluginApi.libraries.FontAwesomeSolid;
  const cards = React.useRef<HTMLDivElement>(null);
  const edited = layout && arranging ? { ...arranging, layout } : null;
  const listeners = useArrange(edited);
  React.useEffect(() => {
    if (!edited || !cards.current) return;
    nameEmptyParts(cards.current, edited.counts);
    cards.current.querySelectorAll<HTMLElement>("[data-part]").forEach(part => (part.tabIndex = 0));
  });
  // Told once the card is drawn, which it is a little later than this.
  const [tight, setTight] = React.useState(false);
  React.useEffect(() => {
    const frame = requestAnimationFrame(() =>
      setTight(Boolean(edited?.part && cards.current && isTight(cards.current, edited.part, edited.enlarged))),
    );
    return () => cancelAnimationFrame(frame);
  });
  const looks = ["dui-preview-cards", layout && "dui-preview-own", edited && "dui-preview-edit"];
  return (
    <div className={"dui-preview-group dui-preview-" + kind}>
      {!glance && (
        <div className="dui-preview-pick">
          {children}
          {Select && (
            <Select
              values={[]}
              noSelectionString={"Find a " + kind + "…"}
              onSelect={(picked: CardItem[]) => {
                if (picked[0]) onPick(Number(picked[0].id));
              }}
              creatable={false}
            />
          )}
          <ui.IconButton
            ariaLabel={"Other " + list}
            icon={icons?.faShuffle || icons?.faRandom}
            fallback="⤨"
            onClick={onShuffle}
          />
        </div>
      )}
      {error && <p className="dirty-ui-field-help">The {list} did not load.</p>}
      {/* The cards are Stash's, so the chosen part is marked by a style. */}
      {edited?.part && (
        <style>{`.dui-preview-edit [data-part="${edited.part}"]{outline:2px solid var(--dui-accent)!important}`}</style>
      )}
      {Card && (
        <div
          className={looks.filter(Boolean).join(" ") + (layout && state === "normal" ? " dui-preview-rest" : "")}
          onClickCapture={stop}
          // Titles and names are links, which a browser would drag itself: for DirtyMultiscreen's grid, or to a new tab.
          onMouseDownCapture={event => event.preventDefault()}
          ref={cards}
          {...listeners}
        >
          {(items.length ? items : last.current).map((item, index) => (
            <Card
              key={item.id}
              {...{ [kind]: { ...item, duiPreview: state, favorite: item.favorite || (!arranging && index === 1) } }}
              zoomIndex={0}
              selected={!arranging && !glance && !index}
              onSelectedChanged={stay}
            />
          ))}
        </div>
      )}
      {edited?.part && edited.editor(tight)}
      {arranging && (
        <div className="dui-preview-arrange">
          <span className="dirty-ui-field-help">
            {!layout
              ? state === "hover" && "To choose what shows while you point at a card, arrange it yourself."
              : edited!.follows || (!edited!.part && "Click anything on the card to move it or change its size.")}
          </span>
          {!(layout && arranging.follows) && (
            <ui.Button tone={layout ? "quiet" : undefined} onClick={() => arranging.onLayout(null)}>
              {layout ? "Start over" : "Arrange it yourself"}
            </ui.Button>
          )}
        </div>
      )}
    </div>
  );
}

const STATES: Array<[StateName, string]> = [
  ["normal", "Normal"],
  ["hover", "Hover"],
];

interface PreviewProps {
  kinds: CardKind[];
  state: StateName;
  onState(state: StateName): void;
  layouts: Record<CardKind, Layout | null>;
  /** On the tab of one kind, what lets the user arrange its card. */
  arranging?: Arranging;
  /** Only to see a look: all cards beside each other, and nothing to choose. */
  glance?: boolean;
}

/** The most played scenes or performers on their cards: one card to arrange, or some of each to see how they look. */
export function Preview({ kinds, state, onState, layouts, arranging, glance }: PreviewProps) {
  const [played, setPlayed] = React.useState<Ids | null>(null);
  // Kept while the panel is open, so another tab shows the same scenes and performers.
  const [chosen, setChosen] = React.useState<Ids>({ scene: [], performer: [] });
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    mostPlayed().then(
      ids => {
        setPlayed(ids);
        setChosen({ scene: sample("scene", ids.scene), performer: sample("performer", ids.performer) });
      },
      error => {
        console.error("DirtyUI could not read the most played", error);
        setFailed(true);
      },
    );
  }, []);
  const choose = (kind: CardKind, ids: number[]) => setChosen(current => ({ ...current, [kind]: ids }));
  const states = (
    <div className="btn-group dui-preview-states" role="group" aria-label="Show the cards">
      {STATES.map(([name, label]) => (
        <button
          key={name}
          type="button"
          className={"btn btn-secondary" + (state === name ? " active" : "")}
          aria-pressed={state === name}
          onClick={() => onState(name)}
        >
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div
      className={
        (glance ? "dui-preview dui-glance" : "dui-preview") +
        (hub.captureEnabled(window.location.search) ? " dui-preview-capture" : "")
      }
      role="group"
      aria-label="Preview"
    >
      {!arranging && states}
      {failed && <p className="dirty-ui-field-help">The preview did not load.</p>}
      {played &&
        kinds.map(kind =>
          chosen[kind].length ? (
            <PreviewCards
              key={kind}
              kind={kind}
              ids={
                !arranging
                  ? chosen[kind].slice(0, KINDS[kind].perRow)
                  : layouts[kind]
                    ? chosen[kind].slice(0, 1)
                    : chosen[kind]
              }
              onPick={id =>
                choose(kind, [id, ...chosen[kind].filter(other => other !== id)].slice(0, KINDS[kind].perRow * 2))
              }
              onShuffle={() => choose(kind, sample(kind, played[kind]))}
              state={state}
              layout={layouts[kind]}
              arranging={arranging}
              glance={glance}
            >
              {arranging && states}
            </PreviewCards>
          ) : (
            <p key={kind} className="dirty-ui-field-help">
              This library has no {KINDS[kind].list} yet.
            </p>
          ),
        )}
    </div>
  );
}
