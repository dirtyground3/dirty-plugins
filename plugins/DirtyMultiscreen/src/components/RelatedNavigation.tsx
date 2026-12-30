import { DirtyPlugins, React } from "../runtime";
import type { Performer, Studio } from "../types";
import { icon } from "./Controls";
import { carryRelated } from "./Drops";

export const performerName = ({ id, name }: Performer) => name?.trim() || `Performer ${id}`;
export const studioName = ({ id, name }: Studio) => name?.trim() || `Studio ${id}`;

function NextMark() {
  return (
    <span className="ms-performer-next-mark" aria-hidden="true">
      <DirtyPlugins.react.Glyph icon={icon("next")} fallback="›" />
    </span>
  );
}

function PerformerNextButton({
  performer,
  screenIndex,
  busy,
  capture,
  onNext,
}: {
  performer: Performer;
  screenIndex: number;
  busy: boolean;
  capture: boolean;
  onNext(performerId: string): void;
}) {
  const [failedImage, setFailedImage] = React.useState<string | null>(null);
  const name = performerName(performer);
  const image = performer.image_path;
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part[0])
    .join("")
    .toLocaleUpperCase();
  return (
    // The wrapper is dragged because the shared button takes no drag handlers.
    <span
      className="ms-performer-drag"
      draggable={true}
      onDragStart={event => carryRelated(event, { kind: "performer", id: performer.id })}
    >
      <DirtyPlugins.react.Button
        className="ms-button ms-performer-next"
        ariaLabel={`Next scene featuring ${name} for screen ${screenIndex + 1}`}
        title={`Next scene featuring ${name}. Wraps at the end and leaves other screens playing. Drag to a screen to play all their scenes there.`}
        disabled={busy}
        onClick={() => onNext(performer.id)}
      >
        {!capture && image && failedImage !== image ? (
          <img
            className="ms-performer-image"
            alt=""
            draggable={false}
            loading="lazy"
            src={image}
            onError={() => setFailedImage(image)}
          />
        ) : (
          <span className="ms-performer-placeholder" aria-hidden="true">
            {capture ? "◇" : initials}
          </span>
        )}
        <NextMark />
      </DirtyPlugins.react.Button>
    </span>
  );
}

export function StudioNextButton({
  studio,
  screenIndex,
  busy,
  onNext,
}: {
  studio: Studio;
  screenIndex: number;
  busy: boolean;
  onNext(): void;
}) {
  const [failedImage, setFailedImage] = React.useState<string | null>(null);
  const name = studioName(studio);
  const image = studio.image_path;
  // Stash's own placeholder says less than the icon.
  const logo =
    !!image &&
    !image.includes("default=true") &&
    failedImage !== image &&
    !DirtyPlugins.captureEnabled(window.location.search);
  return (
    <span
      className="ms-performer-drag"
      draggable={true}
      onDragStart={event => carryRelated(event, { kind: "studio", id: studio.id })}
    >
      <DirtyPlugins.react.Button
        className="ms-button ms-performer-next"
        ariaLabel={`Next scene from ${name} for screen ${screenIndex + 1}`}
        title={`Next scene from ${name}. Wraps at the end and leaves other screens playing. Drag to a screen to play all its scenes there.`}
        disabled={busy}
        onClick={onNext}
      >
        {logo ? (
          <img
            className="ms-performer-image ms-studio-logo"
            alt=""
            draggable={false}
            src={image}
            onError={() => setFailedImage(image)}
          />
        ) : (
          <span className="ms-performer-placeholder" aria-hidden="true">
            <DirtyPlugins.react.Glyph icon={icon("studio")} fallback="▣" />
          </span>
        )}
        <NextMark />
      </DirtyPlugins.react.Button>
    </span>
  );
}

export function PerformerNavigation({
  performers,
  screenIndex,
  busy,
  onNext,
}: {
  performers: Performer[];
  screenIndex: number;
  busy: boolean;
  onNext(performerId: string): void;
}) {
  const capture = DirtyPlugins.captureEnabled(window.location.search);
  if (!performers.length) return null;
  return (
    <div
      className="ms-performer-navigation"
      role="group"
      aria-label={`Next scenes by performer for screen ${screenIndex + 1}`}
    >
      {performers.map(performer => (
        <PerformerNextButton key={performer.id} {...{ performer, screenIndex, busy, capture, onNext }} />
      ))}
    </div>
  );
}
