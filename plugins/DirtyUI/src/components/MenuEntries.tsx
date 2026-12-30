import type { KeyboardEvent, PointerEvent } from "react";
import { inOrder, moveEntry, withButtons, type MenuEntry } from "../menu";
import type { PluginButton } from "../pluginButtons";
import { React, ui } from "../runtime";
import { lines } from "../settings";
import { DONATE, DonateDialog } from "./DonateDialog";

function EntryIcon({ icon }: { icon: Element }) {
  const show = React.useCallback((holder: HTMLElement | null) => holder?.replaceChildren(icon), [icon]);
  return <span className="dui-entry-icon" aria-hidden="true" ref={show} />;
}

interface MenuEntriesProps {
  /** The entries of each part of the bar; an entry stays in its part. */
  read(): MenuEntry[][];
  /** Changes with the icons in the bar, which are then read again. */
  look?: string;
  /** Selectors, one per line: the hidden entries, and the order the entries were put in. */
  hidden: string;
  order: string;
  onHide(hidden: string): void;
  onOrder(order: string): void;
  /** The Dirty plugins' buttons, which are listed also while their plugin leaves them out of the bar. */
  buttons?: PluginButton[];
  /** Shows a button that its plugin leaves out. */
  onTurnOn?(button: PluginButton): void;
}

/** Every entry of a bar with its icon and name: a click hides or shows it, dragging moves it. */
export function MenuEntries(props: MenuEntriesProps) {
  const { read, look, hidden, order, onHide, onOrder, buttons = [], onTurnOn } = props;
  const [parts, setParts] = React.useState(read);
  React.useEffect(() => setParts(read()), [look]);
  const [moving, setMoving] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  // The closed hand stays wherever the pointer goes while it holds an entry.
  React.useEffect(() => {
    document.documentElement.classList.toggle("dui-dragging", Boolean(moving));
    return () => document.documentElement.classList.remove("dui-dragging");
  }, [moving]);
  const dragged = React.useRef(false);
  const off = lines(hidden);
  const groups = withButtons(parts, buttons).map(group => inOrder(group, lines(order)));
  const latest = React.useRef({ groups, order });
  latest.current = { groups, order };

  function move(selector: string, target: string) {
    const { groups, order } = latest.current;
    onOrder(moveEntry(groups, lines(order), selector, target).join("\n"));
  }

  /** Follows the pointer until it lets go; an entry takes the other one's place once past its middle. */
  function follow(down: PointerEvent, { selector, fixed }: MenuEntry) {
    dragged.current = false;
    if (down.button || fixed) return;
    const onMove = (event: globalThis.PointerEvent) => {
      if (!dragged.current && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) return;
      dragged.current = true;
      setMoving(selector);
      const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-entry]");
      const group = latest.current.groups.find(entries => entries.some(entry => entry.selector === selector))!;
      const from = group.findIndex(entry => entry.selector === selector);
      const to = group.findIndex(entry => entry.selector === over?.dataset.entry);
      if (!over || to < 0 || to === from) return;
      const { left, width } = over.getBoundingClientRect();
      if (event.clientX > left + width / 2 === to > from) move(selector, group[to].selector);
    };
    const onEnd = () => {
      setMoving("");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function onKeyDown(event: KeyboardEvent, group: MenuEntry[], index: number) {
    const offset = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!offset) return;
    event.preventDefault();
    const next = group[index + offset];
    if (next) move(group[index].selector, next.selector);
  }

  return (
    <React.Fragment>
      {groups.map((group, row) => (
        <div className="dui-chips" key={row}>
          {group.map(({ selector, name, icon, fixed, button }, index) => {
            const leftOut = buttons.find(button => button.selector === selector && !button.on);
            const shown = !leftOut && !off.includes(selector);
            return (
              <button
                type="button"
                key={selector}
                data-entry={selector}
                className={
                  "dui-chip dui-entry" +
                  (fixed ? " dui-entry-fixed" : "") +
                  (moving === selector ? " dui-entry-moving" : "")
                }
                aria-pressed={shown}
                onPointerDown={event => follow(event, group[index])}
                onKeyDown={event => onKeyDown(event, group, index)}
                onClick={() => {
                  // Letting go after dragging is not a click.
                  if (dragged.current) return;
                  if (leftOut) return onTurnOn?.(leftOut);
                  if (shown && selector === DONATE) setAsking(true);
                  onHide((shown ? [...off, selector] : off.filter(other => other !== selector)).join("\n"));
                }}
              >
                {icon && <EntryIcon icon={icon} />}
                {button && (
                  <span className="dui-entry-icon">
                    <ui.NavIcon name={button.icon} />
                  </span>
                )}
                {name}
              </button>
            );
          })}
        </div>
      ))}
      {asking && <DonateDialog onClose={() => setAsking(false)} />}
    </React.Fragment>
  );
}
