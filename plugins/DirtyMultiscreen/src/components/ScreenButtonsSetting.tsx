import type * as R from "react";
import type { SettingControlProps } from "../../../DirtyPlugins/src/types";
import { buttonOrder, CORNER_BUTTONS, SCREEN_BUTTONS, shownButtons } from "../domain/settings";
import type { ButtonRow } from "../domain/settings";
import { DirtyPlugins, React } from "../runtime";
import type { CornerButton, ScreenButton } from "../types";
import { DropsGlyph, icon } from "./Controls";

interface Look {
  name: string;
  icon?: Parameters<typeof icon>[0];
  fallback: R.ReactNode;
  /** Shows the small arrow of the buttons that go to a next scene. */
  next?: boolean;
}
const SCREEN_LOOKS: Record<ScreenButton, Look> = {
  sceneLink: { name: "Scene page", icon: "scene", fallback: "↗" },
  performers: { name: "Performers", icon: "performer", fallback: "◇", next: true },
  studio: { name: "Studio", icon: "studio", fallback: "▣", next: true },
  search: { name: "Search", icon: "search", fallback: "⌕" },
  oCounter: { name: "O counter", icon: "oCounter", fallback: "O" },
};
const CORNER_LOOKS: Record<CornerButton, Look> = {
  oCounter: { name: "O for all", fallback: <DropsGlyph /> },
  menu: { name: "Menu", icon: "menu", fallback: "☰" },
  pause: { name: "Pause all", icon: "pause", fallback: "❚❚" },
  close: { name: "Close", icon: "close", fallback: "×" },
};
/** A press that moves less than this is a click. */
const DRAG_PX = 5;
/** How much nearer another button must be before the dragged one takes its place, so it never flickers between two. */
const NEARER_PX = 6;
const HELP_ID = "dirty-plugin-multiscreen-buttons-help";

function moved<Key>(order: Key[], key: Key, to: number) {
  const next = order.filter(other => other !== key);
  next.splice(to, 0, key);
  return next;
}
/** The button whose middle is nearest to the pointer, unless that is still the dragged one. */
function nearest<Key extends string>(row: Element, dragged: Key, x: number, y: number): Key | null {
  const distances = Array.from(row.querySelectorAll<HTMLElement>("[data-ms-button]"), element => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return {
      key: element.dataset.msButton as Key,
      distance: Math.hypot(x - left - width / 2, y - top - height / 2),
    };
  });
  const own = distances.find(({ key }) => key === dragged)?.distance ?? Infinity;
  const [first] = distances.sort((one, other) => one.distance - other.distance);
  return first && first.key !== dragged && first.distance + NEARER_PX < own ? first.key : null;
}

/**
 * A row of the player's buttons, drawn as they look there: a click shows or hides one, and a drag or the arrow keys
 * move it.
 */
