import { React, ui } from "../../runtime";
import { previewSlice } from "../domain/preview";
import { TRIGGER_LABELS, type Workflow } from "../workflow";
import { PreviewTable } from "./PreviewTable";
import { Summary } from "./Summary";
export function PreviewPanel({ workflow }: { workflow: Workflow }) {
  const { preview, draft, busy, previewFilter, previewPage, showFiles } = workflow.state;
  const page = React.useMemo(
    () => previewSlice(preview, previewFilter, previewPage),
    [preview, previewFilter, previewPage],
  );
  if (!preview) return null;
  const summary = preview.summary || {},
    readyCount = summary.ready || 0,
    trigger = TRIGGER_LABELS[draft.automationMode] && !workflow.hasOverrides(),
    pending = workflow.overridesPending();
  return (
    <ui.SettingsSection
      className="dirty-tasks-organization-preview"
      title="Preview"
      description={
        workflow.strategyDirty()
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
      {pending ? (
        <p role="status" className="dirty-tasks-organization-unapproved">
          Destinations changed. Update the preview to check the new paths, space and conflicts before running.
        </p>
      ) : (
        workflow.hasOverrides() && (
          <p role="status">Source overrides apply to this run only. Automation uses the saved rules.</p>
        )
      )}
      <div className="dirty-ui-control-row dirty-tasks-organization-preview-actions">
        <ui.Button tone="quiet" pressed={showFiles} onClick={() => workflow.view({ showFiles: !showFiles })}>
          {showFiles ? "Hide files" : "Show files"}
        </ui.Button>
        <span className="dirty-ui-spacer" />
        {workflow.hasOverrides() && (
          <ui.Button tone="quiet" disabled={Boolean(busy)} onClick={workflow.clearOverrides}>
            Clear overrides
          </ui.Button>
        )}
        <ui.Button tone="quiet" disabled={Boolean(busy)} onClick={workflow.discard}>
          Discard
        </ui.Button>
        {pending ? (
          <ui.Button
            tone="primary"
            busy={busy === "preview"}
            disabled={Boolean(busy)}
            onClick={workflow.generatePreview}
          >
            Update preview
          </ui.Button>
        ) : (
          <ui.Button
            tone="primary"
            disabled={Boolean(busy) || (!readyCount && !trigger)}
            onClick={workflow.openConfirmation}
          >
            {readyCount
              ? "Run " + readyCount + (readyCount === 1 ? " operation…" : " operations…")
              : trigger
                ? "Approve automation…"
                : "Nothing to run"}
          </ui.Button>
        )}
      </div>
      {showFiles && (
        <React.Fragment>
          <PreviewTable operations={page.visible} workflow={workflow} />
          {page.pages > 1 && (
            <ui.Pagination
              className="dirty-tasks-organization-pagination"
              ariaLabel="Preview pages"
              page={previewPage}
              totalPages={page.pages}
              onPageChange={value => workflow.view({ previewPage: value })}
              summary={"Page " + previewPage + " of " + page.pages + " · " + page.total + " matching"}
            />
          )}
        </React.Fragment>
      )}
    </ui.SettingsSection>
  );
}
