import type { KeyboardEvent, ReactNode } from "react";
import { disabledWhen, labels, limits, options, sections } from "@generated/dirtyUI.settings";
import type { PanelProps } from "../../DirtyPlugins/src/types";
import { FilterPreview } from "./components/FilterPreview";
import { Looks } from "./components/Looks";
import { MenuEntries } from "./components/MenuEntries";
import { PartEditor } from "./components/PartEditor";
import { Preview } from "./components/Preview";
import { readSections, readTools } from "./filters";
import { AREAS, writeLayout, type CardKind, type Layout } from "./layout";
import { readMenu, shownIn, type MenuEntry } from "./menu";
import { turnOn, usePluginButtons, type PluginButton } from "./pluginButtons";
import { CRITERION, CRITERION_MARK } from "./rating";
import { remember, remembered } from "./remembered";
import { hub, PLUGIN_ID, PluginApi, React, ui } from "./runtime";
import { displayFrom, usesBox, type Display, type DisplayName } from "./settings";
import {
  cardStates,
  COUNTS,
  countNames,
  isOnCard,
  isSeen,
  partOf,
  sizeOf,
  switchPart,
  withHover,
  withoutPart,
  type StateName,
} from "./states";
import { useTheme } from "./theme";

export interface SettingsPanelProps extends Pick<PanelProps, "onDirtyChange"> {
  plugin: Partial<PanelProps["plugin"]>;
  /** Shows the values on the open page at once; the entry bundle owns what is shown. */
  onShow(values: Display): void;
}

// A setting's name starts with its tab.
const TABS = [
  ["card", "All cards"],
  ["scene", "Scene card"],
  ["performer", "Performer card"],
  ["menu", "Menu bar"],
  ["filter", "Filters"],
  ["page", "Pages"],
] as const;
type Tab = (typeof TABS)[number][0];
/** Whether this browser had the single settings open. */
const FINE = "dirtyUIFineTune";
const choices: Partial<Record<string, Array<{ value: string | number; label: string }>>> = options;
const ranges: Partial<Record<string, { min: number; max: number; step: number }>> = limits;
const needs: Partial<Record<string, { setting: string; value: unknown }>> = disabledWhen;

const RATING_FIELDS: Record<CardKind, Array<[string, string]>> = {
  scene: [
    ["rating", "Rating"],
    ["o", "O count"],
    ["plays", "Plays"],
  ],
  performer: [
    ["rating", "Rating"],
    ["o", "O count"],
    ["scenes", "Scenes"],
  ],
};
/** What can be chosen about a part of an arranged card, which then stands beside its place and size. */
const PART_CHOICES: Partial<Record<string, DisplayName>> = {
  sceneTitle: "sceneTitleLines",
  sceneDescription: "sceneDescriptionLines",
  scenePerformers: "scenePerformerStyle",
  sceneRating: "sceneRatingField",
  sceneDate: "sceneDate",
  performerRating: "performerRatingField",
  performerBirthdate: "performerBirthdate",
};
const CRITERIA = `query DirtyUICriteria($tags: TagFilterType) {
  findTags(tag_filter: $tags, filter: { per_page: -1 }) { tags { name scene_count performer_count } }
}`;
interface CriterionTag {
  name: string;
  scene_count: number;
  performer_count: number;
}

/** What a rating can show: Stash's fields, and the Advanced Rating criteria this library uses. */
function useRatingFields() {
  const [fields, setFields] = React.useState(RATING_FIELDS);
  React.useEffect(() => {
    const tags = { name: { value: CRITERION_MARK.trim(), modifier: "INCLUDES" } };
    hub.graphql<{ findTags: { tags: CriterionTag[] } }>(CRITERIA, { tags }).then(
      ({ findTags }) => {
        const add = (kind: CardKind, count: "scene_count" | "performer_count") => {
          const used = findTags.tags.filter(tag => tag[count] > 0 && tag.name.includes(CRITERION_MARK));
          const names = new Set(used.map(tag => tag.name.split(CRITERION_MARK)[0]));
          return [
            ...RATING_FIELDS[kind],
            ...[...names].sort().map((name): [string, string] => [CRITERION + name, name]),
          ];
        };
        setFields({ scene: add("scene", "scene_count"), performer: add("performer", "performer_count") });
      },
      error => console.error("DirtyUI could not read the rating criteria", error),
    );
  }, []);
  return fields;
}

