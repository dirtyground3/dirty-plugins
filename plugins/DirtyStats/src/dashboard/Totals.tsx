import { metric } from "./Chart";
import { libraryTotals } from "../domain/totals";
import { React } from "../runtime";
import type { LibraryStats } from "../types";

export function LibraryTotals(props: { stats: LibraryStats }) {
  return (
    <div className="dirty-stats-dashboard-totals">
      {libraryTotals(props.stats).map(total => (
        <React.Fragment key={total.label}>{metric(total.label, total.value)}</React.Fragment>
      ))}
    </div>
  );
}
