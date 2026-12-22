import { defaults } from "@generated/dirtyStats.settings";
import { coerceBoolean } from "../../DirtyPlugins/src/shared/values";
import { dashboardRoute } from "./routes";
import { PLUGIN_ID, React, api, hub } from "./runtime";

// The two settings every Stash page needs. The Stats pages read all of them in their own chunk.
let settings = { showInMenu: false, replaceStatsPage: false };
const listeners = new Set<() => void>();
let generation = 0;

/** The header button stays hidden until its setting is known; a failed read shows the default. */
export async function loadNavigationSettings() {
  const current = ++generation;
  const stored = await hub.getPluginSettings(PLUGIN_ID).catch(error => {
    console.warn("DirtyStats could not load its navigation settings", error);
    return {} as Record<string, unknown>;
  });
  if (current !== generation) return;
  settings = {
    showInMenu: coerceBoolean(stored?.showInMenu, defaults.showInMenu),
    replaceStatsPage: coerceBoolean(stored?.replaceStatsPage, defaults.replaceStatsPage),
  };
  listeners.forEach(listener => listener());
}

function useNavigationSettings() {
  const [value, setValue] = React.useState(settings);
  React.useEffect(() => {
    const update = () => setValue(settings);
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);
  return value;
}

/** Stash's /stats route comes before plugin routes and cannot be patched, so `replaceStatsPage` redirects from it. */
export function StatsPageRedirect(): null {
  const { replaceStatsPage } = useNavigationSettings();
  const { pathname } = api.libraries.ReactRouterDOM.useLocation();
  const history = api.libraries.ReactRouterDOM.useHistory();
  const redirect = replaceStatsPage && /^\/stats\/?$/.test(pathname);
  React.useLayoutEffect(() => {
    if (redirect) history.replace(hub.captureUrl(dashboardRoute));
  }, [redirect]);
  return null;
}

/** Header button to the dashboard. */
export function NavIcon() {
  if (!useNavigationSettings().showInMenu) return null;
  return (
    <hub.react.NavAction
      to={dashboardRoute}
      label="Open DirtyStats dashboard"
      className="dirty-stats-nav dirty-stats-nav-button"
      icon={<hub.react.NavIcon name="stats" />}
    />
  );
}
