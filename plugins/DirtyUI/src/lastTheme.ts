import { remember, remembered } from "./remembered";
import { hub } from "./runtime";

const KEY = "dirtyUITheme";

/** Shows this browser's last theme until the hub has read the stored one, so a page does not flash the default. */
export function applyLastTheme() {
  const last = remembered(KEY);
  const { classList } = document.documentElement;
  if (last && !/\bdirty-ui-theme-/.test(classList.value))
    classList.add("dirty-ui-theme-" + hub.theme.normalizeKey(last));
  const keep = (key: string) => remember(KEY, key);
  void hub.theme.ready.then(keep);
  hub.theme.subscribe(keep);
}
