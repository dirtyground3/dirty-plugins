import type * as R from "react";
import type { DropPointer } from "../domain/dropGuide";
import { React } from "../runtime";
import type { DragAction, PictureControls, SwapControls } from "../types";
import { icon, PluginIconButton } from "./Controls";
import { carriesLink, carriesScreen, droppedLink, droppedScreen } from "./Drops";

/** How far a press travels before it lifts its screen, so a click never moves one. */
const LIFT_AFTER_PX = 6;
const movedFarEnough = (start: { x: number; y: number }, event: R.PointerEvent) =>
  Math.hypot(event.clientX - start.x, event.clientY - start.y) >= LIFT_AFTER_PX;

function dropPointer(x: number, y: number, grid: HTMLElement, source: number | null): DropPointer {
  const bounds = grid.getBoundingClientRect();
  const pointer: DropPointer = {
    x: x - bounds.left,
    y: y - bounds.top,
    width: bounds.width,
    height: bounds.height,
    pane: null,
  };
  for (const element of document.elementsFromPoint(x, y)) {
    const cell = element.closest<HTMLElement>("[data-ms-screen]");
    if (!cell || cell.parentElement !== grid) continue;
    const index = Number(cell.dataset.msScreen);
    if (index === source) break;
    const { left, top, width, height } = cell.getBoundingClientRect();
    if (width && height)
      pointer.pane = { index, box: { left: left - bounds.left, top: top - bounds.top, width, height } };
    break;
  }
  return pointer;
}

/**
 * Lifts a screen once a press travels far enough and drops it where it is released. The edit-mode handle
 * holds the pointer from the press; a picture holds it only once it lifts, so a plain click still reaches the player.
 */
export function useScreenDrag(paneIndex: number, swap: SwapControls) {
  const lift = React.useRef<{
    id: number;
    x: number;
    y: number;
    grid: HTMLElement;
    lifted: boolean;
    held: boolean;
  } | null>(null);
  const dropped = React.useRef(false);
  return React.useMemo(() => {
    const cancel = (event: R.PointerEvent<HTMLElement>) => {
      if (lift.current?.id !== event.pointerId) return;
      lift.current = null;
      swap.cancel();
    };
    return {
      press(event: R.PointerEvent<HTMLElement>, capture?: Element) {
        // A picture's press released elsewhere before lifting reports no release here, so a new press replaces it.
        if (event.button !== 0 || event.isPrimary === false || lift.current?.held) return;
        const grid = event.currentTarget.closest<HTMLElement>(".ms-native-grid");
        if (!grid) return;
        capture?.setPointerCapture(event.pointerId);
        lift.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          grid,
          lifted: false,
          held: !!capture,
        };
        swap.dragStart(paneIndex);
      },
      move(event: R.PointerEvent<HTMLElement>) {
        const current = lift.current;
        if (current?.id !== event.pointerId) return;
        if (!current.held && event.buttons === 0) {
          lift.current = null;
          swap.cancel();
          return;
        }
        if (!current.lifted && !movedFarEnough(current, event)) return;
        if (!current.held) {
          event.currentTarget.setPointerCapture(event.pointerId);
          current.held = true;
        }
        current.lifted = true;
        swap.dragOver(dropPointer(event.clientX, event.clientY, current.grid, paneIndex));
      },
      release(event: R.PointerEvent<HTMLElement>) {
        const current = lift.current;
        if (current?.id !== event.pointerId) return;
        lift.current = null;
        const moved = current.lifted || movedFarEnough(current, event);
        dropped.current = moved;
        window.setTimeout(() => {
          dropped.current = false;
        }, 0);
        swap.dragEnd(moved ? dropPointer(event.clientX, event.clientY, current.grid, paneIndex) : null);
      },
      cancel,
      /** The click that ends a drag never reaches the player. */
      click(event: R.MouseEvent<HTMLElement>) {
        if (!dropped.current) return;
        event.preventDefault();
        event.stopPropagation();
      },
    };
  }, [paneIndex, swap]);
}

/**
 * Takes screens and links dragged by the browser, which unlike a pointer can come from another window. All of them get
 * the grid's own targets: a screen of this grid only `mayMove` without edit mode when the setting allows it. Holding
 * Ctrl, or Option on a Mac, copies the screen. Returns how to stop.
 */
