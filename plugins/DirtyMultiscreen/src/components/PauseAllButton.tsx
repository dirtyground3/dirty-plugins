import type * as R from "react";
import { React } from "../runtime";
import { icon, PluginIconButton } from "./Controls";

const cellOf = (target: EventTarget | null) => (target as Element | null)?.closest?.("[data-ms-screen]") ?? null;
/** From here on a video can play: HAVE_FUTURE_DATA. */
const READY = 3;
/** Time for a finished video to make way for the next one. */
export const NEXT_VIDEO_MS = 500;

/**
 * Pauses every screen or, once none plays, starts them all. A video still loading at the pause would start by itself
 * later, so its screen stays paused until someone uses it. `screens` changes when a screen opens or closes.
 */
export function PauseAllButton({ route, screens }: { route: R.RefObject<HTMLElement>; screens: number }) {
  const [paused, setPaused] = React.useState(false);
  /** The screens nobody has used since the pause. */
  const stopped = React.useRef(new Set<Element>());
  /** The videos that could play at the pause: only a person or a media key starts those again. */
  const ready = React.useRef(new WeakSet<HTMLVideoElement>());
  const videos = () => Array.from(route.current?.querySelectorAll("video") ?? []);
  const update = () => {
    const all = videos();
    // A video that has loaded nothing yet is about to start, unless its screen was paused.
    const starting = (video: HTMLVideoElement) => !video.readyState && !stopped.current.has(cellOf(video)!);
    // With no video at all, the next ones are loading.
    if (all.length) setPaused(all.every(video => video.paused && !starting(video)));
  };
  React.useEffect(() => {
    const element = route.current;
    if (!element) return undefined;
    const handlePlay = (event: Event) => {
      const video = event.target as HTMLVideoElement,
        cell = cellOf(video);
      if (!cell || !stopped.current.has(cell) || ready.current.has(video)) return;
      if (video.readyState >= READY) ready.current.add(video);
      video.pause();
    };
    const handleUse = (event: Event) => {
      const cell = cellOf(event.target);
      if (cell) stopped.current.delete(cell);
    };
    let timer = 0;
    const handleEnded = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, NEXT_VIDEO_MS);
    };
    const handlePause = (event: Event) => {
      if (!(event.target as HTMLVideoElement).ended) update();
    };
    const uses = ["pointerdown", "keydown", "drop"];
    // Media events do not bubble, so they are caught on their way down.
    element.addEventListener("play", handlePlay, true);
    element.addEventListener("playing", update, true);
    element.addEventListener("pause", handlePause, true);
    element.addEventListener("ended", handleEnded, true);
    uses.forEach(name => element.addEventListener(name, handleUse, true));
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener("play", handlePlay, true);
      element.removeEventListener("playing", update, true);
      element.removeEventListener("pause", handlePause, true);
      element.removeEventListener("ended", handleEnded, true);
      uses.forEach(name => element.removeEventListener(name, handleUse, true));
    };
  }, []);
  React.useEffect(update, [screens]);
  const toggle = () => {
    setPaused(!paused);
    if (paused) {
      stopped.current.clear();
      // A finished video starts again, unless the next one is loading behind it.
      const all = videos(),
        changing = new Set(all.filter(video => video.closest(".ms-next-video")).map(cellOf));
      all.forEach(video => {
        if (video.paused && !(video.ended && changing.has(cellOf(video)))) void video.play().catch(update);
      });
      return;
    }
    stopped.current = new Set(route.current?.querySelectorAll("[data-ms-screen]"));
    ready.current = new WeakSet(videos().filter(video => video.readyState >= READY));
    videos().forEach(video => video.pause());
  };
  return (
    <PluginIconButton
      ariaLabel={paused ? "Start all screens" : "Pause all screens"}
      fallback={paused ? "▶" : "❚❚"}
      icon={icon(paused ? "play" : "pause")}
      onClick={toggle}
    />
  );
}
