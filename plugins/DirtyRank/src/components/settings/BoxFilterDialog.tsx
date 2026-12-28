import { BOX_PRESETS, boxFilterKey, boxFilterLabel, serializeBoxFilter } from "../../domain/boxes";
import { DirtyPlugins, PluginApi, React, documentationCapture, ui } from "../../runtime";
import { RankButton } from "../Primitives";
import type * as R from "react";
import type { PerformerFilter, RankBox, RankBoxFilter } from "../../types";

const listeners = new Map<string, (filter: RankBoxFilter) => void>();
let nextOwner = 0;

/** Stands in for the native performer list of a box filter dialog and reports its filter. */
export function BoxFilterCapture(props: { owner: string; filter: PerformerFilter }): R.JSX.Element | null {
  const value = serializeBoxFilter(props.filter);
  const key = JSON.stringify(value);
  React.useEffect(() => {
    listeners.get(props.owner)?.(value);
  }, [props.owner, key]);
  return null;
}

/**
 * Stash's own search, filter and saved-filter controls for the performers of a box. They start
 * from the box's filter or a chosen preset; "Use filter" keeps their latest selection.
 */
export function BoxFilterDialog(props: {
  box: RankBox;
  onApply(filter: RankBoxFilter): void;
  onClose(): void;
}): R.JSX.Element | null {
  const [owner] = React.useState(() => "dirty-rank-box-filter-" + ++nextOwner);
  // The native controls read their start only when they mount; a preset mounts them again.
  const [start, setStart] = React.useState(() => ({ filter: props.box.filter, version: 0 }));
  const [selection, setSelection] = React.useState(props.box.filter);
  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState("");
  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    let active = true;
    listeners.set(owner, filter => {
      if (active) setSelection(filter);
    });
    DirtyPlugins.native
      .ensureComponents("Performers", ["FilteredPerformerList"])
      .then(() => {
        if (active) setReady(true);
      })
      .catch(caught => {
        if (active) setError(caught.message || String(caught));
      });
    return () => {
      active = false;
      listeners.delete(owner);
    };
  }, []);
  const MemoryRouter = PluginApi.libraries.ReactRouterDOM.MemoryRouter;
  const changed = boxFilterKey(selection) !== boxFilterKey(props.box.filter);
  return (
    <ui.Dialog
      open={true}
      id="dirty-rank-box-filter-dialog"
      backdropClassName="dirty-ui-native-filter-overlay"
      className="dirty-ui-native-filter-dialog dirty-ui-panel"
      ariaLabel={"Performers in " + props.box.name}
      initialFocusRef={closeRef}
      allowNativePopup={true}
      onClose={props.onClose}
    >
      <h2>{"Performers in " + props.box.name}</h2>
      <div className="dirty-rank-box-presets dirty-ui-control-row" role="group" aria-label="Gender presets">
        <span>Presets</span>
        {BOX_PRESETS.map(preset => (
          <RankButton
            key={preset.id}
            compact={true}
            pressed={boxFilterKey(selection) === boxFilterKey(preset.filter)}
            onClick={() => {
              setStart(current => ({ filter: preset.filter, version: current.version + 1 }));
              setSelection(preset.filter);
            }}
          >
            {preset.name}
          </RankButton>
        ))}
      </div>
      {error ? (
        <ui.StateView title="Stash filters unavailable" detail={error} />
      ) : !ready ? (
        <ui.StateView title="Loading Stash filters…" />
      ) : documentationCapture() ? (
        <p role="note">Native filter results are hidden while capturing documentation.</p>
      ) : (
        <div className="dirty-ui-native-filter">
          <MemoryRouter
            key={start.version}
            initialEntries={[{ pathname: "/performers", search: "?" + start.filter.query }]}
          >
            <PluginApi.components.FilteredPerformerList
              alterQuery={true}
              extraCriteria={{ dirtyRankBoxFilter: owner }}
            />
          </MemoryRouter>
        </div>
      )}
      <p role="status" aria-live="polite">
        {"Selection: " + boxFilterLabel(selection)}
      </p>
      <div className="dirty-ui-control-row">
        <RankButton buttonRef={closeRef} onClick={props.onClose}>
          Cancel
        </RankButton>
        <RankButton
          tone="primary"
          disabled={!changed}
          onClick={() => {
            props.onApply(selection);
            props.onClose();
          }}
        >
          Use filter
        </RankButton>
      </div>
    </ui.Dialog>
  );
}
