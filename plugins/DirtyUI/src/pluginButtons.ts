import { onSettingsChanged } from "../../DirtyPlugins/src/shared/settingsChanged";
import { coerceBoolean } from "../../DirtyPlugins/src/shared/values";
import type { NavIconName } from "../../DirtyPlugins/src/components/NavIcon";
import { hub, React } from "./runtime";

const HUB_ID = "dirtyPlugins";

/** The buttons the Dirty plugins have in the menu bar, and the switch in that plugin's settings for each. */
const BUTTONS: Array<{ plugin: string; setting: string; to: string; name: string; icon: NavIconName }> = [
  {
    plugin: "multiscreen",
    setting: "showInMenu",
    to: "/plugins/multiscreen",
    name: "DirtyMultiscreen",
    icon: "multiscreen",
  },
  {
    plugin: "dirtyRank",
    setting: "showBattlesInMenu",
    to: "/plugins/dirty-rank",
    name: "DirtyRank performer battles",
    icon: "battles",
  },
  {
    plugin: "dirtyRank",
    setting: "showLeaderboardsInMenu",
    to: "/plugins/dirty-rank-leaderboards",
    name: "DirtyRank leaderboards",
    icon: "leaderboards",
  },
  {
    plugin: "dirtyStats",
    setting: "showInMenu",
    to: "/plugins/dirty-stats/dashboard",
    name: "Open DirtyStats dashboard",
    icon: "stats",
  },
  {
    plugin: HUB_ID,
    setting: "showSettingsInMenu",
    to: "/plugins/dirty-plugins",
    name: "Dirty Plugins settings",
    icon: "hub",
  },
];

export interface PluginButton {
  plugin: string;
  setting: string;
  /** The entry of the menu bar that this button is. */
  selector: string;
  name: string;
  icon: NavIconName;
  /** Whether its plugin puts it in the bar. */
  on: boolean;
}

/** The buttons of the Dirty plugins that run in this Stash. */
async function readButtons(): Promise<PluginButton[]> {
  const { plugins } = await hub.graphql<{ plugins: Array<{ id: string; enabled: boolean }> }>("{plugins{id enabled}}");
  const running = new Set(plugins.filter(plugin => plugin.enabled).map(plugin => plugin.id));
  // Nav Hub moves the buttons into a menu of its own, whose entry in the bar is the one to hide.
  if (window.NavHub && coerceBoolean((await hub.getPluginSettings(HUB_ID)).useNavHub, false)) return [];
  return Promise.all(
    BUTTONS.filter(({ plugin }) => running.has(plugin)).map(async ({ to, ...button }) => ({
      ...button,
      selector: `[href=${JSON.stringify(hub.captureUrl(to))}]`,
      on: coerceBoolean((await hub.getPluginSettings(button.plugin))[button.setting], true),
    })),
  );
}

/** Follows the plugins' own switches; empty until they are known. */
export function usePluginButtons(): PluginButton[] {
  const [buttons, setButtons] = React.useState<PluginButton[]>([]);
  React.useEffect(() => {
    let active = true;
    const refresh = () =>
      void readButtons().then(
        found => active && setButtons(found),
        error => console.error("DirtyUI could not read the buttons of the Dirty plugins", error),
      );
    refresh();
    const stops = [...new Set(BUTTONS.map(({ plugin }) => plugin))].map(plugin => onSettingsChanged(plugin, refresh));
    return () => {
      active = false;
      stops.forEach(stop => stop());
    };
  }, []);
  return buttons;
}

/** Turns on the plugin's own switch, keeping its other settings; the plugin then puts its button in the bar. */
export async function turnOn({ plugin, setting, name }: PluginButton) {
  try {
    const stored = await hub.getPluginSettings(plugin);
    await hub.configurePlugin(plugin, { ...stored, [setting]: true });
    hub.notifyConfigurationChanged(plugin);
  } catch (error) {
    console.error("DirtyUI could not turn on a button", error);
    hub.ui.notify(`${name} could not be shown. Try again.`, { tone: "error" });
  }
}
