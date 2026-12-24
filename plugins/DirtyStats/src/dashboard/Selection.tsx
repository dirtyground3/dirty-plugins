import { State } from "./Chart";
import { DashboardFilterDialog } from "./Filter";
import { useNativeCard } from "./useNativeCard";
import { PerformerCards, SceneCards } from "../components/Cards";
import { NO_FILTER, docsCaptureEnabled } from "../domain/filters";
import { React } from "../runtime";
import type * as R from "react";
import type { DashboardSelection } from "../types";

/** The scenes or performers behind a clicked part of a chart, as Stash's own cards. */
export function SelectionDialog(props: { selection: DashboardSelection; onClose(): void }): R.ReactElement | null {
  const { selection } = props,
    scenes = selection.entity === "scenes",
    docsCapture = docsCaptureEnabled(window.location.search);
  const { ready, error } = useNativeCard(
    scenes ? "SceneList" : "Performers",
    scenes ? "SceneCard" : "PerformerCard",
    !docsCapture,
  );
  const rows = React.useMemo(() => selection.ids.map(id => ({ id })), [selection]);
  return (
    <DashboardFilterDialog
      labelId="dirty-stats-selection-dialog"
      title={selection.title}
      closeLabel={"Close " + selection.entity}
      onClose={props.onClose}
    >
      {error ? (
        <State title={"Could not load " + selection.entity} detail={error} role="alert" />
      ) : !ready && !docsCapture ? (
        <State title={"Loading " + selection.entity + "…"} />
      ) : scenes ? (
        <SceneCards scenes={rows} filter={NO_FILTER} />
      ) : (
        <PerformerCards performers={rows} filter={NO_FILTER} />
      )}
    </DashboardFilterDialog>
  );
}
