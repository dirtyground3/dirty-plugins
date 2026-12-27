import { useDisplay } from "../display";
import { foldButtons, foldEntries } from "../menu";
import { PluginApi, React } from "../runtime";

/**
 * Pages that do not fit in the menu bar wait behind this button, where Stash would push the buttons beside
 * them off the screen. The entries stay the ones Stash and other plugins made; they only wrap to a new row.
 */
export function MenuMore() {
  const button = React.useRef<HTMLButtonElement>(null);
  const [folded, setFolded] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const display = useDisplay();

  React.useLayoutEffect(() => {
    const list = button.current?.parentElement;
    if (!list) return;
    const bar = list.closest<HTMLElement>(".top-nav");
    const measure = () => {
      if (bar) foldButtons(bar);
      setFolded(foldEntries(list, button.current!));
    };
    measure();
    const size = new ResizeObserver(measure);
    size.observe(list);
    if (bar) size.observe(bar);
    // Some plugins put their entry in the bar themselves.
    const added = new MutationObserver(measure);
    added.observe(list, { childList: true });
    return () => {
      size.disconnect();
      added.disconnect();
    };
  }, [display]);

  React.useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!button.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const Icon = PluginApi.libraries.ReactFontAwesome?.FontAwesomeIcon;
  const dots = PluginApi.libraries.FontAwesomeSolid?.faEllipsis;
  return (
    <button
      type="button"
      ref={button}
      className="btn minimal dui-menu-more"
      hidden={!folded}
      aria-label="More pages"
      aria-expanded={folded && open}
      title="More pages"
      onClick={() => setOpen(!open)}
    >
      {Icon && dots ? <Icon icon={dots} /> : "…"}
    </button>
  );
}
