import { useDisplay } from "../display";
import { leaveMenuBar, PAGE_FILTERS, placeFilters } from "../filterPlace";
import { React } from "../runtime";

/** Below this width Stash folds its menu, and the menu bar has its own choice. */
const isPhone = () => window.matchMedia("(max-width: 1199.98px)").matches;

/** Keeps the filter bar of a list page in the menu bar where the user wants it there. */
export function FilterPlace() {
  const display = useDisplay();
  const [filters, setFilters] = React.useState<HTMLElement | null>(null);
  // Stash builds the bar with the list this stands beside, so every change of that may bring one.
  React.useLayoutEffect(() => setFilters(document.querySelector<HTMLElement>(PAGE_FILTERS)));

  React.useLayoutEffect(() => {
    const menu = document.querySelector<HTMLElement>(".top-nav");
    const { menuFilters, menuPhoneFilters, filterAlign } = display;
    if (!menu || !filters || ![menuFilters, menuPhoneFilters].includes("menu")) return;
    const place = () => {
      const phone = isPhone();
      if ((phone ? menuPhoneFilters : menuFilters) !== "menu") return leaveMenuBar();
      placeFilters(menu, filters, filterAlign === "center", phone);
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(menu);
    menu.querySelectorAll(".navbar-nav").forEach(part => size.observe(part));
    // The bar has other buttons while something is selected, and wider ones for a longer name.
    const change = new MutationObserver(place);
    change.observe(filters, { attributeFilter: ["class"], characterData: true, childList: true, subtree: true });
    return () => {
      size.disconnect();
      change.disconnect();
      leaveMenuBar();
    };
  }, [display, filters]);
  return null;
}
