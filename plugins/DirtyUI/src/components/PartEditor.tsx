import type { ReactNode } from "react";
import {
  AREAS,
  isSide,
  movePart,
  NARROWEST,
  setSize,
  setWidth,
  SIZE,
  stepPart,
  WIDEST_BESIDE,
  type Area,
  type Layout,
} from "../layout";
import { React, ui } from "../runtime";
import { partLabel } from "./arrange";

const PLACES: Record<Area, string> = {
  "top-left": "Top left",
  top: "Top",
  "top-right": "Top right",
  "bottom-left": "Bottom left",
  bottom: "Bottom",
  "bottom-right": "Bottom right",
  below: "Below the picture",
};

interface PartEditorProps {
  part: string;
  layout: Layout;
  /** Whether the card shows this part now. */
  isShown(part: string): boolean;
  onLayout(layout: Layout): void;
  onHide(): void;
  /** Whether the part has less room than it needs. */
  tight: boolean;
  /** Its size in Normal, while Hover is edited and both show it. */
  sizeAtRest?: number;
  /** What else can be chosen for this part. */
  children?: ReactNode;
}

/** Everything about the part that was clicked on the card: where it is, how large, and what it shows. */
export function PartEditor(props: PartEditorProps) {
  const { part, layout, isShown, onLayout, onHide, tight, sizeAtRest, children } = props;
  const area = AREAS.find(name => layout[name].includes(part))!;
  const here = layout[area].filter(isShown);
  const size = layout.sizes[part] || 100;
  // What is in the middle of the row stays there, so both sides beside it are the same.
  const beside = layout[area.startsWith("top") ? "top" : "bottom"].some(isShown);
  const widest = beside ? WIDEST_BESIDE : 100 - NARROWEST;
  const width = Math.min(widest, layout.widths[area] || 0);
  const step = (offset: 1 | -1, label: string, sign: string) => (
    <ui.Button
      ariaLabel={label}
      title={label}
      disabled={here[here.indexOf(part) + offset] === undefined}
      onClick={() => onLayout(stepPart(layout, part, offset, here))}
    >
      {sign}
    </ui.Button>
  );
  const slider = (
    id: string,
    label: string,
    shown: string,
    range: typeof SIZE,
    value: number,
    next: (to: number) => Layout,
    help?: ReactNode,
  ) => (
    <ui.Field id={"dui-part-" + id} label={label + ": " + shown} help={help}>
      <input
        className="dui-slider"
        type="range"
        {...range}
        aria-valuetext={shown}
        value={value}
        onChange={event => onLayout(next(Number(event.target.value)))}
      />
    </ui.Field>
  );
  return (
    <div className="dui-part-editor" role="group" aria-label={partLabel(part)}>
      <div className="dui-part-title">
        <strong>{partLabel(part)}</strong>
        {here.length > 1 && step(-1, "Before the one next to it", "‹")}
        {here.length > 1 && step(1, "After the one next to it", "›")}
        <ui.Button onClick={onHide}>Hide</ui.Button>
      </div>
      <div className="dui-places" role="group" aria-label="Place">
        {AREAS.map(name => (
          <button
            key={name}
            type="button"
            className="dui-place"
            aria-label={PLACES[name]}
            aria-pressed={name === area}
            title={PLACES[name]}
            onClick={() => name !== area && onLayout(movePart(layout, part, name))}
          />
        ))}
      </div>
      <div className="dui-choices">
        {slider(
          "size",
          "Size",
          size + "%",
          SIZE,
          size,
          to => setSize(layout, part, to),
          tight ? (
            <strong className="dui-tight" role="status">
              {"There is not enough room here. " +
                (isSide(area) ? "Give it more below, make it smaller or move it." : "Make it smaller or move it.")}
            </strong>
          ) : (
            sizeAtRest &&
              (sizeAtRest === size
                ? "The same as in Normal until you change it."
                : "In Normal it is " + sizeAtRest + "%.")
          ),
        )}
        {isSide(area) &&
          slider(
            "room",
            "Room at this side",
            width ? "at least " + width + "%" : "Automatic",
            { min: NARROWEST - 1, max: widest, step: 1 },
            width,
            to => setWidth(layout, area, to < NARROWEST ? 0 : to),
            beside && "Both sides get the larger of the two, so the middle stays in the middle.",
          )}
        {children}
      </div>
    </div>
  );
}
