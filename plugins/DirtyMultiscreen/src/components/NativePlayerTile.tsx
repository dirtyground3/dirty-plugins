import { React } from "../runtime";
import type { LoadedPlayerProps, ScreenVideo, TileProps } from "../types";
import { icon, PluginIconButton } from "./Controls";
import { LoadedNativePlayer } from "./LoadedNativePlayer";

/** A screen's video, with the next one loading unseen behind it. Both share the screen's audio. */
export function NativePlayerTile({
  audio,
  held,
  keepMuted,
  next,
  onAudioChange,
  onShow,
  playback,
  ...player
}: TileProps) {
  const [audioState, setAudioState] = React.useState(
    () =>
      audio ?? {
        muted: playback.startMuted,
        volume: 1,
      },
  );
  const startMuted = React.useRef(playback.startMuted);
  React.useEffect(() => {
    if (startMuted.current === playback.startMuted) return;
    startMuted.current = playback.startMuted;
    setAudioState({
      muted: playback.startMuted,
      volume: 1,
    });
  }, [playback.startMuted]);
  const heard = keepMuted && !audioState.muted ? { ...audioState, muted: true } : audioState;
  // Turned off for good, so its sound does not come back once the option is off or the other screen closes.
  React.useEffect(() => {
    if (heard === audioState) return;
    setAudioState(heard);
    onAudioChange(heard);
  }, [heard.muted, audioState.muted]);
  // The video on show comes first, so whatever looks for the screen's video finds that one.
  const videos: ScreenVideo[] = held ? [held, next] : [next];
  return (
    <>
      {videos.map(video => (
        <SceneVideo
          {...player}
          key={video.id}
          audioState={heard}
          item={video.item}
          playback={playback}
          phase={video === held ? "held" : held ? "waiting" : "shown"}
          onAudioStateChange={value => {
            // The grid first lets this screen be heard, so the choice is not undone.
            onAudioChange(value);
            setAudioState(value);
          }}
          onReady={() => onShow(video.id)}
        />
      ))}
      {held && <div key="loading" className="ms-next-loading" role="status" aria-label="Loading the next video" />}
    </>
  );
}

interface SceneVideoProps extends Omit<LoadedPlayerProps, "scene"> {
  useFindScene: TileProps["useFindScene"];
}
function SceneVideo({ useFindScene, ...props }: SceneVideoProps) {
  const { item, nextItem, onReady, phase, previousItem } = props;
  const sceneQuery = useFindScene(item.scene?.id ?? item.id);
  const waiting = phase === "waiting";
  const failed = !sceneQuery.loading && (!!sceneQuery.error || !sceneQuery.data?.findScene);
  React.useEffect(() => {
    // Nothing better will come, so the message replaces the video on show.
    if (failed) onReady();
  }, [failed]);
  if (sceneQuery.loading) {
    if (waiting) return null;
    return (
      <div className="ms-error">
        <div className="ms-error-content">Loading scene</div>
      </div>
    );
  }
  if (sceneQuery.error || !sceneQuery.data?.findScene) {
    if (waiting) return null;
    return (
      <div className="ms-native-tile ms-error-tile">
        <div className="ms-error">
          <div className="ms-error-content">
            {"The native Stash player could not load this scene."}
            {sceneQuery.error?.message && <div className="ms-error-detail">{sceneQuery.error.message}</div>}
          </div>
        </div>
        <div className="ms-error-actions">
          <PluginIconButton ariaLabel="Previous scene" fallback="<" icon={icon("previous")} onClick={previousItem} />
          <PluginIconButton ariaLabel="Next scene" fallback=">" icon={icon("next")} onClick={nextItem} />
        </div>
      </div>
    );
  }
  return <LoadedNativePlayer {...props} scene={sceneQuery.data.findScene} />;
}
