import { React, ui } from "../../runtime";
import { previewSlice } from "../domain/preview";
import type { Workflow } from "../workflow";
import { PreviewTable } from "./PreviewTable";
import { Summary } from "./Summary";
export function PreviewPanel({ workflow }: { workflow: Workflow }) {
  const { preview, busy, previewFilter, previewPage, showFiles } = workflow.state;
  const page = React.useMemo(
    () => previewSlice(preview, previewFilter, previewPage),
    [preview, previewFilter, previewPage],
  );
  if (!preview) return null;
  const summary = preview.summary || {},
    readyCount = summary.ready || 0,
    needsApproval = workflow.needsApproval();
  return (
    <ui.SettingsSection
      className="dirty-tasks-organization-preview"
      title="Preview"
      status={
        needsApproval
          ? "Nothing has changed yet. Approve the changes to save your settings."
          : workflow.strategyDirty()
            ? "Uses unsaved changes; they're saved when you run. Nothing has changed yet."
            : "Nothing has changed yet."
      }
    >
      <Summary
        disabled={Boolean(busy)}
        onChange={workflow.changePreviewFilter}
        summary={summary}
        total={preview.total}
        value={previewFilter}
      />
      <div className="dirty-ui-control-row dirty-tasks-organization-preview-actions">
        <ui.Button pressed={showFiles} onClick={() => workflow.view({ showFiles: !showFiles })}>
          {showFiles ? "Hide files" : "Show files"}
        </ui.Button>
        <span className="dirty-ui-spacer" />
        <ui.Button tone="quiet" disabled={Boolean(busy)} onClick={workflow.discard}>
          Discard
        </ui.Button>
        <ui.Button
          tone="primary"
          disabled={Boolean(busy) || (!readyCount && !needsApproval)}
          onClick={workflow.openConfirmation}
        >
          {needsApproval
            ? "Approve…"
            : readyCount
              ? "Run " + readyCount + (readyCount === 1 ? " operation…" : " operations…")
              : "Nothing to run"}
        </ui.Button>
      </div>
      {showFiles && (
        <React.Fragment>
          <PreviewTable operations={page.visible} workflow={workflow} />
          <ui.Pagination
            className="dirty-tasks-organization-pagination"
            ariaLabel="Preview pages"
            page={previewPage}
            totalPages={page.pages}
            onPageChange={value => workflow.view({ previewPage: value })}
            summary={"Page " + previewPage + " of " + page.pages + " · " + page.total + " matching"}
          />
        </React.Fragment>
      )}
    </ui.SettingsSection>
  );
}
