import { options } from "@generated/dirtyPlugins.settings";
import { hub, PluginApi, React, ui } from "../runtime";

const HUB_ID = "dirtyPlugins";

/** Saves the suite theme, keeping the hub's other settings; the hub applies it to every open page part. */
async function chooseTheme(visualTheme: string) {
  try {
    const stored = await hub.getPluginSettings(HUB_ID);
    await hub.configurePlugin(HUB_ID, { ...stored, visualTheme });
    hub.notifyConfigurationChanged(HUB_ID);
  } catch (error) {
    console.error("DirtyUI could not save the theme", error);
    hub.ui.notify("The theme could not be saved. Try again.", { tone: "error" });
  }
}

/** Header button that switches the theme from any page. */
export function ThemeMenu() {
  const [current, setCurrent] = React.useState(hub.theme.currentKey);
  React.useEffect(() => hub.theme.subscribe(setCurrent), []);
  const Icon = PluginApi.libraries.ReactFontAwesome?.FontAwesomeIcon;
  const palette = PluginApi.libraries.FontAwesomeSolid?.faPalette;
  return (
    <ui.ActionMenu
      className="dui-theme-menu nav-utility"
      id="dui-theme-menu"
      ariaLabel="Theme"
      label={Icon && palette ? <Icon icon={palette} /> : "Theme"}
      items={options.visualTheme.map(option => ({
        key: option.value,
        label: (
          <span className="dui-theme-option" aria-current={option.value === current || undefined}>
            {option.label}
          </span>
        ),
        onSelect: () => void chooseTheme(option.value),
      }))}
    />
  );
}
