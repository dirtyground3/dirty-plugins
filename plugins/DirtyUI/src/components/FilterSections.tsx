import type { ReactNode } from "react";
import { FILTER_SECTIONS } from "../filters";
import { PluginApi, React } from "../runtime";

/** Marks one of Stash's sidebar filters with what it filters by; its heading is all that tells. */
function FilterSection({ children }: { children: ReactNode }) {
  const intl = PluginApi.libraries.Intl.useIntl();
  const holder = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const heading = holder.current?.querySelector(".collapse-header")?.textContent?.trim();
    const id = heading && FILTER_SECTIONS.find(id => intl.formatMessage({ id }) === heading);
    if (id) holder.current!.dataset.duiFilter = id;
  }, [intl]);
  return <div ref={holder}>{children}</div>;
}

/** Stash's filters for the open list, in a column whose order the settings can change. */
export function FilterSections({ children }: { children?: ReactNode }) {
  return (
    <div className="dui-filter-sections">
      {React.Children.map(children, section => section && <FilterSection>{section}</FilterSection>)}
    </div>
  );
}
