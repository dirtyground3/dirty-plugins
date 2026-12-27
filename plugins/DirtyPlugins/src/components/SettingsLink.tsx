import * as hubSettings from "@generated/dirtyPlugins.settings";
import { onSettingsChanged } from "../shared/settingsChanged";
import { MANAGED_PLUGIN_IDS, ROUTE_PATH } from "../constants";
import { PluginApi, React } from "../runtime";
import { settingsRoute } from "../settings";
import { sectionOpen } from "../shared/settingsSection";
import { coerceBoolean } from "../shared/values";
import { getPluginSettings } from "../transport";
import type { NativeProps } from "../types";
import { NavAction, NavIcon } from "./Navigation";

/** Lit in the section of Stash's settings, where the button's own address leads. */
function SectionLink(props: NativeProps) {
  const { NavLink } = PluginApi.libraries.ReactRouterDOM;
  return (
    <NavLink
      {...props}
      isActive={(match: unknown, location: { pathname: string; search: string }) =>
        Boolean(match) || sectionOpen(location)
      }
    />
  );
}

/** Header button to the hub settings; appended after every plugin's button and hidden by `showSettingsInMenu`. */
export function SettingsNavLink() {
  const [visible, setVisible] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    function refresh() {
      getPluginSettings("dirtyPlugins")
        .then(stored => {
          if (active) setVisible(coerceBoolean(stored.showSettingsInMenu, hubSettings.defaults.showSettingsInMenu));
        })
        .catch(error => console.error("DirtyPlugins could not refresh navigation settings", error));
    }
    refresh();
    const stop = onSettingsChanged("dirtyPlugins", refresh);
    return () => {
      active = false;
      stop();
    };
  }, []);
  if (!visible) return null;
  return (
    <NavAction
      as={SectionLink}
      className="dirty-plugins-nav"
      to={ROUTE_PATH}
      label="Dirty Plugins settings"
      icon={<NavIcon name="hub" />}
    />
  );
}

export function SettingsLink(props: { pluginId: string }) {
  React.useEffect(() => {
    const frame = window.requestAnimationFrame(orderMainPluginSettingsGroups);
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <PluginApi.libraries.ReactRouterDOM.Link
      className="btn btn-primary dirty-ui-button dirty-plugins-settings-link"
      data-dirty-plugin-id={props.pluginId}
      to={settingsRoute(props.pluginId)}
    >
      Open Dirty Plugins settings
    </PluginApi.libraries.ReactRouterDOM.Link>
  );
}

export function orderMainPluginSettingsGroups() {
  let groups = MANAGED_PLUGIN_IDS.map(pluginId =>
    document.querySelector('[data-dirty-plugin-id="' + pluginId + '"]')?.closest(".setting-group"),
  ).filter((group): group is Element => Boolean(group));
  if (groups.length < 2) return;
  const parent = groups[0].parentElement;
  if (!parent) return;
  groups = groups.filter(group => group.parentElement === parent);
  if (groups.length < 2) return;
  const groupSet = new Set(groups);
  const firstGroup = Array.prototype.find.call(parent.children, (child: Element) => groupSet.has(child));
  if (!firstGroup) return;
  const marker = document.createComment("dirty-plugins-order");
  parent.insertBefore(marker, firstGroup);
  groups.forEach(group => parent.insertBefore(group, marker));
  parent.removeChild(marker);
}
