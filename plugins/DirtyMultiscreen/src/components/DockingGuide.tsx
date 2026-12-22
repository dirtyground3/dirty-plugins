import type { Edge } from "../domain/custom";
import type { DropTarget } from "../domain/dropGuide";
import type { Rectangle } from "../domain/layout";
import { DirtyPlugins, React } from "../runtime";
import type { DragAction } from "../types";
import { icon } from "./Controls";

export interface DockingGuideState {
  targets: readonly DropTarget[];
  active: DropTarget | undefined;
  action: DragAction;
  /** The screen under the pointer. */
  over: Rectangle | undefined;
}

const arrows: Record<Edge, string> = { top: "↑", right: "→", bottom: "↓", left: "←" };
const verbs: Record<DragAction, string> = { move: "Dock", copy: "Copy", play: "New screen" };
const beside: Record<Edge, string> = { top: "above", right: "right of", bottom: "below", left: "left of" };

const LABEL_GAP = 8;
/** At the top of the screen the drop is about, or of the new row or column, below the Grid arrow where they meet. */
export function labelPlace(box: Rectangle, targets: readonly DropTarget[]) {
  const arrow = targets.find(({ zone }) => zone.target === "grid" && zone.side === "top")?.box;
  const meets =
    arrow &&
    box.top < arrow.top + arrow.height &&
    box.left < arrow.left + arrow.width &&
    arrow.left < box.left + box.width;
  return {
    top: (meets ? arrow.top + arrow.height : box.top) + LABEL_GAP,
    left: box.left + box.width / 2,
    maxWidth: box.width - LABEL_GAP,
  };
}

/** The drag owns the pointer. These marks show exactly where releasing it will perform an action. */
export function DockingGuide({
  guide,
  previews,
  source,
  positions,
}: {
  guide: DockingGuideState;
  previews: readonly Rectangle[];
  /** null for a link or a screen of another Multiscreen. */
  source: number | null;
  positions: readonly number[];
}) {
  const { action } = guide;
  const zone = guide.active?.zone;
  // Nothing is named until the pointer is on a target.
  const label = !zone
    ? ""
    : zone.side === "center"
      ? action === "play"
        ? `Play on screen ${positions[zone.target] + 1}`
        : action === "copy"
          ? `Copy over screen ${positions[zone.target] + 1}`
          : source === null
            ? `Swap with screen ${positions[zone.target] + 1}`
            : `Swap screens ${positions[source] + 1} and ${positions[zone.target] + 1}`
      : `${verbs[action]} ${
          zone.target === "grid"
            ? `${action === "play" ? "at" : "to"} the ${zone.side} of the grid`
            : `${beside[zone.side]} screen ${positions[zone.target] + 1}`
        }`;
  const hint = source === null && action === "move" ? " · Ctrl to copy" : "";
  const labelled = zone?.target === "grid" ? previews[0] : guide.over;
  return (
    <div className="ms-docking-guide">
      {previews.map((box, index) => (
        <div key={index} className="ms-drop-preview" style={box} aria-hidden="true" />
      ))}
      {label && labelled && (
        <div className="ms-drop-status" role="status" style={labelPlace(labelled, guide.targets)}>
          {label}
          {hint}
        </div>
      )}
      {guide.targets.map(target => {
        const { zone, box } = target;
        return (
          <div
            key={`${zone.target}:${zone.side}`}
            className="ms-drop-target"
            data-ms-drop-pane={zone.target}
            data-ms-drop-side={zone.side}
            data-ms-drop-active={target === guide.active ? "" : undefined}
            style={{ ...box, fontSize: Math.max(10, Math.min(16, Math.min(box.width, box.height) * 0.45)) }}
            aria-hidden="true"
          >
            {zone.side !== "center" ? (
              arrows[zone.side]
            ) : action === "play" ? (
              <DirtyPlugins.react.Glyph icon={icon("playback")} fallback="▶" />
            ) : action === "copy" ? (
              <DirtyPlugins.react.Glyph icon={icon("add")} fallback="+" />
            ) : (
              <DirtyPlugins.react.Glyph icon={icon("swap")} fallback="⇄" />
            )}
          </div>
        );
      })}
    </div>
  );
}
