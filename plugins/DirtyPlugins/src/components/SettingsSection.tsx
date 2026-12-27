import { captureUrl } from "../capture";
import { debugLog } from "../debug";
import { ensureComponents } from "../native";
import { PluginApi, React } from "../runtime";
import { sectionOpen, sectionUrl } from "../shared/settingsSection";
import { SettingsPage } from "./SettingsPage";

/** The part of Stash's settings page that is loaded behind every section and that plugins may add to. */
export const HOST_PANEL = "SettingsInterfacePanel";

/** An entry in the menu of Stash's settings and a pane beside its own: undefined at first, null without a place. */
function useSlots() {
  const [slots, setSlots] = React.useState<{ entry: Element; pane: Element } | null>();
  React.useLayoutEffect(() => {
    const plugins = document.getElementById("configuration-tabs-tab-plugins")?.closest(".nav-item");
    const panes = document.querySelector("#settings-container > .tab-content");
    if (!plugins || !panes) {
      setSlots(null);
      return undefined;
    }
    const entry = document.createElement("div");
    entry.className = "nav-item";
    plugins.after(entry);
    const pane = document.createElement("div");
    pane.className = "dirty-plugins-section";
    panes.append(pane);
    setSlots({ entry, pane });
    return () => {
      entry.remove();
      pane.remove();
    };
  }, []);
  return slots;
}

/** The Dirty Plugins section of Stash's settings: styles put its pane in the place of the one its address names. */
export function SettingsSection() {
  const { Link, useLocation } = PluginApi.libraries.ReactRouterDOM;
  const { createPortal } = PluginApi.ReactDOM;
  const location = useLocation();
  const open = sectionOpen(location);
  const slots = useSlots();
  const pane = slots?.pane;
  React.useEffect(() => {
    // On a phone the menu stands above the settings and would fill the screen.
    if (open && pane && window.matchMedia("(max-width: 575.98px)").matches) pane.scrollIntoView();
  }, [open, pane]);
  // Another link to the section, such as the one for another plugin, starts the page again.
  const page = open && <SettingsPage key={location.key} />;
  if (!slots) return <React.Fragment>{slots === null && page}</React.Fragment>;
  const url = captureUrl(sectionUrl(""));
  return (
    <React.Fragment>
      {createPortal(
        <Link
          className={"nav-link dirty-plugins-menu-link" + (open ? " active" : "")}
          role="tab"
          aria-selected={open}
          to={url}
          onClick={(event: MouseEvent) => {
            // The same address again would only discard a change that is about to be saved.
            if (window.location.pathname + window.location.search === url) event.preventDefault();
          }}
        >
          Dirty Plugins
        </Link>,
        slots.entry,
      )}
      {createPortal(page, slots.pane)}
    </React.Fragment>
  );
}

/** The address the settings had as a page of their own, which every link still uses, leads to the section. */
export function DirtyPluginsRoute() {
  const { Redirect, useLocation } = PluginApi.libraries.ReactRouterDOM;
  const { search } = useLocation();
  const [place, setPlace] = React.useState(PluginApi.components?.[HOST_PANEL] ? "section" : "");
  React.useEffect(() => {
    if (place) return undefined;
    let active = true;
    ensureComponents("Settings", [HOST_PANEL])
      .then(() => "section")
      .catch(error => {
        debugLog("dirtyPlugins", "Stash's settings take no section", { error: String(error) });
        return "page";
      })
      .then(found => {
        if (active) setPlace(found);
      });
    return () => {
      active = false;
    };
  }, [place]);
  if (place === "section") return <Redirect to={sectionUrl(search)} />;
  return place ? <SettingsPage /> : null;
}
