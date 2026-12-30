import { React, ui } from "../../runtime";
import { type Workflow } from "../workflow";
/** Answers Save while the rules also run by themselves and nobody has reviewed what they would do. */
export function PreviewNeeded({ workflow }: { workflow: Workflow }) {
  const close = () => workflow.view({ previewNeeded: false });
  return (
    <ui.Dialog
      open={workflow.state.previewNeeded}
      ariaLabel="Approve before saving"
      onClose={close}
      className="dirty-ui-panel dirty-tasks-confirm"
    >
      <h2>Approve before saving</h2>
      <p>These settings can move and rename many files without asking.</p>
      <div className="dirty-ui-control-row">
        <ui.Button onClick={close}>Cancel</ui.Button>
        <ui.Button
          tone="primary"
          disabled={Boolean(workflow.state.busy) || workflow.invalidRules()}
          onClick={workflow.previewForApproval}
        >
          Show changes
        </ui.Button>
      </div>
    </ui.Dialog>
  );
}
export function Confirmation({ workflow }: { workflow: Workflow }) {
  const { preview, busy, confirming, error } = workflow.state;
  const summary = preview?.summary || {},
    readyCount = summary.ready || 0,
    needsApproval = workflow.needsApproval();
  return (
    <ui.Dialog
      open={confirming && Boolean(preview)}
      ariaLabel="Confirm organization plan"
      onClose={() => workflow.view({ confirming: false })}
      className="dirty-ui-panel dirty-tasks-confirm"
    >
      <h2>
        {needsApproval
          ? "Approve and save?"
          : "Apply " + readyCount + (readyCount === 1 ? " file operation?" : " file operations?")}
      </h2>
      {readyCount > 0 && (
        <p>
          {"Move " + (summary.moves || 0) + " · Rename " + (summary.renames || 0)}
          {summary.blocked ? (
            <span className="dirty-ui-text-error">{" · " + summary.blocked + " blocked files are skipped"}</span>
          ) : (
            ""
          )}
        </p>
      )}
      {Boolean(summary.cross_source) && (
        <p className="dirty-tasks-organization-cross">
          {summary.cross_source} {summary.cross_source === 1 ? "file will move" : "files will move"} between Stash
          sources.
        </p>
      )}
      <p className="dirty-tasks-organization-help">
        {needsApproval
          ? "Automatic runs will use these settings without asking, also for future scenes."
          : "The strategy is saved first. Files are moved through Stash; progress appears in Tasks."}
      </p>
      {error && (
        <p className="dirty-ui-text-error" role="alert">
          {error}
        </p>
      )}
      <div className="dirty-ui-control-row">
        <ui.Button onClick={() => workflow.view({ confirming: false })}>Cancel</ui.Button>
        {readyCount > 0 && (
          <ui.Button
            tone="danger"
            busy={busy === "apply"}
            disabled={Boolean(busy)}
            onClick={() => workflow.applyPlan(true)}
          >
            {needsApproval ? "Approve and run now" : "Run now"}
          </ui.Button>
        )}
        {needsApproval && (
          <ui.Button
            tone="primary"
            busy={busy === "apply"}
            disabled={Boolean(busy)}
            onClick={() => workflow.applyPlan(false)}
          >
            Approve and save
          </ui.Button>
        )}
      </div>
    </ui.Dialog>
  );
}
