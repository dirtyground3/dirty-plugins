import { React, ui } from "../../runtime";
import { bytes, sizeComparison, timeLeft } from "../domain/rules";
import { OperationTable } from "./OperationTable";
import { RunFileActions } from "./RunFileActions";
import { LiveProgress } from "./LiveProgress";
import { FINISHED } from "../domain/workflow";
import type { ReactNode } from "react";
import type { Act, WorkflowRecord } from "../types";
export interface ResultsProps {
  kind: "preview" | "run";
  record: WorkflowRecord;
  title: string;
  description: string;
  onPage(page: number): void;
  capture: boolean;
  excluded?: string[];
  onExclude?(id: string, remove: boolean): void;
  actions?: ReactNode;
  busy?: boolean;
  onFileAction?: Act;
}
export function Results(props: ResultsProps) {
  const { useState } = React;
  let record = props.record,
    counts = record.counts || {};
  const [showFiles, setShowFiles] = useState(false);
  let skipped = (counts.blocked || 0) + (counts.unchanged || 0) + (counts.manual || 0);
  let metrics =
    props.kind === "preview"
      ? [
          ["Ready", (counts.ready || 0) + (counts.ready === 1 ? " file" : " files")],
          ["Estimated size difference", bytes(record.estimatedSavings)],
          ["Skipped", String(skipped)],
        ]
      : [
          ["Done", (counts.completed || 0) + " of " + record.total],
          ["New files", record.addedBytes ? sizeComparison(record.addedBytes, record.originalBytes) : "—"],
          ["Failed", String(counts.failed || 0)],
        ];
  return (
    <ui.SettingsSection className="dirty-tasks-encoding-results" title={props.title} description={props.description}>
      {record.error && (
        <ui.StateView
          title={props.kind === "preview" ? "Planning failed" : "Encoding needs attention"}
          detail={props.capture ? "Details hidden" : record.error}
        />
      )}
      {props.kind === "run" && <LiveProgress record={record} capture={props.capture} />}
      {record.progress && !record.progress.active && (
        <div className="dirty-tasks-encoding-progress" role="status">
          <span>{record.progress.stage}</span>
          <progress max="1" value={record.progress.progress ?? undefined} />
          <span>
            {record.progress.progress == null
              ? "Working…"
              : Math.round(record.progress.progress * 100) +
                "%" +
                (record.progress.eta != null
                  ? " · " + timeLeft(record.progress.eta)
                  : props.kind === "preview"
                    ? " · estimating time left…"
                    : "")}
          </span>
        </div>
      )}
      {record.status !== "planning" && (
        <div className="dirty-tasks-encoding-metrics">
          {metrics.map(item => (
            <ui.Metric key={item[0]} label={item[0]} value={item[1]} />
          ))}
        </div>
      )}
      {props.kind === "preview" && skipped > 0 && (
        <div className="dirty-tasks-encoding-skipped">
          <span>{"Why " + skipped + (skipped === 1 ? " file was" : " files were") + " skipped"}</span>
          <ul>
            {(record.skipReasons || []).slice(0, 5).map(item => (
              <li key={item[0]}>
                <strong>{String(item[1])}</strong>
                {" " + item[0]}
              </li>
            ))}
          </ul>
          {(record.skipReasons || []).length > 5 && (
            <span className="dirty-tasks-encoding-muted">Show files for the rest.</span>
          )}
        </div>
      )}
      <div className="dirty-ui-control-row dirty-tasks-encoding-results-actions">
        {record.total > 0 && (
          <ui.Button
            tone="quiet"
            pressed={showFiles}
            onClick={() => {
              setShowFiles(!showFiles);
            }}
          >
            {showFiles ? "Hide files" : "Show files"}
          </ui.Button>
        )}
        <span className="dirty-ui-spacer" />
        {props.actions}
      </div>
      {props.kind === "run" && FINISHED.includes(record.status) && Boolean(counts.completed) && props.onFileAction && (
        <RunFileActions key={record.id} record={record} busy={Boolean(props.busy)} onAction={props.onFileAction} />
      )}
      {showFiles && (
        <OperationTable
          record={record}
          capture={props.capture}
          excluded={props.excluded}
          onExclude={props.onExclude}
          onPage={props.onPage}
        />
      )}
    </ui.SettingsSection>
  );
}
