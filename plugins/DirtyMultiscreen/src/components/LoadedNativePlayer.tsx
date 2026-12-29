import { React } from "../runtime";
import { isolateNativePlayer } from "../domain/playerIdentity";
import { savedAbLoop } from "../domain/session";
import type { AbLoop, AudioState, LoadedPlayerProps, Player, VideoPlayerElement } from "../types";
import { useTvMode } from "./useTvMode";
let nextPlayerId = 0;
const usable = (player: Player | null | undefined): player is Player => !!player && !player.isDisposed?.();
/** Each pane keeps its own audio: stop video.js persisting volume across players. */
function disableVolumePersistence(player: Player) {
  const persistVolume = player.persistVolume?.();
  if (persistVolume) {
    persistVolume.enabled = false;
    persistVolume.ready = () => undefined;
  }
}
function applyAudio(player: Player, audio: AudioState) {
  disableVolumePersistence(player);
  if (player.volume() !== audio.volume) player.volume(audio.volume);
  if (player.muted() !== audio.muted) player.muted(audio.muted);
}
function observeSubtree(target: Element, callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(target, { childList: true, subtree: true });
  return observer;
}

export function LoadedNativePlayer({
  audioState,
  canSkip,
  item,
  nativePlayer: NativePlayer,
  nextItem,
  onAbLoopChange,
  onAudioStateChange,
  onPositionChange,
  onReady,
  phase,
  playback,
  previousItem,
  resumeAbLoop,
  resumeTime,
  scene,
  soundBlocked,
}: LoadedPlayerProps) {
  const waiting = phase === "waiting";
  const [playerId] = React.useState(() => `ms-player-${++nextPlayerId}`);
  const tileRef = React.useRef<HTMLDivElement | null>(null);
  const setTimestampRef = React.useRef<((seconds: number) => void) | null>(null);
  const rangeEndHandledRef = React.useRef(false);
  // A waiting video makes no sound until it is shown, and only the shown one changes the screen's audio.
  const audio = waiting || soundBlocked ? { ...audioState, muted: true } : audioState;
  const audioStateRef = React.useRef(audio);
  const blockedRef = React.useRef<AudioState | null>(null);
  // Muted only because the browser refuses sound, the screen keeps its own choice for when it may play.
  blockedRef.current = soundBlocked ? audioState : null;
  const onAudioStateChangeRef = React.useRef(onAudioStateChange);
  const navigationRef = React.useRef({ canSkip, nextItem, previousItem });
  navigationRef.current = { canSkip, nextItem, previousItem };
  const phaseRef = React.useRef(phase);
  phaseRef.current = phase;
  const onReadyRef = React.useRef(onReady);
  onReadyRef.current = onReady;
  // A press of Next or Previous, from the player's buttons, a media key or the system's media controls.
  const skip = React.useCallback(() => {
    if (navigationRef.current.canSkip) navigationRef.current.nextItem();
  }, []);
  const goBack = React.useCallback(() => {
    if (navigationRef.current.canSkip) navigationRef.current.previousItem();
  }, []);
  /** Goes on by itself, at the video's end or time limit. A held video already has. */
  const advance = React.useCallback(() => {
    if (phaseRef.current === "shown") navigationRef.current.nextItem();
  }, []);
  /** Shows on Stash's own buttons whether they work. The disabled attribute would drop their focus, and shortcuts with it. */
  const markSkipButtons = React.useCallback(() => {
    const off = String(!navigationRef.current.canSkip);
    tileRef.current?.querySelectorAll(".vjs-skip-button").forEach(button => button.setAttribute("aria-disabled", off));
  }, []);
  useTvMode(tileRef, playback.tvMode && phase === "shown" ? playback.tvModeDuration : null, advance);
  audioStateRef.current = audio;
  onAudioStateChangeRef.current = onAudioStateChange;
  const onPositionChangeRef = React.useRef(onPositionChange);
  onPositionChangeRef.current = onPositionChange;
  const onAbLoopChangeRef = React.useRef(onAbLoopChange);
  onAbLoopChangeRef.current = onAbLoopChange;
  // The A/B loop set on this scene, so a replacement native player gets it back.
  const abLoopRef = React.useRef<AbLoop | undefined>(resumeAbLoop);
  // Read when the video ends, so switching a screen's loop never reattaches the player or seeks it.
  const loopRef = React.useRef(playback.loop);
  loopRef.current = playback.loop;
  const [initialTimestamp] = React.useState(() => {
    if (resumeTime !== undefined) return resumeTime;
    if (item.playbackRange) return item.playbackRange.start;
    if (!playback.randomStart) return 0;
    const duration = Number(scene?.files?.[0]?.duration);
    return Number.isFinite(duration) && duration > 0 ? Math.random() * duration : 0;
  });
  // Let native source fallback finish before seeking, so its pending position
  // cannot race the requested start or the transcode's offset.
  const playbackScene = React.useMemo(
    () => ({ ...scene, resume_time: 0, paths: { ...scene.paths, vtt: null } }),
    [scene],
  );
  const handleComplete = React.useCallback(() => {
    if (loopRef.current) {
      setTimestampRef.current?.(item.playbackRange?.start ?? 0);
      // A finished video is paused, and native setTimestamp only seeks a paused player.
      const player = tileRef.current?.querySelector<VideoPlayerElement>("video-js")?.player;
      if (usable(player)) void player.play()?.catch(() => undefined);
      return;
    }
    advance();
  }, [item.playbackRange, advance]);
  React.useEffect(() => {
    const tile = tileRef.current;
    const playbackRange = item.playbackRange;
    const rangeEnd = playbackRange?.end;
    if (!tile) return;
    let player: Player | null = null;
    let initialSeekApplied = false;
    let initialSeekPending = false;
    let seeking = false;
    let seekSent = false;
    // A transcode loads again to seek, so the picture is there once the player can go on from the requested start.
    const reportReady = () => {
      if (seekSent && usable(player) && !player.seeking() && player.readyState() >= 3) onReadyRef.current();
    };
    const handleCanPlay = () => {
      reportReady();
      if (!usable(player) || initialSeekApplied || initialSeekPending || player.readyState() < 3) return;
      initialSeekPending = true;
      const current = player;
      // Stash's source selector restores its previous position in another
      // canplay handler. Apply our start after those handlers have finished.
      void Promise.resolve().then(() => {
        if (current !== player || !usable(current)) return;
        initialSeekPending = false;
        if (current.readyState() < 3) return;
        initialSeekApplied = true;
        const duration = current.duration();
        const timestamp = Number.isFinite(initialTimestamp) ? Math.max(0, initialTimestamp) : 0;
        const target =
          Number.isFinite(duration) && duration > 0 ? Math.min(timestamp, Math.max(0, duration - 0.01)) : timestamp;
        // A saved position beyond the marker end continues there, just like a manual seek.
        rangeEndHandledRef.current = rangeEnd !== undefined && target >= rangeEnd;
        const loop = abLoopRef.current;
        if (loop)
          current.abLoopPlugin?.setOptions({ start: loop.start, end: loop.end ?? false, enabled: loop.enabled });
        current.currentTime(target);
        seekSent = true;
        reportReady();
      });
    };
    const handleSeeking = () => {
      seeking = true;
    };
    const handleSeeked = () => {
      seeking = false;
      reportReady();
      if (usable(player) && initialSeekApplied && rangeEnd !== undefined)
        rangeEndHandledRef.current = player.currentTime() >= rangeEnd;
    };
    const handleTimeUpdate = () => {
      if (!usable(player) || !initialSeekApplied) return;
      reportReady();
      // The raw video clock starts at zero for each transcoded segment.
      const time = player.currentTime();
      if (phaseRef.current !== "held") onPositionChangeRef.current(time);
      if (!playbackRange || rangeEnd === undefined || !Number.isFinite(rangeEnd)) return;
      // The seek bar may emit timeupdate before seeking, or just before seeked. Respect the destination
      // throughout the seek, then leave an end behind it alone until playback returns before that end.
      if (seeking || player.seeking()) {
        rangeEndHandledRef.current = time >= rangeEnd;
        return;
      }
      if (time < rangeEnd) {
        rangeEndHandledRef.current = false;
        return;
      }
      if (rangeEndHandledRef.current) return;
      rangeEndHandledRef.current = true;
      if (loopRef.current) {
        setTimestampRef.current?.(playbackRange.start);
      } else {
        advance();
      }
    };
    // Stash's A/B loop controls and its L key report here after every change.
    const handleAbLoopChange = () => {
      const options = usable(player) ? player.abLoopPlugin?.getOptions() : undefined;
      if (!options) return;
      abLoopRef.current = savedAbLoop(options);
      if (phaseRef.current !== "held") onAbLoopChangeRef.current(abLoopRef.current);
    };
    const detachPlayer = () => {
      player?.off?.("canplay", handleCanPlay);
      player?.off?.("timeupdate", handleTimeUpdate);
      player?.off?.("seeking", handleSeeking);
      player?.off?.("seeked", handleSeeked);
      if (player?.abLoopPlugin?.onOptionsChange === handleAbLoopChange) player.abLoopPlugin.onOptionsChange = undefined;
      player = null;
    };
    const attachPlayer = () => {
      const next = tile.querySelector<VideoPlayerElement>("video-js")?.player ?? null;
      if (next === player) return;
      detachPlayer();
      player = next;
      initialSeekApplied = false;
      initialSeekPending = false;
      seeking = false;
      seekSent = false;
      rangeEndHandledRef.current = false;
      if (!usable(player)) return;
      isolateNativePlayer(player, playerId);
      if (player.abLoopPlugin) player.abLoopPlugin.onOptionsChange = handleAbLoopChange;
      player.on("canplay", handleCanPlay);
      player.on("timeupdate", handleTimeUpdate);
      player.on("seeking", handleSeeking);
      player.on("seeked", handleSeeked);
      player.ready(() => {
        if (player === next && !next?.isDisposed?.()) handleCanPlay();
      });
    };
    attachPlayer();
    const observer = observeSubtree(tile, () => {
      attachPlayer();
      // The player adds its buttons once it is ready.
      markSkipButtons();
    });
    return () => {
      observer.disconnect();
      detachPlayer();
    };
  }, [initialTimestamp, item.playbackRange, advance, markSkipButtons, playerId]);
  React.useEffect(() => {
    const tile = tileRef.current;
    if (!tile) return;
    let player: Player | null = null;
    let applyingAudioState = false;
    const applyAudioState = () => {
      if (!usable(player)) return;
      applyingAudioState = true;
      try {
        applyAudio(player, audioStateRef.current);
      } finally {
        applyingAudioState = false;
      }
    };
    const handleVolumeChange = () => {
      if (!usable(player) || applyingAudioState) return;
      const nextVolume = Number(player.volume());
      const nextAudioState = {
        muted: !!player.muted(),
        volume: Number.isFinite(nextVolume) ? nextVolume : audioStateRef.current.volume,
      };
      audioStateRef.current = nextAudioState;
      if (phaseRef.current === "waiting") return;
      const chosen = nextAudioState.muted && blockedRef.current;
      onAudioStateChangeRef.current(chosen ? { ...nextAudioState, muted: chosen.muted } : nextAudioState);
    };
    const detachPlayer = () => {
      player?.off?.("volumechange", handleVolumeChange);
      player = null;
    };
    const attachPlayer = () => {
      const playerElement = tile.querySelector<VideoPlayerElement>("video-js");
      const nextPlayer = playerElement?.player ?? null;
      if (nextPlayer === player) return;
      detachPlayer();
      if (!nextPlayer) return;
      player = nextPlayer;
      if (usable(player)) disableVolumePersistence(player);
      player.on("volumechange", handleVolumeChange);
      player.ready(() => {
        if (player !== nextPlayer || nextPlayer.isDisposed?.()) return;
        applyAudioState();
      });
      applyAudioState();
    };
    attachPlayer();
    const observer = observeSubtree(tile, attachPlayer);
    return () => {
      observer.disconnect();
      detachPlayer();
    };
  }, []);
  React.useEffect(() => {
    const player = tileRef.current?.querySelector<VideoPlayerElement>("video-js")?.player;
    if (usable(player)) applyAudio(player, audio);
  }, [audio.muted, audio.volume]);
  React.useEffect(markSkipButtons, [canSkip]);
  const wasWaiting = React.useRef(waiting);
  React.useLayoutEffect(() => {
    if (wasWaiting.current && !waiting) {
      // The player that had the keyboard is gone, so its shortcuts go on in this one.
      const focused = document.activeElement;
      if (!focused || focused === document.body)
        tileRef.current?.querySelector<HTMLElement>("video-js")?.focus?.({ preventScroll: true });
    }
    wasWaiting.current = waiting;
  }, [waiting]);
  return (
    <div
      className={waiting ? "ms-native-tile ms-next-video" : "ms-native-tile"}
      ref={tileRef}
      // Unseen, it takes neither the pointer nor the keyboard.
      {...(waiting ? { inert: "" } : {})}
    >
      <NativePlayer
        autoplay={true}
        hideScrubberOverride={true}
        initialTimestamp={0}
        onComplete={handleComplete}
        onNext={skip}
        onPrevious={goBack}
        permitLoop={playback.loop}
        scene={playbackScene}
        sendSetTimestamp={setTimestamp => {
          setTimestampRef.current = setTimestamp;
        }}
      />
    </div>
  );
}
