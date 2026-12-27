// Stash's settings page knows only its own sections and opens Tasks for any other. The Dirty Plugins section therefore
// has the address of Interface, which stays loaded behind every section, and names the plugin whose settings it shows.
export const SETTINGS_PATH = "/settings";

export function sectionUrl(search: string) {
  const params = new URLSearchParams(search);
  params.set("tab", "interface");
  if (!params.has("plugin")) params.set("plugin", "dirtyPlugins");
  return SETTINGS_PATH + "?" + params;
}

export function sectionOpen({ pathname, search }: { pathname: string; search: string }) {
  return pathname === SETTINGS_PATH && new URLSearchParams(search).has("plugin");
}