function TabList({ active, onSelect }: { active: Tab; onSelect(tab: Tab): void }) {
  function onKeyDown(event: KeyboardEvent, index: number) {
    const offset = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!offset) return;
    event.preventDefault();
    const [next] = TABS[(index + offset + TABS.length) % TABS.length];
    onSelect(next);
    document.getElementById("dui-settings-tab-" + next)?.focus();
  }
  return (
    <div aria-label="DirtyUI settings" className="nav nav-tabs dirty-plugins-tabs" role="tablist">
      {TABS.map(([id, label], index) => (
        <button
          aria-controls="dui-settings-panel"
          aria-selected={id === active}
          className={"nav-link dirty-plugins-tab" + (id === active ? " active" : "")}
          id={"dui-settings-tab-" + id}
          key={id}
          onClick={() => onSelect(id)}
          onKeyDown={event => onKeyDown(event, index)}
          role="tab"
          tabIndex={id === active ? 0 : -1}
          type="button"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Every DirtyUI choice, saved as it is made and shown on the page and the preview at once. */
export function SettingsPanel({ plugin, onShow, onDirtyChange }: SettingsPanelProps) {
  const { Link } = PluginApi.libraries.ReactRouterDOM;
  const [tab, setTab] = React.useState<Tab>("scene");
  const [fine, setFine] = React.useState(() => remembered(FINE) === "open");
  const [phone, setPhone] = React.useState(false);
  const [state, setState] = React.useState<StateName>("normal");
  const [adding, setAdding] = React.useState(false);
  const [clicked, setClicked] = React.useState("");
  const { draft, setDraft, dirty, ready, status, error, reload, retry } = ui.useSettingsDraft<
    Display,
    unknown,
    Display,
    unknown
  >({
    initialValue: displayFrom(null),
    load: () => hub.getPluginSettings(PLUGIN_ID),
    normalize: displayFrom,
    validate: () => "",
    comparable: JSON.stringify,
    serialize: value => value,
    save: value => hub.configurePlugin(PLUGIN_ID, value),
    // Every edit is one finished choice; the short wait only joins quick clicks into one save.
    delay: 150,
    onDirtyChange: dirty => onDirtyChange?.(PLUGIN_ID, dirty),
  });
  function change(values: Display) {
    setDraft(values);
    onShow(values);
    if (status.state === "error") retry();
  }
  const set = (name: DisplayName, value: Display[DisplayName]) => change({ ...draft, [name]: value });
  const ratingFields = useRatingFields();
  const theme = useTheme();
  const buttons = usePluginButtons();
  const intl = PluginApi.libraries.Intl.useIntl();
  /** The entries of the bar that this pair of settings hides and orders. */
  const entries: Partial<Record<string, () => MenuEntry[][]>> = {
    menuHidden: () => Object.values(readMenu()),
    menuPhoneHidden: () => Object.values(readMenu()),
    filterToolHidden: () => [readTools()],
    filterSectionHidden: () => [readSections(id => intl.formatMessage({ id }))],
  };
  const statesOf = (kind: CardKind) => (draft[`${kind}Text`] === "own" ? cardStates(kind, draft) : null);
  const layoutOf = (kind: CardKind) => statesOf(kind)?.[state].layout || null;
  // The card of this tab, once it is arranged: then each of its states has its own parts.
  const kind = tab === "scene" || tab === "performer" ? tab : null;
  const states = kind && statesOf(kind);
  const hovering = Boolean(states) && state === "hover";
  function followsOf(kind: CardKind) {
    if (draft[`${kind}HoverLayout`]) return "";
    return kind === "scene" && draft.sceneVideo && draft.scenePreview === "clean"
      ? "Only the video plays here until you show something on it."
      : "The same as Normal until you change something here.";
  }
  const isShownNow = (name: DisplayName) =>
    hovering ? isSeen(kind!, states!.hover, name) : draft[name] !== false && draft[name] !== "none";
  const isPartShown = (part: string) =>
    Boolean(states && isOnCard(kind!, states[state], part) && (!part.endsWith("Select") || usesBox(draft)));
  // What was clicked on the card, as long as the card shows it.
  const part = isPartShown(clicked) ? clicked : "";
  function toggle(name: DisplayName) {
    // What is new on the card is the next thing to find a place for.
    setClicked(kind && !isShownNow(name) ? partOf(kind, name) : "");
    if (!hovering) return set(name, !draft[name]);
    change(withHover(kind!, draft, hover => switchPart(kind!, hover, name, states!.normal.layout)));
  }
  function hide(kind: CardKind, part: string) {
    if (hovering) return change(withHover(kind, draft, hover => withoutPart(kind, hover, part)));
    const names = part.endsWith("Counts") ? countNames(kind) : [part as DisplayName];
    change({ ...draft, ...Object.fromEntries(names.map(name => [name, choices[name] ? "none" : false])) });
  }
  function arrange(kind: CardKind, layout: Layout | null) {
    const own = draft[`${kind}Text`] === "own";
    const question =
      state === "hover" ? "Let this follow Normal again?" : "Put everything back to where it was at first?";
    if (own && !layout && !window.confirm(question)) return;
    if (own && state === "hover") {
      if (!layout) return change({ ...draft, [`${kind}HoverLayout`]: "" });
      return change(withHover(kind, draft, hover => ({ ...hover, layout })));
    }
    // Without an arrangement on the card, the last one comes back.
    const stored = layout ? writeLayout(layout) : (own ? displayFrom(null) : draft)[`${kind}Layout`];
    // On the picture a description waits for the pointer; in an arrangement it would cover the picture.
    const sceneDescription = draft.sceneDescription && !(kind === "scene" && draft.sceneText === "picture");
    change({ ...draft, sceneDescription, [`${kind}Text`]: "own", [`${kind}Layout`]: stored });
  }

  function isShown([first]: DisplayName[]) {
    if (!first.startsWith(tab)) return false;
    if (tab !== "menu") return true;
    if (first === "menuPhone" || first === "menuPhoneFilters") return phone;
    return first.startsWith("menuPhone") === phone && (!phone || draft.menuPhone);
  }
  /** The phones' menu starts as the computer's. */
  function togglePhone() {
    const own = !draft.menuPhone;
    const first = own && !draft.menuPhoneHidden && !draft.menuPhoneOrder;
    const copy = first && { menuPhoneHidden: draft.menuHidden, menuPhoneOrder: draft.menuOrder };
    change({ ...draft, ...copy, menuPhone: own });
  }

  function showButton(button: PluginButton) {
    void turnOn(button);
    change({ ...draft, ...shownIn(phone, button.selector, draft) });
  }

  /** Whether the cards that a setting is for stand in columns. */
  const inColumns = (name: DisplayName) =>
    draft[name.startsWith("scene") ? "sceneView" : "performerView"] === "masonry";
  function optionsOf(name: DisplayName) {
    const upTo = (label: string) => (/^\d/.test(label) ? "Up to " + label : label);
    if (name.endsWith("Columns") && inColumns(name))
      return choices[name]!.map(({ value, label }) => ({ value, label: upTo(label) }));
    if (choices[name]) return choices[name];
    const fields = ratingFields[name.startsWith("scene") ? "scene" : "performer"];
    const value = String(draft[name]);
    // A chosen criterion stays listed while the library does not use it.
    const listed = fields.some(([field]) => field === value)
      ? fields
      : [...fields, [value, value.replace(CRITERION, "")]];
    return listed.map(([value, label]) => ({ value, label }));
  }
  const select = (name: DisplayName, className: string): ReactNode => (
    <select
      key={name}
      className={className}
      aria-label={labels[name]}
      data-value={draft[name]}
      value={String(draft[name])}
      onChange={event => set(name, typeof draft[name] === "number" ? Number(event.target.value) : event.target.value)}
    >
      {optionsOf(name).map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
  function hints(name: DisplayName) {
    if (name === "cardSelected" && !usesBox(draft)) return "Hold a card to select it, then click others.";
    if (name.endsWith("View") && inColumns(name)) return "Every picture keeps its own shape.";
    if (name.endsWith("Columns") && inColumns(name)) return "Fewer where the pictures would get too small.";
    if (name === "sceneFit" && inColumns(name)) return "Only for the video that plays over the picture.";
    if (name.endsWith("Columns") && draft[name] !== "stash") return "On lists. A narrow window shows fewer.";
    if (name === "performerShapeHeight") return "Compared with the width.";
    if (name === "menuFilters" && draft.menuFilters === "menu") return "On list pages, as long as it fits.";
    if (name === "menuPhoneFilters" && draft.menuPhoneFilters === "menu")
      return "On list pages. Swipe the bar sideways to see all of it.";
    return null;
  }

  function look(name: DisplayName): ReactNode {
    const value = draft[name];
    const need = needs[name];
    const disabled = need && draft[need.setting as DisplayName] === need.value;
    const unit = /Gap|Width/.test(name) ? " px" : "%";
    if (name === "cardOwnLook" || (name === "cardTitleCustom" && draft.cardTitleColor !== "custom")) return null;
    // In columns the pictures have their own shape, and only their corners are left to choose.
    if (inColumns(name) && /Shape(Height)?$/.test(name)) return null;
    if (inColumns(name) && name === "sceneFit" && !draft.sceneVideo) return null;
    if (!inColumns(name) && /^performerShape./.test(name) && draft.performerShape !== "custom") return null;
    // The filter bar needs the room beside the pages.
    if (name === "menuAlign" && draft.menuFilters === "menu") return null;
    // The hover state says what is written over the video.
    if (name === "scenePreview" && draft.sceneText === "own" && draft.sceneHoverLayout) return null;
    return (
      <ui.Field
        key={name}
        id={"dui-setting-" + name}
        label={labels[name] + (ranges[name] && !disabled ? ": " + value + unit : "")}
        help={hints(name)}
      >
        {ranges[name] ? (
          <input
            className="dui-slider"
            type="range"
            {...ranges[name]}
            aria-valuetext={value + unit}
            disabled={disabled}
            value={Number(value)}
            onChange={event => set(name, Number(event.target.value))}
          />
        ) : name === "cardTitleCustom" ? (
          <input
            className="form-control dui-color"
            type="color"
            value={String(value)}
            onChange={event => set(name, event.target.value)}
          />
        ) : (
          select(name, "form-control dirty-ui-select")
        )}
      </ui.Field>
    );
  }
  /** A text to show or hide; a date can also show only its year. */
  const chip = (name: DisplayName) =>
    choices[name] && !hovering ? (
      select(name, "dui-chip")
    ) : (
      <button
        type="button"
        key={name}
        className="dui-chip"
        aria-pressed={isShownNow(name)}
        onClick={() => toggle(name)}
      >
        {labels[name]}
      </button>
    );

  /** What of these can be switched on and off now: in the hover state, all that has a place of its own. */
  const switches = (names: DisplayName[]) =>
    names.filter(name => {
      if (name.endsWith("Select") && !usesBox(draft)) return false;
      if (name === "filterLazy" && !draft.filterEndless) return false;
      return !hovering || name in COUNTS[kind!] || AREAS.some(area => states!.normal.layout[area].includes(name));
    });
  /** What an arranged card lets choose about one part stands beside that part. */
  const isLook = (name: DisplayName) =>
    !name.endsWith("Layout") && !(states && Object.values(PART_CHOICES).includes(name));
  const hasSwitches = (names: DisplayName[]) => names.some(name => typeof draft[name] === "boolean");
  const shownSections = sections.filter(section => isShown(section.settings as DisplayName[]));
  /** What a card shows, in one list; the rest is there once the user wants to add something. */
  const onCard = () => {
    const groups = shownSections
      .map(({ title, settings }) => ({ title, names: switches(settings as DisplayName[]) }))
      .filter(({ names }) => hasSwitches(names));
    const more = (
      <button type="button" className="dui-chip dui-chip-more" onClick={() => setAdding(!adding)}>
        {adding ? "Done" : "Add…"}
      </button>
    );
    return (
      <ui.SettingsSection title={"On the card" + (hovering ? " · Hover" : "")}>
        {adding ? (
          <React.Fragment>
            {groups.map(({ title, names }) => (
              <React.Fragment key={title}>
                <div className="dui-chips-title">{title}</div>
                <div className="dui-chips">{names.map(chip)}</div>
              </React.Fragment>
            ))}
            <div className="dui-chips">{more}</div>
          </React.Fragment>
        ) : (
          <div className="dui-chips dui-chips-shown">
            {groups.flatMap(({ names }) => names.filter(isShownNow)).map(chip)}
            {more}
          </div>
        )}
      </ui.SettingsSection>
    );
  };

  const kinds: CardKind[] | null = tab === "card" ? ["scene", "performer"] : kind && [kind];
  const layouts = { scene: layoutOf("scene"), performer: layoutOf("performer") };
  function openFine() {
    remember(FINE, fine ? "" : "open");
    setFine(!fine);
  }
  const Icon = PluginApi.libraries.ReactFontAwesome?.FontAwesomeIcon;
  const arrow = PluginApi.libraries.FontAwesomeSolid?.faChevronDown;
  const defaults = displayFrom(null);
  const atDefaults = JSON.stringify(draft) === JSON.stringify(defaults);
  const footer = ready && (
    <div className="card-footer dirty-plugins-card-footer">
      <ui.SaveStatus
        className="dirty-plugins-save-status"
        state={error ? "error" : dirty ? "saving" : "saved"}
        message={error || (dirty ? "Saving automatically…" : "Saved automatically.")}
      />
      {error && <ui.Button onClick={retry}>Retry</ui.Button>}
      <ui.Button
        disabled={atDefaults}
        onClick={() => {
          if (window.confirm("Reset every DirtyUI setting to its default value?")) change(defaults);
        }}
      >
        Reset to defaults
      </ui.Button>
    </div>
  );
  /** Every single choice, a tab for each part of Stash. */
  const settings = () => (
    <React.Fragment>
      <TabList
        active={tab}
        onSelect={next => {
          setTab(next);
          setAdding(false);
          setClicked("");
        }}
      />
      {tab === "menu" && (
        <div className="btn-group dui-devices" role="group" aria-label="Menu for">
          {["Computer", "Phone"].map((device, index) => (
            <button
              key={device}
              type="button"
              className={"btn btn-secondary" + (phone === Boolean(index) ? " active" : "")}
              aria-pressed={phone === Boolean(index)}
              onClick={() => setPhone(Boolean(index))}
            >
              {device}
            </button>
          ))}
        </div>
      )}
      <div
        aria-labelledby={"dui-settings-tab-" + tab}
        className={"dui-settings-panel" + (kinds ? " dui-settings-beside" : "")}
        id="dui-settings-panel"
        role="tabpanel"
      >
        {tab === "filter" && <FilterPreview />}
        <div className="dui-settings-sections">
          {shownSections
            .filter(section => !kind || !hasSwitches(section.settings as DisplayName[]))
            .map(section => {
              const names = section.settings as DisplayName[];
              return (
                <ui.SettingsSection key={section.title} title={section.title}>
                  {names[0] === "menuPhone" ? (
                    <React.Fragment>
                      <div className="dui-chips">
                        <button
                          type="button"
                          className="dui-chip"
                          aria-pressed={!draft.menuPhone}
                          onClick={togglePhone}
                        >
                          Same look and entries as on a computer
                        </button>
                      </div>
                      <p className="dirty-ui-field-help">For phones and any window narrower than 1200 pixels.</p>
                    </React.Fragment>
                  ) : entries[names[0]] ? (
                    <MenuEntries
                      key={names[0]}
                      read={entries[names[0]]!}
                      look={names[0].startsWith("menu") ? theme + draft.menuIcons : undefined}
                      hidden={String(draft[names[0]])}
                      order={String(draft[names[1]])}
                      onHide={value => set(names[0], value)}
                      onOrder={value => set(names[1], value)}
                      buttons={names[0].startsWith("menu") ? buttons : undefined}
                      onTurnOn={showButton}
                    />
                  ) : hasSwitches(names) ? (
                    <React.Fragment>
                      <div className="dui-chips">{switches(names).map(chip)}</div>
                      {names[0] === "filterEndless" && draft.filterEndless && (
                        <p className="dirty-ui-field-help">
                          Lazy loading keeps long lists fast: only the cards near the window are built.
                        </p>
                      )}
                    </React.Fragment>
                  ) : (
                    <div className="dui-choices">{names.filter(isLook).map(look)}</div>
                  )}
                </ui.SettingsSection>
              );
            })}
          {kind && onCard()}
        </div>
        {tab === "menu" && phone && !draft.menuPhone ? null : tab === "menu" ? (
          <p className="dirty-ui-field-help">
            Click an entry to hide it, drag it to move it. Pages you turned off in Stash's own{" "}
            <Link to="/settings?tab=interface">Menu items</Link> are not listed.
          </p>
        ) : tab === "filter" ? (
          <p className="dirty-ui-field-help">
            These are the bar above every list and the filters beside it. Click an entry to hide it, drag it to move it.
          </p>
        ) : tab === "page" ? (
          <p className="dirty-ui-field-help">
            With the second choice DirtyUI only arranges cards and bars, and another theme plugin can colour them.
          </p>
        ) : (
          <Preview
            kinds={kinds!}
            state={state}
            onState={setState}
            layouts={layouts}
            arranging={
              kind
                ? {
                    part,
                    enlarged: Boolean(states && states[state].layout.sizes[part]! > 100),
                    editor: tight => (
                      <PartEditor
                        tight={tight}
                        part={part}
                        layout={states![state].layout}
                        sizeAtRest={
                          hovering && isOnCard(kind, states!.normal, part)
                            ? sizeOf(states!.normal.layout, part)
                            : undefined
                        }
                        isShown={isPartShown}
                        onLayout={layout => arrange(kind, layout)}
                        onHide={() => hide(kind, part)}
                      >
                        {PART_CHOICES[part] && look(PART_CHOICES[part]!)}
                      </PartEditor>
                    ),
                    onPart: setClicked,
                    onLayout: layout => arrange(kind, layout),
                    follows: hovering ? followsOf(kind) : "",
                    counts: isPartShown(kind + "Counts"),
                  }
                : undefined
            }
          />
        )}
      </div>
    </React.Fragment>
  );
  return (
    <ui.SettingsCard plugin={plugin} footer={footer} className="dui-settings">
      {!ready ? (
        <ui.StateView
          title={error ? "DirtyUI settings did not load" : "Loading DirtyUI settings…"}
          detail={error}
          actions={error && <ui.Button onClick={() => void reload()}>Retry</ui.Button>}
        />
      ) : (
        <React.Fragment>
          <Looks display={draft} onPick={change} />
          <button type="button" className="dui-fine-tune" aria-expanded={fine} onClick={openFine}>
            Fine-tune
            {Icon && arrow ? <Icon icon={arrow} /> : null}
          </button>
          {fine ? (
            settings()
          ) : (
            <Preview glance kinds={["scene", "performer"]} state={state} onState={setState} layouts={layouts} />
          )}
        </React.Fragment>
      )}
    </ui.SettingsCard>
  );
}