export function trackScreenDrags(
  grid: HTMLElement,
  swap: SwapControls,
  dragged: R.RefObject<number | null>,
  mayMove: () => boolean,
) {
  let over = false;
  let action: DragAction = "move";
  // A copy can go beside the very screen it is of.
  const at = (event: DragEvent) =>
    dropPointer(event.clientX, event.clientY, grid, action === "move" ? dragged.current : null);
  const stop = () => {
    if (over) swap.cancel();
    over = false;
  };
  // Links elsewhere are the page's: its menus and dialogs have text fields that take them.
  const playable = (event: DragEvent) => carriesLink(event) && grid.contains(event.target as Node);
  const take = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const move = (event: DragEvent) => {
    const screen = carriesScreen(event);
    if (!screen && !playable(event)) return stop();
    take(event);
    action = !screen ? "play" : event.ctrlKey || event.altKey ? "copy" : "move";
    const refused = action === "move" && dragged.current !== null && !mayMove();
    event.dataTransfer!.dropEffect = refused ? "none" : action === "move" ? "move" : "copy";
    if (refused) return stop();
    if (!over) swap.dragStart(dragged.current);
    over = true;
    swap.dragOver(at(event), action);
  };
  const leave = (event: DragEvent) => {
    // Only leaving the window has nowhere next.
    if (!event.relatedTarget) stop();
  };
  const drop = (event: DragEvent) => {
    const screen = carriesScreen(event);
    if (!screen && !playable(event)) return stop();
    take(event);
    // Ctrl may be let go along with the mouse, so the guide on show decides.
    if (over) swap.dragEnd(at(event), screen ? droppedScreen(event) : droppedLink(event));
    over = false;
  };
  document.addEventListener("dragover", move, true);
  document.addEventListener("dragleave", leave, true);
  document.addEventListener("drop", drop, true);
  document.addEventListener("dragend", stop, true);
  return () => {
    document.removeEventListener("dragover", move, true);
    document.removeEventListener("dragleave", leave, true);
    document.removeEventListener("drop", drop, true);
    document.removeEventListener("dragend", stop, true);
    stop();
  };
}

/** One screen's picture and move controls, shown in edit mode while the video keeps playing. */
export function ScreenControls({
  fill,
  flipX,
  flipY,
  loop,
  onClose,
  onFinishEditing,
  onFill,
  onFlip,
  onLoop,
  onRotate,
  rotation,
  paneIndex,
  position,
  swap,
  swapSource,
}: PictureControls & {
  /** Leaves edit mode for every screen. */
  onFinishEditing(): void;
  /** The screen's own index, which follows it when it moves. */
  paneIndex: number;
  /** Where the screen sits in the grid, for its labels. */
  position: number;
  swap: SwapControls;
  /** The screen picked up for a swap, if any. */
  swapSource: number | null;
}) {
  const screen = `screen ${position + 1}`;
  const picked = swapSource === paneIndex;
  const drag = useScreenDrag(paneIndex, swap);
  return (
    <div className="ms-screen-controls" role="group" aria-label={`Controls for ${screen}`}>
      <span
        className="ms-move-handle"
        // Keep a plain click on its button even though the wrapper handles the drag.
        onPointerDown={event => drag.press(event, (event.target as Element).closest("button") ?? event.currentTarget)}
        onPointerMove={drag.move}
        onPointerUp={drag.release}
        onPointerCancel={drag.cancel}
        onLostPointerCapture={drag.cancel}
      >
        <PluginIconButton
          ariaLabel={
            picked ? `Cancel moving ${screen}` : swapSource !== null ? `Swap with ${screen}` : `Move ${screen}`
          }
          fallback="✥"
          icon={icon("move")}
          pressed={picked}
          onClick={() => swap.toggle(paneIndex)}
        />
      </span>
      <PluginIconButton
        ariaLabel={`Flip ${screen} horizontally`}
        fallback="⇆"
        icon={icon("flipX")}
        pressed={flipX}
        onClick={() => onFlip(!flipX, flipY)}
      />
      <PluginIconButton
        ariaLabel={`Flip ${screen} vertically`}
        fallback="⇅"
        icon={icon("flipY")}
        pressed={flipY}
        onClick={() => onFlip(flipX, !flipY)}
      />
      <PluginIconButton
        ariaLabel={`Rotate ${screen} 90° clockwise (${rotation * 90}°)`}
        fallback="⟳"
        icon={icon("rotate")}
        pressed={rotation !== 0}
        onClick={onRotate}
      />
      <PluginIconButton
        ariaLabel={`Loop the scene on ${screen}`}
        fallback="↻"
        icon={icon("loop")}
        pressed={loop}
        onClick={() => onLoop(!loop)}
      />
      <PluginIconButton
        ariaLabel={`Fill ${screen} with the picture`}
        fallback="⛶"
        icon={icon("fill")}
        pressed={fill}
        onClick={() => onFill(!fill)}
      />
      <PluginIconButton
        ariaLabel={onClose ? `Close ${screen}` : `Close ${screen} is unavailable: it is the only open screen`}
        fallback="−"
        icon={icon("minus")}
        tone="danger"
        disabled={!onClose}
        onClick={() => onClose?.()}
      />
      <PluginIconButton
        ariaLabel="Finish editing screens"
        className="ms-finish-editing"
        fallback="×"
        icon={icon("close")}
        onClick={onFinishEditing}
      />
    </div>
  );
}
