import type { ReactNode } from "react";
import { lazyComponent } from "../../DirtyPlugins/src/shared/lazy";
import { showMissingHub } from "../../DirtyPlugins/src/shared/missingHub";
import { sectionOpen } from "../../DirtyPlugins/src/shared/settingsSection";
import type { NativeProps, PanelProps } from "../../DirtyPlugins/src/types";
import { cardWidth } from "./cardWidth";
import { CardFacts, PERFORMER_FACTS, SCENE_FACTS, SCENE_YEAR } from "./components/CardFacts";
import { arrangeCard, cardOf } from "./components/CardParts";
import { PerformersInPlace } from "./components/CardPerformers";
import { RatingInPlace } from "./components/CardRating";
import { CardRow } from "./components/CardRow";
import { TagsInPlace } from "./components/CardTags";
import { Endless } from "./components/Endless";
import { FilterPlace } from "./components/FilterPlace";
import { FilterSections } from "./components/FilterSections";
import { MenuMore } from "./components/MenuMore";
import { MoreTools } from "./components/MoreTools";
import { withPageIcons } from "./components/PageIcon";
import { ThemeMenu } from "./components/ThemeMenu";
import { showDisplay, startDisplay, useDisplay } from "./display";
import { openList } from "./endless";
import { FILTERED_LISTS } from "./filters";
import { startGoingBack } from "./goingBack";
import { startHolding } from "./holding";
import { keepInView } from "./inView";
import { startKeys } from "./keys";
import { applyLastTheme } from "./lastTheme";
import { hub, PLUGIN_ID, PluginApi, React } from "./runtime";
import type { SettingsPanelProps } from "./SettingsPanel";
import { addTwoColours } from "./twoColours";

/** Puts something before or after one of Stash's own parts, which stays as Stash made it. */
function addTo(part: string, add: (props: NativeProps) => { before?: ReactNode; after?: ReactNode }) {
  PluginApi.patch.after(part, (...args) => {
    const result = args.pop() as ReactNode;
    const { before, after } = add(args[0] || {});
    return (
      <React.Fragment>
        {before}
        {result}
        {after}
      </React.Fragment>
    );
  });
}

/** Whether this is the card of a tag without a picture of its own, which Stash shows with the same icon for all. */
const isBareTag = ({ className, image }: NativeProps) =>
  /^tag-card\b/.test(className || "") && /[?&]default=true\b/.test(image?.props?.tag?.image_path || "");

/** The frame of a card: as wide as the chosen space leaves, and with its parts where the user put them. */
function useCard(props: NativeProps): NativeProps {
  const display = useDisplay();
  const wide = props.width ? { ...props, width: cardWidth(props.width, props.className || "", display) } : props;
  const looks = [
    ...(props.selected ? ["dui-selected"] : []),
    ...(cardOf(props)?.item.favorite ? ["dui-favorite-card"] : []),
    ...(isBareTag(props) ? ["dui-bare-tag"] : []),
  ];
  const sized = looks.length ? { ...wide, className: [props.className || "", ...looks].join(" ") } : wide;
  const card = cardOf(sized);
  return card && display[`${card.kind}Text`] === "own" ? arrangeCard(card) : sized;
}

/** "1-40 of 900" above a list counts every page that has been read into it. */
function useIndex(props: NativeProps): NativeProps {
  const list = useDisplay().filterEndless && openList({ total: props.totalItems });
  return list ? { ...props, currentPage: 1, itemsPerPage: list.read } : props;
}

/** Dirty Plugins use some lists for their filter alone and show something else in place of the items: no end to reach. */
const isFilterOnly = ({ extraCriteria }: NativeProps) =>
  Object.keys(extraCriteria || {}).some(key => key.startsWith("dirty"));

// DirtyUI only adds to Stash's own parts: never patch.instead, so a Stash update keeps its pages.
if (!hub) showMissingHub();
hub?.registerPlugin(PLUGIN_ID, () => {
  applyLastTheme();
  startDisplay();
  addTwoColours();
  startHolding();
  startGoingBack();
  startKeys();
  keepInView();
  PluginApi.patch.before("MainNavBar.UtilityItems", props => [
    {
      ...props,
      children: (
        <React.Fragment>
          <ThemeMenu />
          {withPageIcons(props.children)}
        </React.Fragment>
      ),
    },
  ]);
  PluginApi.patch.before("MainNavBar.MenuItems", props => [
    {
      ...props,
      children: (
        <React.Fragment>
          {withPageIcons(props.children)}
          <MenuMore />
        </React.Fragment>
      ),
    },
  ]);
  PluginApi.patch.before("GridCard", props => [useCard(props)]);
  addTo("SceneCard.Details", ({ scene }) => ({
    before: (
      <React.Fragment>
        <PerformersInPlace performers={scene?.performers} />
        <CardFacts item={scene} facts={SCENE_FACTS} kind="scene" />
        <CardFacts item={scene} facts={SCENE_YEAR} kind="scene" />
        <TagsInPlace item={scene} kind="scene" />
      </React.Fragment>
    ),
  }));
  addTo("PerformerCard.Details", ({ performer }) => ({
    after: (
      <React.Fragment>
        <CardFacts item={performer} facts={PERFORMER_FACTS} kind="performer" />
        <TagsInPlace item={performer} kind="performer" />
      </React.Fragment>
    ),
  }));
  addTo("SceneCard.Overlays", ({ scene }) => ({ after: <RatingInPlace item={scene} kind="scene" /> }));
  addTo("PerformerCard.Overlays", ({ performer }) => ({ after: <RatingInPlace item={performer} kind="performer" /> }));
  for (const [list, query] of Object.entries(FILTERED_LISTS)) {
    PluginApi.patch.after(`${list}CardGrid`, (...args) => (
      <CardRow kind={list.toLowerCase()} row={args.pop() as ReactNode} />
    ));
    PluginApi.patch.before(`Filtered${list}List.SidebarSections`, props => [
      { ...props, children: <FilterSections>{props.children}</FilterSections> },
    ]);
    addTo(`Filtered${list}List`, props => ({
      after: (
        <React.Fragment>
          {!isFilterOnly(props) && <Endless name={query} />}
          <FilterPlace />
          <MoreTools />
        </React.Fragment>
      ),
    }));
  }
  PluginApi.patch.before("PaginationIndex", props => [useIndex(props)]);

  // One panel, in the Dirty Plugins settings and on Stash's own Interface page.
  const Panel = lazyComponent<SettingsPanelProps>(
    () => import("./SettingsPanel").then(module => module.SettingsPanel),
    {
      loading: "Loading DirtyUI settings…",
      failed: "DirtyUI settings did not load",
    },
  );
  hub.registerSettingsPanel(PLUGIN_ID, (props: PanelProps) => <Panel {...props} onShow={showDisplay} />);
  /** Interface stays loaded behind the Dirty Plugins section, which shows the same panel. */
  function InterfaceSettings() {
    const location = PluginApi.libraries.ReactRouterDOM.useLocation();
    if (sectionOpen(location)) return null;
    return (
      <div className="setting-section dui-interface-settings">
        <Panel plugin={{ name: "DirtyUI" }} onShow={showDisplay} />
      </div>
    );
  }
  addTo("SettingsInterfacePanel", () => ({ before: <InterfaceSettings /> }));
});
