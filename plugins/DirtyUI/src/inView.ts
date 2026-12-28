import { PluginApi } from "./runtime";

/**
 * Labels and small windows open on the other side of their button where the window has no room for them, as menus do.
 * Bootstrap, which shows all of them for Stash and its plugins, can do that, but does not unless it is told to.
 */
export function keepInView() {
  const { Overlay, OverlayTrigger } = PluginApi.libraries.Bootstrap;
  for (const part of [Overlay, OverlayTrigger]) part.defaultProps = { ...part.defaultProps, flip: true };
}
