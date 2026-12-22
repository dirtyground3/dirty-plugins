import { lazyComponent } from "../../DirtyPlugins/src/shared/lazy";
import { showMissingHub } from "../../DirtyPlugins/src/shared/missingHub";
import { onSettingsChanged } from "../../DirtyPlugins/src/shared/settingsChanged";
import { loadNavigationSettings, NavIcon, StatsPageRedirect } from "./navigation";
import { route } from "./routes";
import { api, hub, PLUGIN_ID, React } from "./runtime";

// Every Stash page gets the header button and the /stats redirect; the pages and the charts load when one opens.
let pages: typeof import("./pages") | null = null;
const StatsRoute = lazyComponent(
  async () => {
    const [module, charts] = await Promise.all([import("./pages"), import("./echarts")]);
    if (!pages) module.start(charts);
    pages = module;
    return module.DirtyStatsRoute;
  },
  {
    loading: "Loading DirtyStats…",
    failed: "DirtyStats did not load",
    frame: state => <main className="dirty-stats-page">{state}</main>,
  },
);

if (!hub) showMissingHub();
hub?.registerPlugin(PLUGIN_ID, () => {
  api.register.route(route, StatsRoute);
  // The Stats route mounts Stash's native lists, so their items change only once it has loaded.
  api.patch.instead("PerformerList", (...args) => {
    const next = args.pop();
    return pages?.renderList("performers", args[0]) || next.apply(null, args);
  });
  api.patch.instead("SceneList", (...args) => {
    const next = args.pop();
    return pages?.renderList("scenes", args[0]) || next.apply(null, args);
  });
  api.patch.before("App", props => [
    {
      children: (
        <React.Fragment>
          <StatsPageRedirect />
          {props.children}
        </React.Fragment>
      ),
    },
  ]);
  api.patch.before("MainNavBar.UtilityItems", props => [
    {
      children: (
        <React.Fragment>
          {props.children}
          <NavIcon />
        </React.Fragment>
      ),
    },
  ]);
  onSettingsChanged(PLUGIN_ID, () => void loadNavigationSettings());
  void loadNavigationSettings();
});
