import { useDisplay } from "../display";
import { openList, readNextPage } from "../endless";
import { returningTo } from "../goingBack";
import { React } from "../runtime";

/** How far ahead of the end the next page is read, so scrolling does not wait for it. */
const AHEAD = "1200px 0px";
/** In columns the shapes of its pictures have to be known as well before they come into view. */
const AHEAD_IN_COLUMNS = "3000px 0px";

/** Stash's tables scroll in a box of their own. What is below that is always in view, so there the last row is the end. */
const TABLE = ".table-list";
const lastRow = (end: Element | null) => end?.previousElementSibling?.querySelector(TABLE + " tbody > :last-child");

/** The end of a list. While it is near, the next page joins the list instead of taking its place. */
export function Endless({ name }: { name: string }) {
  const { filterEndless, sceneView, performerView } = useDisplay();
  const view = { FindScenes: sceneView, FindPerformers: performerView }[name];
  const end = React.useRef<HTMLDivElement>(null);
  const reading = React.useRef(false);
  // The filter whose next page brought nothing new or failed, so it is not asked for again and again.
  const [stopped, setStopped] = React.useState<{ list: string; error: boolean } | null>(null);
  const [isTable, setIsTable] = React.useState(false);
  const list = filterEndless ? openList({ name }) : null;
  const key = JSON.stringify(list?.query.variables);
  const more = Boolean(list && list.read < list.total && stopped?.list !== key);
  // After every change of the list: a fresh observer tells whether the end is still near.
  React.useEffect(() => {
    const row = lastRow(end.current);
    setIsTable(Boolean(row));
    if (!more || !end.current) return;
    function read() {
      const now = reading.current ? null : openList({ name });
      if (!now) return;
      reading.current = true;
      readNextPage(now, returningTo())
        .then(
          added => !added && setStopped({ list: key, error: false }),
          error => {
            console.error("DirtyUI could not read the next page", error);
            setStopped({ list: key, error: true });
          },
        )
        .finally(() => (reading.current = false));
    }
    const observer = new IntersectionObserver(seen => seen.some(entry => entry.isIntersecting) && read(), {
      root: row?.closest(TABLE),
      rootMargin: view === "masonry" ? AHEAD_IN_COLUMNS : AHEAD,
    });
    observer.observe(row || end.current);
    // The way back to a card farther down does not start with waiting for the end to come near.
    if (returningTo() >= list!.read) read();
    return () => observer.disconnect();
  });
  if (!list) return null;
  return (
    <div className="dui-endless" ref={end}>
      {stopped?.error && stopped.list === key ? (
        <button type="button" className="btn btn-secondary" onClick={() => setStopped(null)}>
          The next page did not load. Try again
        </button>
      ) : (
        // Below a table this is in view all the time, not only while a page is being read.
        more && !isTable && "Loading more…"
      )}
    </div>
  );
}
