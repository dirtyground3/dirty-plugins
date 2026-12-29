import type * as R from "react";
import { cornerSnap, customDividers, dividerCorners, dividerSnap, halveDivider, moveDivider } from "../domain/custom";
import type { CustomLayout, Divider } from "../domain/custom";
import { React } from "../runtime";

/**
 * A grid-wide overlay: each split owns its line, regardless of how many screens touch it. A screen's corner drags the
 * two lines that meet there. A double-click gives the parts beside a line the same size.
 */
export function Dividers({
  base,
  shown,
  closed,
  size,
  quiet,
  snap: snapping,
  onDraft,
  onCommit,
}: {
  base: CustomLayout;
  shown: CustomLayout;
  closed: readonly number[];
  size: { width: number; height: number; ratio: number };
  /** Outside edit mode only the pointer shows a divider. */
  quiet?: boolean;
  /** Lines stick at eighths of their split unless Shift is held. */
  snap: boolean;
  onDraft(layout: CustomLayout | null): void;
  onCommit(layout: CustomLayout): void;
}) {
  const dividers = React.useMemo(
    () => customDividers(shown, closed, size.width, size.height, size.ratio),
    [shown, closed, size],
  );
  const corners = React.useMemo(() => dividerCorners(dividers), [dividers]);
  const press = React.useRef<{
    id: number;
    x: number;
    y: number;
    base: CustomLayout;
    /** Whether the press became a drag. A hand slips a little in a double-click, which must move nothing. */
    moved: boolean;
    /**
     * The dragged line, or a corner's two. `mark` is the eighth a single line sticks to, which takes a longer pull to
     * leave, or the one a corner's line set out from, which does not catch it.
     */
    lines: Array<{ divider: Divider; mark: number | null }>;
  } | null>(null);
  const deltaLayout = (event: R.PointerEvent<HTMLSpanElement>) => {
    const start = press.current;
    if (!start || start.base !== base) return base;
    start.moved ||= Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 4;
    if (!start.moved) return base;
    const snap = snapping && !event.shiftKey;
    // Moving one line changes neither the place of the other in the tree nor the length it moves along.
    return start.lines.reduce((layout, line) => {
      const { axis, path, at, extent, share } = line.divider;
      const fraction = (axis === "row" ? event.clientX - start.x : event.clientY - start.y) / extent;
      if (start.lines.length > 1) {
        const { aim, origin } = cornerSnap(share + fraction, extent, line.mark);
        line.mark = origin;
        return moveDivider(layout, closed, path, at, snap ? aim - share : fraction, extent, false);
      }
      line.mark = snap ? dividerSnap(share + fraction, extent, line.mark) : null;
      return moveDivider(layout, closed, path, at, fraction, extent, snap, line.mark);
    }, base);
  };
  const stop = (event: R.PointerEvent<HTMLSpanElement>, commit = false) => {
    if (press.current?.id !== event.pointerId) return;
    const result = commit ? deltaLayout(event) : base;
    press.current = null;
    onDraft(null);
    if (result !== base) onCommit(result);
  };
  const dragging = (...lines: Divider[]) => ({
    title: quiet
      ? undefined
      : `Drag to resize${snapping ? ", with Shift to move without snapping" : ""}. Double-click for equal sizes.`,
    onPointerDown(event: R.PointerEvent<HTMLSpanElement>) {
      if (event.button !== 0 || event.isPrimary === false || press.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      press.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        base,
        moved: false,
        lines: lines.map(divider => ({
          divider,
          mark: lines.length > 1 ? cornerSnap(divider.share, divider.extent, null).aim : null,
        })),
      };
    },
    onPointerMove(event: R.PointerEvent<HTMLSpanElement>) {
      if (press.current?.id !== event.pointerId) return;
      const result = deltaLayout(event);
      onDraft(result === base ? null : result);
    },
    onPointerUp: (event: R.PointerEvent<HTMLSpanElement>) => stop(event, true),
    onLostPointerCapture: (event: R.PointerEvent<HTMLSpanElement>) => stop(event),
    onPointerCancel: (event: R.PointerEvent<HTMLSpanElement>) => stop(event),
    onDoubleClick() {
      const halved = lines.reduce((layout, divider) => halveDivider(layout, closed, divider), base);
      if (halved !== base) onCommit(halved);
    },
  });
  const keyOf = ({ path, at }: Divider) => `${path.join(".")}:${at}`;
  return (
    <div className={quiet ? "ms-dividers ms-dividers-quiet" : "ms-dividers"} aria-hidden="true">
      {dividers.map(divider => {
        const { axis, x, y, length } = divider;
        const vertical = axis === "row";
        return (
          <span
            key={keyOf(divider)}
            className={`ms-divider ms-divider-${vertical ? "vertical" : "horizontal"}`}
            style={vertical ? { left: x, top: y, height: length } : { left: x, top: y, width: length }}
            {...dragging(divider)}
          />
        );
      })}
      {corners.map(({ at, x, y, lines }) => (
        <span
          key={`${lines.map(keyOf).join("|")}:${at}`}
          className={`ms-corner ms-corner-${at}`}
          style={{ left: x, top: y }}
          {...dragging(...lines)}
        />
      ))}
    </div>
  );
}
