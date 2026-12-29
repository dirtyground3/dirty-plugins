import { DirtyPlugins, React } from "../runtime";
import { icon } from "./Controls";

/** How long the offer to turn on the sound shows. A press turns it on after that too. */
export const SOUND_NOTE_MS = 5000;
/** The help page: the browser setting that lets Stash play sound at once. */
export const SOUND_HELP = "https://github.com/dirtyground3/dirty-plugins/blob/main/docs/multiscreen-sound.md";

/**
 * Browsers refuse sound on a page until its first click or key press, unless their settings allow it for the site, and
 * offer no way to ask. Until that press every screen plays muted: a video refused its sound would not play at all.
 */
export function useBlockedSound() {
  const [blocked, setBlocked] = React.useState(false);
  React.useEffect(() => {
    let left = false;
    // An empty player gets the browser's answer at once, before any video loads.
    new Audio().play().catch((error: Error) => {
      if (!left && error.name === "NotAllowedError") setBlocked(true);
    });
    return () => {
      left = true;
    };
  }, []);
  React.useEffect(() => {
    if (!blocked) return undefined;
    // After the press has done its own work, so the player's mute button and M key do not mute the video again.
    const press = () =>
      window.setTimeout(() => {
        // Escape is no press to the browser, which would pause a video that then plays with sound.
        if (navigator.userActivation?.hasBeenActive ?? true) setBlocked(false);
      }, 0);
    window.addEventListener("click", press, true);
    window.addEventListener("keydown", press, true);
    return () => {
      window.removeEventListener("click", press, true);
      window.removeEventListener("keydown", press, true);
    };
  }, [blocked]);
  return { blocked, turnOn: () => setBlocked(false) };
}

/** Whether to offer the sound: for a while from when a screen first lost it. */
export function useSoundOffer(silenced: boolean) {
  const [over, setOver] = React.useState(false);
  React.useEffect(() => {
    if (!silenced || over) return undefined;
    const timer = window.setTimeout(() => setOver(true), SOUND_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [silenced, over]);
  return silenced && !over;
}

/** In the middle of whatever holds it: the one screen that lost its sound, or the grid when several did. */
export function SoundNote({ onTurnOn }: { onTurnOn(): void }) {
  if (DirtyPlugins.captureEnabled(window.location.search)) return null;
  return (
    <div className="ms-sound-note" role="status">
      <DirtyPlugins.react.Button tone="primary" onClick={onTurnOn}>
        <DirtyPlugins.react.Glyph icon={icon("sound")} fallback="♪" /> Turn on sound
      </DirtyPlugins.react.Button>
      <a
        className="ms-sound-help"
        href={SOUND_HELP}
        target="_blank"
        rel="noreferrer"
        aria-label="How to always play with sound"
        title="How to always play with sound"
      >
        ?
      </a>
    </div>
  );
}
