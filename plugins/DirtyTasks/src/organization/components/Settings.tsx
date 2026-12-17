import { React, ui } from "../runtime";
import { useWorkflow } from "../useWorkflow";
import { FolderStrategy } from "./FolderStrategy";
import { FilenameStrategy } from "./FilenameStrategy";
import { PreviewPanel } from "./PreviewPanel";
import { Confirmation } from "./Confirmation";
import { TagUpdate } from "./TagUpdate";
import { TaskPanel } from "../../TaskTabs";
import type { SettingsProps } from "../types";
export function Settings(props: SettingsProps) {
  const workflow = useWorkflow(props);
  const { draft, busy, status, error, destroyed } = workflow.state;
  const dirty = workflow.strategyDirty(),
    tagsDirty = workflow.tagsDirty(),
    trigger = draft.automationMode !== "manual",
    approved = Boolean(draft.approvedStrategyHash);
  if (destroyed) return null;
  const feedback = error ? (
    <div className="dirty-tidy-message dirty-ui-text-error" role="alert">
      {error}
    </div>
  ) : status ? (
    <div className="dirty-tidy-message" role="status">
      {status}
    </div>
  ) : null;
  return (
    <React.Fragment>
      <TaskPanel
        tab="organization"
        active={props.active || "organization"}
        description="Preview and confirm folder moves and filename changes together."
      >
        {props.recovery}
        <div className="dirty-tidy">
          <div className="dirty-ui-toolbar">
            <h3>Strategy</h3>
            {trigger && (
              <ui.Badge
                className={approved ? "dirty-tidy-approved" : "dirty-tidy-unapproved"}
                title={
                  approved
                    ? "Approved for the current strategy, including future scenes."
                    : "Preview the strategy and approve it when you run it."
                }
              >
                {approved ? "Approved" : "Needs approval"}
              </ui.Badge>
            )}
            <ui.SaveStatus state={dirty ? "pending" : "saved"} message={dirty ? "Unsaved changes" : "Saved"} />
            <span className="dirty-ui-spacer" />
            <ui.Button
              disabled={Boolean(busy) || !dirty || workflow.invalidRules()}
              busy={busy === "save"}
              onClick={workflow.saveStrategy}
            >
              Save
            </ui.Button>
            <ui.Button
              tone="primary"
              busy={busy === "preview"}
              disabled={Boolean(busy) || workflow.invalidRules() || (!draft.moveEnabled && !draft.renameEnabled)}
              onClick={workflow.generatePreview}
            >
              Preview
            </ui.Button>
          </div>
          {workflow.state.feedback === "organization" && feedback}
          {workflow.invalidRules() && !workflow.state.rejectedLevel && (
            <div role="alert" className="dirty-ui-text-error">
              Complete the destination rules in Move into folders before saving or previewing.
            </div>
          )}
          <div className="dirty-ui-row-list">
            <FolderStrategy workflow={workflow} trigger={props.triggers?.move} />
            <FilenameStrategy workflow={workflow} trigger={props.triggers?.rename} />
          </div>
          <PreviewPanel workflow={workflow} />
          <Confirmation workflow={workflow} />
        </div>
      </TaskPanel>
      <TaskPanel
        tab="tags"
        active={props.active || "organization"}
        description="Add scene tags from a selected tagger and keep existing tags."
      >
        <div className="dirty-tidy">
          <div className="dirty-ui-toolbar">
            <ui.SaveStatus state={tagsDirty ? "pending" : "saved"} message={tagsDirty ? "Unsaved changes" : "Saved"} />
            <span className="dirty-ui-spacer" />
            <ui.Button disabled={Boolean(busy) || !tagsDirty} busy={busy === "tags"} onClick={workflow.saveTags}>
              Save tags
            </ui.Button>
          </div>
          {workflow.state.feedback === "tags" && feedback}
          <div className="dirty-ui-row-list">
            <TagUpdate workflow={workflow} trigger={props.triggers?.tags} />
          </div>
        </div>
      </TaskPanel>
    </React.Fragment>
  );
}
