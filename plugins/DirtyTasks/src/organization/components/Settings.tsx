import { React, ui } from "../../runtime";
import { useWorkflow } from "../useWorkflow";
import { FolderStrategy } from "./FolderStrategy";
import { FilenameStrategy } from "./FilenameStrategy";
import { PreviewPanel } from "./PreviewPanel";
import { Confirmation, PreviewNeeded } from "./Confirmation";
import { TagUpdate } from "./TagUpdate";
import { TaskPanel } from "../../TaskTabs";
import { missingPerformerChoice, missingSceneChoice } from "../domain/settings";
import type { SettingsProps } from "../types";
export function Settings(props: SettingsProps) {
  const workflow = useWorkflow(props);
  const { draft, busy, status, error, destroyed, catalogueError } = workflow.state;
  const dirty = workflow.strategyDirty(),
    tagsDirty = workflow.tagsDirty() || busy === "tags",
    savingCatalogue = workflow.pendingCatalogue() || busy === "tags",
    needsApproval = workflow.needsApproval();
  if (destroyed) return null;
  const feedback = error ? (
    <div className="dirty-tasks-organization-message dirty-ui-text-error" role="alert">
      {error}
    </div>
  ) : status ? (
    <div className="dirty-tasks-organization-message" role="status">
      {status}
    </div>
  ) : null;
  return (
    <React.Fragment>
      <TaskPanel tab="organization" active={props.active || "organization"}>
        {props.recovery}
        <div className="dirty-tasks-organization">
          <div className="dirty-ui-toolbar">
            <h3>Strategy</h3>
            {workflow.automated() && (
              <ui.Badge
                className={needsApproval ? "dirty-tasks-organization-unapproved" : "dirty-tasks-organization-approved"}
                title={
                  needsApproval
                    ? "Choose Save to see the changes and approve them."
                    : "Approved for the current strategy, including future scenes."
                }
              >
                {needsApproval ? "Needs approval" : "Approved"}
              </ui.Badge>
            )}
            {(dirty || !needsApproval) && (
              <ui.SaveStatus state={dirty ? "pending" : "saved"} message={dirty ? "Unsaved changes" : "Saved"} />
            )}
            <span className="dirty-ui-spacer" />
            <ui.Button
              disabled={Boolean(busy) || !(dirty || needsApproval) || workflow.invalidRules()}
              busy={busy === "save"}
              onClick={workflow.saveStrategy}
            >
              Save
            </ui.Button>
            <ui.Button
              tone="primary"
              className="dirty-tasks-guide-preview"
              title="Shows a preview first. Nothing changes until you confirm."
              busy={busy === "preview"}
              disabled={Boolean(busy) || workflow.invalidRules() || (!draft.moveEnabled && !draft.renameEnabled)}
              onClick={workflow.generatePreview}
            >
              Run…
            </ui.Button>
          </div>
          {feedback}
          {workflow.invalidRules() && !workflow.state.rejectedLevel && (
            <div role="alert" className="dirty-ui-text-error">
              Complete the rules in Move into folders and Rename files before you save or run.
            </div>
          )}
          <div className="dirty-ui-row-list">
            <FolderStrategy workflow={workflow} trigger={props.triggers?.move} />
            <FilenameStrategy workflow={workflow} trigger={props.triggers?.rename} />
          </div>
          <PreviewPanel workflow={workflow} />
          <PreviewNeeded workflow={workflow} />
          <Confirmation workflow={workflow} />
        </div>
      </TaskPanel>
      <TaskPanel tab="tags" active={props.active || "organization"}>
        <div className="dirty-tasks-organization">
          <div className="dirty-ui-toolbar">
            <ui.SaveStatus
              state={catalogueError ? "error" : tagsDirty ? (savingCatalogue ? "pending" : "invalid") : "saved"}
              message={
                catalogueError ||
                (!tagsDirty
                  ? "Saved"
                  : savingCatalogue
                    ? "Saving…"
                    : "Choose " + (missingSceneChoice(draft) || missingPerformerChoice(draft)) + " to save changes")
              }
            />
            {catalogueError && workflow.pendingCatalogue() && (
              <ui.Button disabled={Boolean(busy)} onClick={workflow.saveTags}>
                Retry save
              </ui.Button>
            )}
          </div>
          <div className="dirty-ui-row-list">
            <TagUpdate
              active={!props.active || props.active === "tags"}
              workflow={workflow}
              triggers={props.triggers}
            />
          </div>
        </div>
      </TaskPanel>
    </React.Fragment>
  );
}
