import { showMissingHub } from "../../DirtyPlugins/src/shared/missingHub";
import { letCardsDrag } from "./components/Drops";
import { MultiscreenNavLink } from "./components/Navigation";
import { MultiscreenRoute } from "./components/Route";
import { CornerButtonsSetting, ScreenButtonsSetting } from "./components/ScreenButtonsSetting";
import { buttonSettings, CORNER_BUTTONS, SCREEN_BUTTONS } from "./domain/settings";
import { contexts, DirtyPlugins, PLUGIN_ID, PluginApi, React } from "./runtime";

function captureList(component: string, path: string, key: string) {
  PluginApi.patch.before(component, props => {
    if (window.location.pathname === path && props.filter && props.selectedIds instanceof Set)
      contexts.captureList(key, { filter: props.filter, selectedIds: props.selectedIds });
    return [props];
  });
}
function captureDetail(component: string, prefix: string, entity: "performer" | "studio" | "tag" | "group") {
  PluginApi.patch.before(component, props => {
    if (window.location.pathname.startsWith(prefix) && props[entity]?.id)
      contexts.captureDetail(entity + "-detail", props[entity].id);
    return [props];
  });
}

if (!DirtyPlugins) showMissingHub();
DirtyPlugins?.registerPlugin(PLUGIN_ID, () => {
  // Stash shows no page until every plugin script has run, so this hears every page's first announcement.
  document.addEventListener("stash-scenes:context", event => contexts.announce((event as CustomEvent).detail));
  // Before React, which listens inside the document.
  document.addEventListener("dragstart", letCardsDrag, true);
  PluginApi.register.route("/plugins/multiscreen", MultiscreenRoute);
  captureList("SceneMarkerList", "/scenes/markers", "marker-list");
  captureList("SceneList", "/scenes", "scene-list");
  captureList("PerformerList", "/performers", "performer-list");
  captureDetail("PerformerPage", "/performers/", "performer");
  captureList("StudioList", "/studios", "studio-list");
  captureDetail("StudioPage", "/studios/", "studio");
  captureList("TagList", "/tags", "tag-list");
  captureDetail("TagPage", "/tags/", "tag");
  captureList("GroupList", "/groups", "group-list");
  captureDetail("GroupPage", "/groups/", "group");
  PluginApi.patch.before("MainNavBar.UtilityItems", props => [
    {
      children: (
        <React.Fragment>
          {props.children}
          <MultiscreenNavLink />
        </React.Fragment>
      ),
    },
  ]);
  // An older hub without setting controls shows the buttons' settings as plain fields.
  DirtyPlugins.registerSettingControl?.(PLUGIN_ID, buttonSettings(SCREEN_BUTTONS), ScreenButtonsSetting);
  DirtyPlugins.registerSettingControl?.(PLUGIN_ID, buttonSettings(CORNER_BUTTONS), CornerButtonsSetting);
});
