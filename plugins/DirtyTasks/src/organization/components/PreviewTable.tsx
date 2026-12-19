import { React, hub } from "../../runtime";
import type { Operation } from "../types";
import type { Workflow } from "../workflow";
import { DestinationSelect } from "./DestinationSelect";
import { ruleLabel } from "./FolderStrategy";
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
        </div>
      )}
    </div>
  );
}
export function PreviewTable({ operations, workflow }: { operations: Operation[]; workflow: Workflow }) {
  const docsCapture = hub.captureEnabled(window.location.search);
  const { preview, overrides, busy } = workflow.state;
  const roots = preview?.roots || [];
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
                {docsCapture
                  ? "Path hidden"
                  : overrides[operation.file_id] !== preview?.overrides?.[operation.file_id]
                    ? "Update preview to see the new path"
                    : operation.destination_path}
                {!docsCapture && operation.rename_rule && workflow.state.draft.renameRules.length > 1 && (
                  <div className="dirty-tasks-organization-help">
                    {"Filename: " +
                      ruleLabel(workflow.state.draft.renameRules[operation.rename_rule - 1], operation.rename_rule - 1)}
                  </div>
                )}
                {!docsCapture && operation.can_route && (
                  <div className="dirty-tasks-organization-override">
                    <span>
                      {ruleLabel(
                        workflow.state.draft.moveRules[(operation.destination_rule || 1) - 1],
                        (operation.destination_rule || 1) - 1,
                      )}
                      {overrides[operation.file_id] ? " · Override" : ""}
                    </span>
                    {(roots.length > 1 || overrides[operation.file_id] || operation.cross_source) && (
                      <DestinationSelect
                        label={"Destination for file " + operation.file_id}
                        automatic="Use rule destination"
                        roots={roots}
                        disabled={Boolean(busy)}
                        value={overrides[operation.file_id] || ""}
                        onChange={value => workflow.overrideDestination(operation.file_id, value)}
                      />
                    )}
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
