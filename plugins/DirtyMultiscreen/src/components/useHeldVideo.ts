import { React } from "../runtime";
import type { Item, ScreenVideo } from "../types";

/**
 * Keeps the video on show until the one after it can play. `next` is the video the screen is on, and `held` the one
 * still shown while `next` loads behind it, for `seconds` at most, so a video that cannot start never holds the screen.
 * With 0 seconds the next video replaces it at once. Every change is a load of its own, so going back starts that video again.
 */
export function useHeldVideo(item: Item | undefined, replay: number, seconds: number) {
  const next = React.useRef<ScreenVideo | null>(null);
  const shown = React.useRef<ScreenVideo | null>(null);
  const count = React.useRef(0);
  const [, refresh] = React.useState(0);
  if (!item) next.current = null;
  else if (next.current?.item.id !== item.id || next.current.replay !== replay)
    next.current = { id: ++count.current, item, replay };
  else next.current.item = item;
  if (!seconds || !shown.current || !next.current) shown.current = next.current;
  const show = React.useCallback((id: number) => {
    if (next.current?.id !== id || shown.current === next.current) return;
    shown.current = next.current;
    refresh(value => value + 1);
  }, []);
  const held = shown.current === next.current ? null : shown.current;
  const waiting = held ? next.current?.id : undefined;
  React.useEffect(() => {
    if (waiting === undefined) return undefined;
    const timer = window.setTimeout(() => show(waiting), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [waiting, show, seconds]);
  return { next: next.current, held, show };
}
