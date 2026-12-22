import { React } from "../runtime";

/** The pointer hides once it has rested this long over the videos. */
export const CURSOR_REST_MS = 2000;

/**
 * Presentation mode: the page fills the screen, and the player hides its controls until full screen ends, by Escape or
 * the system's own gesture. The whole page goes full screen, not the player, so dialogs and notices still show.
 */
export function usePresentation() {
  const [presenting, setPresenting] = React.useState(false);
  const [resting, setResting] = React.useState(false);
  React.useEffect(() => {
    if (!presenting) return undefined;
    const leave = () => {
      if (!document.fullscreenElement) setPresenting(false);
    };
    document.addEventListener("fullscreenchange", leave);
    // Escape can end full screen before this listens.
    leave();
    return () => {
      document.removeEventListener("fullscreenchange", leave);
      // Closing the player gives the browser window back.
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, [presenting]);
  React.useEffect(() => {
    if (!presenting) return undefined;
    let timer = 0;
    let last = "";
    const wake = () => {
      window.clearTimeout(timer);
      setResting(false);
      timer = window.setTimeout(() => setResting(true), CURSOR_REST_MS);
    };
    const move = (event: PointerEvent) => {
      // Browsers can repeat a move when the page changes under a still pointer.
      const place = `${event.clientX},${event.clientY}`;
      if (place === last) return;
      last = place;
      wake();
    };
    wake();
    document.addEventListener("pointermove", move);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointermove", move);
      setResting(false);
    };
  }, [presenting]);
  /** Rejects when the browser cannot or will not go full screen; the controls then stay. */
  const present = async () => {
    const page = document.documentElement;
    if (!page.requestFullscreen) throw new Error("this browser does not support it");
    await page.requestFullscreen({ navigationUI: "hide" });
    setPresenting(true);
  };
  return { presenting, resting, present };
}
