# DirtyMultiscreen: play with sound right after a refresh

Browsers do not let a page play sound until you click it or press a key. So
after a refresh, DirtyMultiscreen starts your screens muted and offers **Turn on
sound** for five seconds. Click it, or click or press a key anywhere on the page
later, and every screen gets its own sound and volume back.

A page cannot ask for this permission, but you can give it once in the browser.
Your screens then start with sound and the button no longer appears.

## Chrome

1. Open Stash and click the icon at the left end of the address bar.
2. Choose **Site settings**.
3. Set **Sound** to **Allow**. **Automatic**, the default, is not enough.
4. Refresh DirtyMultiscreen.

## Edge

1. Open Stash and click the icon at the left end of the address bar.
2. Choose **Permissions for this site**.
3. Set **Media autoplay** to **Allow**. The **Sound** permission does not help here.
   If Media autoplay is not listed, open `edge://settings/content/mediaAutoplay`
   and add Stash's address under **Allow**.
4. Refresh DirtyMultiscreen.

## Firefox

1. Open Stash and click the icon at the left end of the address bar.
2. Set **Autoplay** to **Allow Audio and Video**. If Autoplay is not listed, open
   **Settings → Privacy & Security → Permissions → Autoplay → Settings** and
   change Stash's address there.
3. Refresh DirtyMultiscreen.

## Safari on a Mac

1. Open Stash and choose **Safari → Settings for** (Stash's address) in the menu
   bar. Older versions say **Settings for This Website**.
2. Set **Auto-Play** to **Allow All Auto-Play**.
3. Refresh DirtyMultiscreen.

Phones and tablets often have no such setting. Tap **Turn on sound** there.

## Good to know

- The setting belongs to one address in one browser. If you open Stash at both
  `http://localhost:9999` and another address, set it for each.
- Screens you muted yourself stay muted.
- To start every screen without sound, turn on **Start muted** in the player's
  **Playback** menu. The button then does not appear either.
