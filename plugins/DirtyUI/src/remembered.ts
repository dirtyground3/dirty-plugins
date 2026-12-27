/** What this browser showed last, so a page starts with it before the hub has read the stored settings. */
export function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Without storage the page only shows the defaults a moment longer.
  }
}
