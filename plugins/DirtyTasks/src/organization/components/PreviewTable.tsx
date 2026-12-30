import { React, hub } from "../../runtime";
import type { Operation } from "../types";
import type { Workflow } from "../workflow";
import { ruleLabel } from "./RuleList";
export function PreviewNotes({ operation }: { operation: Operation }) {
  const warnings = operation.warnings || [],
    blockedScenes = operation.blocked_scenes || [];
  if (hub.captureEnabled(window.location.search))
    return warnings.length || blockedScenes.length ? <span>Details hidden for documentation</span> : null;
  return (
    <div className="dirty-tasks-organization-notes">
      {warnings.map((warning, index) => (
        <div key={"warning-" + index}>{warning}</div>
      ))}
      {blockedScenes.length > 0 && (
        <div className="dirty-tasks-organization-blocked-scenes">
          <span>{blockedScenes.length === 1 ? "Blocked scene: " : "Blocked scenes: "}</span>
          {blockedScenes.map((scene, index) => (
            <React.Fragment key={scene.id}>
              {index > 0 && ", "}
              <a href={"/scenes/" + encodeURIComponent(scene.id)} title={"Open scene " + scene.id}>
                {scene.title || "Scene " + scene.id}
              </a>
            </React.Fragment>
          ))}
          {operation.blocked_scenes_total && ` and ${operation.blocked_scenes_total - blockedScenes.length} more`}
        </div>
      )}
    </div>
  );
}
export function PreviewTable({ operations, workflow }: { operations: Operation[]; workflow: Workflow }) {
  const docsCapture = hub.captureEnabled(window.location.search);
  const { moveRules, renameRules } = workflow.state.draft;
  if (!operations.length) return <p className="dirty-tasks-organization-empty">No operations match this filter.</p>;
  return (
    <div className="dirty-tasks-organization-preview-table-wrap dirty-ui-table-wrap">
      <table className="table table-sm dirty-tasks-organization-preview-table dirty-ui-table">
        <thead>
          <tr>
            <th>Status</th>
            <th>Current path</th>
            <th>Proposed path</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {operations.map(operation => (
            <tr key={operation.file_id} className={"dirty-tasks-organization-row-" + operation.status}>
              <td>
                <span className="badge dirty-ui-badge dirty-tasks-organization-status">{operation.status}</span>
              </td>
              <td className="dirty-tasks-organization-path">{docsCapture ? "Path hidden" : operation.source_path}</td>
              <td className="dirty-tasks-organization-path">
                {operation.cross_source && <div className="dirty-tasks-organization-cross">Between sources</div>}
                {docsCapture ? "Path hidden" : operation.destination_path}
                {!docsCapture && operation.rename_rule && renameRules.length > 1 && (
                  <div className="dirty-tasks-organization-help">
                    {"Filename: " + ruleLabel(renameRules[operation.rename_rule - 1], operation.rename_rule - 1)}
                  </div>
                )}
                {!docsCapture && operation.destination_rule && (
                  <div className="dirty-tasks-organization-help">
                    {ruleLabel(moveRules[operation.destination_rule - 1], operation.destination_rule - 1)}
                  </div>
                )}
              </td>
              <td>
                <PreviewNotes operation={operation} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