function ButtonsSetting<Key extends string>({
  id,
  label,
  looks,
  row,
  help,
  settings,
  values,
  onChange,
}: SettingControlProps & {
  id: string;
  label: string;
  looks: Record<Key, Look>;
  row: ButtonRow<Key>;
  help?: string;
}) {
  const saved = buttonOrder(row, values).filter(key => settings.some(({ name }) => name === row.settings[key]));
  const shown = shownButtons(row, values);
  // The places while a button is dragged. The page keeps its order until the drop, so the pointer never loses it.
  const [draft, setDraft] = React.useState<Key[] | null>(null);
  const order = draft ?? saved;
  const press = React.useRef<{ key: Key; pointer: number; x: number; y: number; order: Key[] | null } | null>(null);
  const dropped = React.useRef(false);
  const rowRef = React.useRef<HTMLDivElement | null>(null);
  const refocus = React.useRef<Key | null>(null);
  React.useLayoutEffect(() => {
    // A button that moves in the page loses the keyboard.
    if (refocus.current)
      rowRef.current
        ?.querySelector<HTMLElement>(`[data-ms-button="${refocus.current}"]`)
        ?.focus({ preventScroll: true });
    refocus.current = null;
  });
  const save = (order: Key[]) => {
    if (order.join() !== saved.join()) onChange(row.order, order.join());
  };
  const drag = (event: R.PointerEvent<HTMLElement>) => {
    const current = press.current;
    if (!current || !rowRef.current || event.pointerId !== current.pointer) return;
    if (!current.order && Math.hypot(event.clientX - current.x, event.clientY - current.y) < DRAG_PX) return;
    // From the order on show, which is the one measured: two moves can come before the page is drawn again.
    const over = nearest(rowRef.current, current.key, event.clientX, event.clientY);
    current.order = over ? moved(order, current.key, order.indexOf(over)) : order;
    setDraft(current.order);
  };
  const release = (event: R.PointerEvent<HTMLElement>, keep: boolean) => {
    if (press.current?.pointer !== event.pointerId) return;
    const { order } = press.current;
    press.current = null;
    if (!order) return;
    // The click that ends a drag neither shows nor hides the button.
    dropped.current = true;
    window.setTimeout(() => {
      dropped.current = false;
    }, 0);
    setDraft(null);
    if (keep) save(order);
  };
  const separated = (key: Key, index: number) =>
    index > 0 && !!row.apart && (key === row.apart || order[index - 1] === row.apart);
  return (
    <div className="dirty-ui-field dirty-plugins-setting ms-screen-buttons-setting">
      <label id={`${id}-label`}>{label}</label>
      <div
        className={"dirty-ui-field-control ms-screen-buttons" + (draft ? " ms-screen-buttons-moving" : "")}
        role="group"
        aria-labelledby={`${id}-label`}
        aria-describedby={HELP_ID}
        ref={rowRef}
      >
        {saved.map(key => {
          const look = looks[key],
            name = row.settings[key],
            place = order.indexOf(key);
          return (
            <React.Fragment key={key}>
              {separated(key, place) && (
                <span className="ms-pane-separator" style={{ order: place * 2 }} aria-hidden="true" />
              )}
              <button
                type="button"
                className={
                  "ms-screen-button-choice" + (draft && press.current?.key === key ? " ms-dragged-button" : "")
                }
                style={{ order: place * 2 + 1 }}
                data-ms-button={key}
                aria-pressed={shown.includes(key)}
                aria-keyshortcuts="ArrowLeft ArrowRight"
                title={settings.find(entry => entry.name === name)?.description}
                onPointerDown={event => {
                  if (event.button !== 0 || press.current) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  press.current = { key, pointer: event.pointerId, x: event.clientX, y: event.clientY, order: null };
                }}
                onPointerMove={drag}
                onPointerUp={event => release(event, true)}
                onPointerCancel={event => release(event, false)}
                onLostPointerCapture={event => release(event, false)}
                onKeyDown={event => {
                  const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
                  if (!step || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
                  event.preventDefault();
                  const to = saved.indexOf(key) + step;
                  if (to < 0 || to >= saved.length) return;
                  refocus.current = key;
                  save(moved(saved, key, to));
                }}
                onClick={() => {
                  if (!dropped.current) onChange(name, !shown.includes(key));
                }}
              >
                <span className="ms-screen-button-icon" aria-hidden="true">
                  <DirtyPlugins.react.Glyph icon={look.icon && icon(look.icon)} fallback={look.fallback} />
                  {look.next && (
                    <span className="ms-performer-next-mark">
                      <DirtyPlugins.react.Glyph icon={icon("next")} fallback="›" />
                    </span>
                  )}
                </span>
                <span className="ms-screen-button-name">{look.name}</span>
              </button>
            </React.Fragment>
          );
        })}
      </div>
      {help && (
        <p className="dirty-ui-field-help" id={HELP_ID}>
          {help}
        </p>
      )}
    </div>
  );
}

/** The buttons at the top left of every screen. */
export const ScreenButtonsSetting = (props: SettingControlProps) => (
  <ButtonsSetting
    {...props}
    id="dirty-plugin-multiscreen-screen-buttons"
    label="Buttons on every screen"
    looks={SCREEN_LOOKS}
    row={SCREEN_BUTTONS}
    help="Click a button to show or hide it, or drag it to another place. Hidden buttons are crossed out."
  />
);
/** The player's own buttons at the top right. */
export const CornerButtonsSetting = (props: SettingControlProps) => (
  <ButtonsSetting
    {...props}
    id="dirty-plugin-multiscreen-corner-buttons"
    label="Buttons at the top right"
    looks={CORNER_LOOKS}
    row={CORNER_BUTTONS}
  />
);
