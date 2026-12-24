import { docsCaptureEnabled } from "../domain/filters";
import { React, hub, ui } from "../runtime";
import { getSaveStatus, getSaveStatusRevision, scheduleStatsSettingsSave, subscribeSaveStatus } from "../settings";
import type * as R from "react";
import type { StateProps } from "../props";
import type { ChartInstance } from "../types";
const SAVED_MESSAGE_MS = 2500;

export function StatsSaveStatus(): R.ReactElement | null {
  const [revision, setRevision] = React.useState(getSaveStatusRevision());
  const status = getSaveStatus(),
    saved = status.state === "saved";
  // "Saved" is news for a moment; pending, invalid and failed saves stay until they change.
  const [seen, setSeen] = React.useState(saved ? revision : -1);
  React.useEffect(() => {
    const listener = () => {
      setRevision(getSaveStatusRevision());
    };
    const unsubscribe = subscribeSaveStatus(listener);
    return () => {
      unsubscribe();
    };
  }, [setRevision]);
  React.useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSeen(revision), SAVED_MESSAGE_MS);
    return () => window.clearTimeout(timer);
  }, [saved, revision]);
  if (!status.message || (saved && seen === revision)) return null;
  return (
    <div className="dirty-stats-save-feedback">
      <hub.react.SaveStatus {...getSaveStatus()} />
      {getSaveStatus().state === "error" ? (
        <hub.react.Button compact={true} onClick={scheduleStatsSettingsSave}>
          Retry
        </hub.react.Button>
      ) : null}
    </div>
  );
}

// The hub always provides ui.StateView (the runtime check requires it).
export function StatsState(props: StateProps): R.ReactElement | null {
  return (
    <ui.StateView
      actions={props.actions}
      className={props.className}
      detail={props.detail}
      role={props.role}
      title={props.title}
    />
  );
}

/** Documentation capture blurs every picture and video while a Stats page is open, also in dialogs and hover cards. */
export function CaptureBlur(): null {
  const capture = docsCaptureEnabled(window.location.search);
  React.useLayoutEffect(() => {
    if (!capture) return;
    const { classList } = document.documentElement;
    classList.add("dirty-stats-capture");
    return () => classList.remove("dirty-stats-capture");
  }, [capture]);
  return null;
}

export function download(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function refreshButton(loading: boolean, refresh: () => void) {
  return (
    <button className="btn btn-secondary dirty-ui-button" disabled={loading} onClick={refresh}>
      Refresh
    </button>
  );
}

/** The top of a page without filters: the page menu, any actions of its own and Refresh. */
export function pageHeading(selector: R.ReactNode, loading: boolean, refresh: () => void, actions?: R.ReactNode) {
  return (
    <div className="dirty-stats-dashboard-heading">
      {selector}
      <div className="dirty-stats-actions dirty-ui-control-row">
        {actions}
        {refreshButton(loading, refresh)}
      </div>
    </div>
  );
}

export function pageToolbar(summary: string, loading: boolean, refresh: () => void) {
  return (
    <div className="dirty-stats-toolbar">
      <span className="dirty-stats-summary" role="status">
        {summary}
      </span>
      {refreshButton(loading, refresh)}
    </div>
  );
}

export function exportButton(chartRef: R.MutableRefObject<ChartInstance | null>, filename: string, disabled?: boolean) {
  return (
    <button
      className="btn btn-secondary dirty-ui-button dirty-stats-export"
      disabled={disabled}
      onClick={() => {
        if (chartRef.current) download(chartRef.current.getDataURL({ type: "png", pixelRatio: 2 }), filename);
      }}
    >
      Export PNG
    </button>
  );
}

export function chartImage(node: R.RefObject<HTMLDivElement>, className: string, label: string) {
  return <div ref={node} className={className} role="img" aria-label={label} />;
}
