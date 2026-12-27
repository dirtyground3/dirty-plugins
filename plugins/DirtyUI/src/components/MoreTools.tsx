import { PluginApi, React } from "../runtime";

/** The bar above a list; one in a dialog stays as Stash made it. */
const BAR = '.filtered-list-toolbar:not([role="dialog"] *)';

/**
 * On phones the bar above a list is one row: the search, the filters, and this button, which opens the rest below
 * them. The tools stay the ones Stash and other plugins made; filters.css only shows them or not.
 */
export function MoreTools() {
  const beside = React.useRef<HTMLSpanElement>(null);
  const [bar, setBar] = React.useState<HTMLElement | null>(null);
  const [open, setOpen] = React.useState(false);
  // Stash builds the bar with the list this stands beside, so every change of that may bring one.
  React.useLayoutEffect(() => setBar(beside.current?.parentElement?.querySelector<HTMLElement>(BAR) || null));
  React.useLayoutEffect(() => {
    bar?.toggleAttribute("data-dui-open", open);
  }, [bar, open]);

  const Icon = PluginApi.libraries.ReactFontAwesome?.FontAwesomeIcon;
  const arrow = PluginApi.libraries.FontAwesomeSolid?.faChevronDown;
  const label = open ? "Fewer tools" : "More tools";
  const button = (
    <button
      type="button"
      className="btn btn-secondary dui-more-tools"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={() => setOpen(!open)}
    >
      {Icon && arrow ? <Icon icon={arrow} /> : "⌄"}
    </button>
  );
  return (
    <React.Fragment>
      <span ref={beside} hidden />
      {bar && PluginApi.ReactDOM.createPortal(button, bar)}
    </React.Fragment>
  );
}
