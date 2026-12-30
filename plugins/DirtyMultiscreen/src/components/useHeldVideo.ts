import { React } from "../runtime";
import type { Item, ScreenVideo } from "../types";

/**
 * Follows the loading of a screen's video. `next` is the video the screen is on, and `loading` lasts until it can play,
 * for `seconds` at most, so a video that cannot start never holds the screen. With `hold`, the video before it stays on
 * show meanwhile, as `held`; without, `next` replaces it at once. `played` is the last video that could play, or the
 * first one while it loads. Every change is a load of its own, so going back starts that video again.
 */
export function useHeldVideo(item: Item | undefined, replay: number, hold: boolean, seconds: number) {
  const next = React.useRef<ScreenVideo | null>(null);
  const shown = React.useRef<ScreenVideo | null>(null);
  const loaded = React.useRef<ScreenVideo | null>(null);
  const count = React.useRef(0);
  const [, refresh] = React.useState(0);
  if (!item) next.current = loaded.current = null;
  else if (next.current?.item.id !== item.id || next.current.replay !== replay)
    next.current = { id: ++count.current, item, replay };
  else next.current.item = item;
  if (!hold || !shown.current || !next.current) shown.current = next.current;
  const show = React.useCallback((id: number) => {
    if (next.current?.id !== id || loaded.current === next.current) return;
    loaded.current = shown.current = next.current;
    refresh(value => value + 1);
  }, []);
  const held = shown.current === next.current ? null : shown.current;
  const loading = loaded.current === next.current ? undefined : next.current?.id;
  React.useEffect(() => {
    if (loading === undefined) return undefined;
    const timer = window.setTimeout(() => show(loading), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [loading, show, seconds]);
  const played = next.current && (loaded.current ?? shown.current);
  return { next: next.current, held, played, loading: loading !== undefined, show };
}
