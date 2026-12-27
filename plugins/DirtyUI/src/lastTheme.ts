import { hub } from "./runtime";

const KEY = "dirtyUITheme";

/** Shows this browser's last theme until the hub has read the stored one, so a page does not flash the default. */
export function applyLastTheme() {
  const remember = (key: string) => {
    try {
      localStorage.setItem(KEY, key);
    } catch {
      // Without storage the page only shows the default a moment longer.
    }
  };
  try {
    const last = localStorage.getItem(KEY);
    const { classList } = document.documentElement;
    if (last && !/\bdirty-ui-theme-/.test(classList.value))
      classList.add("dirty-ui-theme-" + hub.theme.normalizeKey(last));
  } catch {
    // The hub applies the stored theme.
  }
  void hub.theme.ready.then(remember);
  hub.theme.subscribe(remember);
}
