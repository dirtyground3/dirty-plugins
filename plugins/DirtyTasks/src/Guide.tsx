import { React, ui } from "./runtime";
import { RUN_MODES, type RunMode } from "./execution";
import type { TaskTab } from "./history";

/** One stop: where the bubble points, on which tab, and whether that button is pressed to go on. */
interface Stop {
  tab: TaskTab;
  target: string;
  text: string;
  press?: boolean;
  /** Choices explained in the bubble: the browser draws a select's own list, which a page cannot hold open. */
  list?: [label: string, detail: string][];
}
const MODE_DETAILS: Record<RunMode, string> = {
  manual: "Only when you start it.",
  scan: "For the scenes each Scan adds or changes.",
  identify: "For the scenes each Identify changes.",
  schedule: "At the time and on the days you choose.",
};
const PROFILE_TYPES: Stop["list"] = [
  ["Video", "Changes the quality, size or codec."],
  ["Audio only", "Converts sound that browsers cannot play. The picture stays the same."],
  ["Repair", "Looks for damage and fixes only the damaged videos."],
];
const STOPS: Stop[] = [
  {
    tab: "organization",
    target: "#dirty-tasks-panel-organization .dirty-ui-row-summary",
    text: "Sorts your videos into folders. Rename files works the same way.",
    press: true,
  },
  {
    tab: "organization",
    target: ".dirty-tasks-organization-variable-menu .dropdown-toggle",
    text: "Folders are named after details of your scenes.",
    press: true,
  },
  {
    tab: "organization",
    target: ".dirty-tasks-organization-variable-menu .dropdown-menu.show",
    text: "Pick any of these: studio, date, performer and more.",
  },
  {
    tab: "organization",
    target: "#dirty-tasks-panel-organization .dirty-tasks-guide-preview",
    text: "Shows every change first. Nothing moves until you confirm.",
  },
  {
    tab: "organization",
    target: "#dirty-tasks-panel-organization .dirty-tasks-trigger",
    text: "Choose when it runs:",
    list: RUN_MODES.map(mode => [mode.label, MODE_DETAILS[mode.value as RunMode]]),
  },
  {
    tab: "organization",
    target: "#dirty-tasks-tab-encoding",
    text: "Makes smaller or repaired copies of your videos.",
    press: true,
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding > .dirty-ui-row-list .dirty-ui-row-summary",
    text: "A rule picks the videos, such as those with a high bitrate.",
    press: true,
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding > .dirty-ui-row-list .dirty-ui-row-editor",
    text: "Set which videos, and what kind of copy to make. New encodings are added to the same scene by default. You can delete the originals manually in a second step.",
  },
  {
    tab: "encoding",
    target: "#dirty-tasks-panel-encoding .dirty-tasks-trigger",
    text: "Each rule has the same choice of when to run.",
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding-profiles > summary",
    text: "Profiles say how the copies are made. Each rule uses one.",
    press: true,
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding-profiles .dirty-ui-row-summary",
    text: "Use these as they are, change them or add your own.",
    press: true,
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding-profiles .dirty-tasks-encoding-segments",
    text: "Each profile does one of these:",
    list: PROFILE_TYPES,
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding-profiles .dirty-ui-row-editor",
    text: "Set the quality, resolution and codec here. Every rule with this profile uses them.",
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding-profiles .dirty-tasks-encoding-advanced > summary",
    text: "There is more here, already set to suit most videos.",
    press: true,
  },
  {
    tab: "encoding",
    target: ".dirty-tasks-encoding-profiles .dirty-tasks-encoding-advanced > .dirty-tasks-encoding-rows",
    text: "Encoder chooses the graphics card or CPU. If you know FFmpeg, you can add your own options too.",
  },
  {
    tab: "encoding",
    target: "#dirty-tasks-tab-tags",
    text: "Fills in scene tags and performer details for you.",
    press: true,
  },
  {
    tab: "tags",
    target: "#dirty-tasks-organization-updateTags-source",
    text: "Choose where they come from, such as StashDB.",
  },
  {
    tab: "tags",
    target: "#dirty-tasks-tab-backup",
    text: "Saves your Stash data, but not the videos. By default, every Monday.",
    press: true,
  },
  {
    tab: "backup",
    target: "#dirty-tasks-panel-backup .dirty-tasks-folder-actions",
    text: "Pick a folder on another disk, then press Back up now.",
  },
];
// A stop whose button is not on the page, such as a rule when there are none, is passed over after this many frames.
const MISSING_FRAMES = 60;
const EDGE = 12;
const GAP = 14;
// Stash's bar covers the top of the page.
const BAR = 80;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const find = (stop: Stop) => document.querySelector<HTMLElement>(stop.target);
/** Whether what a button opens is open; undefined for one that opens nothing, such as a tab. */
function expanded(target: HTMLElement) {
  if (target.tagName === "SUMMARY") return (target.parentElement as HTMLDetailsElement).open;
  const value = target.getAttribute("aria-expanded");
  return value === null ? undefined : value === "true";
}

