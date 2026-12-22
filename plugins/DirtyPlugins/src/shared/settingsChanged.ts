export const CONFIGURATION_CHANGED_EVENT = "dirty-plugins:configuration-changed";

/** Calls back after a save of this plugin's settings, in this tab or another; returns how to stop. */
export function onSettingsChanged(pluginId: string, listener: () => void): () => void {
  function changed(event: Event) {
    const changedId = (event as CustomEvent<{ pluginId?: string } | null>).detail?.pluginId;
    if (!changedId || changedId === pluginId) listener();
  }
  window.addEventListener(CONFIGURATION_CHANGED_EVENT, changed);
  return () => window.removeEventListener(CONFIGURATION_CHANGED_EVENT, changed);
}