/** Puts the bubble below its button, or above it when there is no room, and inside the window. */
export function placeBubble(
  target: Pick<DOMRect, "left" | "top" | "bottom" | "width">,
  bubble: { width: number; height: number },
  view: { width: number; height: number },
) {
  const middle = target.left + target.width / 2;
  const left = clamp(middle - bubble.width / 2, EDGE, Math.max(EDGE, view.width - EDGE - bubble.width));
  const arrow = clamp(middle - left, EDGE + 8, bubble.width - EDGE - 8);
  const below = target.bottom + GAP,
    above = target.top - GAP - bubble.height,
    lowest = view.height - EDGE - bubble.height;
  if (below > lowest && above >= EDGE && above <= lowest) return { left, top: above, arrow, side: "above" };
  return { left, top: clamp(below, EDGE, Math.max(EDGE, lowest)), arrow, side: below > lowest ? "over" : "below" };
}

/**
 * Walks through the page itself: a bubble points at a button, and going on presses that button, so tabs, rows and
 * menus open for real. Only that button can be clicked, so looking around never changes a setting.
 */
export function Guide({ active, select, onClose }: { active: TaskTab; select(tab: TaskTab): void; onClose(): void }) {
  const [index, setIndex] = React.useState(() => STOPS.findIndex(stop => stop.tab === active));
  const start = React.useRef(active);
  const direction = React.useRef(1);
  const opened = React.useRef<HTMLElement[]>([]);
  const target = React.useRef<HTMLElement | null>(null);
  const shade = React.useRef<HTMLDivElement>(null);
  const ring = React.useRef<HTMLDivElement>(null);
  const bubble = React.useRef<HTMLDivElement>(null);
  const next = React.useRef<HTMLButtonElement>(null);
  const stop = STOPS[index];
  // Leaves the page as it was: what the guide opened closes again.
  function finish() {
    for (const button of opened.current.reverse()) if (button.isConnected && expanded(button)) button.click();
    select(start.current);
    onClose();
  }
  function move(by: number) {
    let to = index + by;
    // A menu that has closed again cannot be shown when going back.
    while (by < 0 && to > 0 && !find(STOPS[to])) to--;
    if (to >= STOPS.length) return finish();
    if (to < 0) return;
    direction.current = by;
    select(STOPS[to].tab);
    setIndex(to);
  }
  function goOn() {
    const button = target.current;
    // After this click has ended, because a click elsewhere closes an open menu.
    if (stop.press && button && !expanded(button)) window.setTimeout(() => button.click(), 0);
    else move(1);
  }
  React.useEffect(() => {
    let frame = 0,
      missing = 0,
      size = "";
    function pressed() {
      if (target.current && expanded(target.current) === false) opened.current.push(target.current);
      move(1);
    }
    function release() {
      target.current?.removeEventListener("click", pressed);
      target.current = null;
    }
    function follow() {
      frame = window.requestAnimationFrame(follow);
      const found = find(stop);
      if (!found?.getClientRects().length) {
        if (++missing < MISSING_FRAMES) return;
        window.cancelAnimationFrame(frame);
        return move(index ? direction.current : 1);
      }
      // Not innerHeight, which grows for a moment on phones while a menu opens past the edge.
      const page = document.documentElement;
      const view = { width: page.clientWidth, height: page.clientHeight };
      const box = bubble.current!;
      if (found !== target.current) {
        release();
        target.current = found;
        if (stop.press) found.addEventListener("click", pressed);
        box.style.visibility = "visible";
        next.current?.focus({ preventScroll: true });
        size = "";
      }
      // A new stop, or a window that changed its size: show the button with room for its bubble below.
      if (size !== view.width + "x" + view.height) {
        size = view.width + "x" + view.height;
        const { top, bottom, height } = found.getBoundingClientRect();
        const free = view.height - height - GAP - box.offsetHeight;
        if (top < BAR || bottom + GAP + box.offsetHeight + EDGE > view.height)
          window.scrollBy(0, top - Math.max(BAR, free / 2));
      }
      const rect = found.getBoundingClientRect();
      const place = placeBubble(rect, { width: box.offsetWidth, height: box.offsetHeight }, view);
      box.style.transform = "translate(" + Math.round(place.left) + "px," + Math.round(place.top) + "px)";
      box.style.setProperty("--dirty-tasks-guide-arrow", Math.round(place.arrow) + "px");
      box.dataset.side = place.side;
      const hole = { left: rect.left - 4, top: rect.top - 4, width: rect.width + 8, height: rect.height + 8 };
      Object.assign(ring.current!.style, {
        left: hole.left + "px",
        top: hole.top + "px",
        width: hole.width + "px",
        height: hole.height + "px",
      });
      ring.current!.dataset.press = String(Boolean(stop.press) && !expanded(found));
      shade.current!.style.clipPath =
        `path(evenodd,"M0 0H${view.width + 50}V${view.height}H0ZM${hole.left} ${hole.top}` +
        `h${hole.width}v${hole.height}h${-hole.width}Z")`;
    }
    follow();
    return () => {
      window.cancelAnimationFrame(frame);
      release();
    };
  }, [index]);
  return (
    <ui.Dialog
      className="dirty-tasks-guide-dialog"
      backdropClassName="dirty-tasks-guide-layer"
      backdrop={
        <React.Fragment>
          <div ref={shade} className="dirty-tasks-guide-shade" />
          <div ref={ring} className="dirty-tasks-guide-ring" />
        </React.Fragment>
      }
      ariaLabel="How DirtyTasks works"
      onClose={finish}
    >
      <div ref={bubble} className="dirty-ui-dialog dirty-tasks-guide">
        <ui.IconButton compact className="dirty-tasks-guide-close" ariaLabel="Close" fallback="×" onClick={finish} />
        <div role="status">
          <p>{stop.text}</p>
          {stop.list && (
            <ul className="dirty-tasks-guide-list">
              {stop.list.map(([label, detail]) => (
                <li key={label}>
                  <strong>{label}</strong>
                  <span>{detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="dirty-tasks-guide-actions">
          <span className="dirty-tasks-guide-count">{index + 1 + " of " + STOPS.length}</span>
          {index > 0 && (
            <ui.Button compact tone="quiet" onClick={() => move(-1)}>
              Back
            </ui.Button>
          )}
          <ui.Button compact tone="primary" buttonRef={next} onClick={goOn}>
            {index === STOPS.length - 1 ? "Done" : "Next"}
          </ui.Button>
        </div>
      </div>
    </ui.Dialog>
  );
}
