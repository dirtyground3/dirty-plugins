import { hub, React, ui } from "../../runtime";
import { StrategyRow } from "./StrategyRow";
import { VariableMenu } from "./VariableMenu";
import { DestinationSelect, sourceLabel } from "./DestinationSelect";
import { Reorder, RuleList, rulesDetail } from "./RuleList";
import { levelError, newRule } from "../domain/settings";
import type { ReactNode } from "react";
import type { Workflow } from "../workflow";

const FOLDER_HELP =
  "Folders start at the selected Stash source. With no levels, files go directly into that source. If you allow missing variables, they become “Unknown”.";

function folderPath(root: string, levels: string[]) {
  const label = sourceLabel(root);
  const folders = levels.map(level => level.trim()).filter(Boolean);
  if (!folders.length) return label;
  if (!root || label !== root) return [label, ...folders].join(" / ");
  const separator = root.includes("\\") ? "\\" : "/";
  return [root.replace(/[\\/]+$/, ""), ...folders].join(separator);
}

export { ruleLabel } from "./RuleList";

function FolderLayout({ workflow, roots, rule }: { workflow: Workflow; roots: string[]; rule: number }) {
  const { hierarchyLevels, destinationRoot } = workflow.layout(rule);
  const { draft, rejectedLevel } = workflow.state;
  const prefix = draft.moveRules.length > 1 ? "Rule " + (rule + 1) + " · " : "";
  return (
    <div className="dirty-tasks-organization-destination">
      <ui.Field label="Destination source" id={"dirty-tasks-organization-destination-" + rule}>
        <DestinationSelect
          value={destinationRoot}
          roots={roots}
          label={prefix + "Destination source"}
          onChange={value =>
            workflow.changed({
              moveRules: draft.moveRules.map((item, index) =>
                index === rule ? { ...item, destinationRoot: value } : item,
              ),
            })
          }
        />
      </ui.Field>
      <div className="dirty-tasks-organization-levels">
        {hierarchyLevels.map((level, index) => {
          const rejected = rejectedLevel?.rule === rule && rejectedLevel.index === index;
          const error = rejected ? rejectedLevel.message : levelError(level);
          const errorId = "dirty-tasks-organization-level-error-" + rule + "-" + index;
          return (
            <div className="dirty-tasks-organization-level-row" key={index}>
              <div className="dirty-tasks-organization-level">
                <span className="dirty-tasks-organization-level-number">{String(index + 1)}</span>
                <input
                  aria-label={prefix + "Folder level " + (index + 1)}
                  aria-invalid={error ? "true" : undefined}
                  aria-describedby={error ? errorId : undefined}
                  className={"form-control" + (error ? " is-invalid" : "")}
                  onBlur={() => rejected && workflow.view({ rejectedLevel: null })}
                  onChange={event => workflow.updateLevel(index, event.target.value, rule)}
                  type="text"
                  value={level}
                />
                <VariableMenu
                  ariaLabel={prefix + "Insert variable into folder level " + (index + 1)}
                  onInsert={token => workflow.updateLevel(index, level + token, rule)}
                />
                <Reorder
                  label={prefix.toLowerCase() + "folder level " + (index + 1)}
                  index={index}
                  count={hierarchyLevels.length}
                  onMove={delta => workflow.moveLevel(index, delta, rule)}
                  onRemove={() => workflow.removeLevel(index, rule)}
                />
              </div>
              {error && (
                <span id={errorId} role="alert" className="dirty-ui-text-error dirty-tasks-organization-level-error">
                  {error}
                </span>
              )}
            </div>
          );
        })}
        <div>
          <ui.Button compact tone="quiet" onClick={() => workflow.addLevel(rule)}>
            + Add folder level
          </ui.Button>
        </div>
      </div>
      <p className="dirty-tasks-organization-output">
        <strong>Final folder</strong>{" "}
        <span className="dirty-tasks-organization-template">{folderPath(destinationRoot, hierarchyLevels)}</span>{" "}
        <span
          className="dirty-tasks-organization-info"
          tabIndex={0}
          role="img"
          aria-label={FOLDER_HELP}
          title={FOLDER_HELP}
        >
          ⓘ
        </span>
      </p>
    </div>
  );
}

function MoveRules({ workflow }: { workflow: Workflow }) {
  const [roots, setRoots] = React.useState<string[]>([]);
  const [error, setError] = React.useState(false);
  const [attempt, retry] = React.useState(0);
  React.useEffect(() => {
    let active = true;
    setError(false);
    hub
      .graphql<{ configuration: { general: { stashes: { path: string; excludeVideo: boolean }[] } } }>(
        "query DirtyTasksSources { configuration { general { stashes { path excludeVideo } } } }",
      )
      .then(data => {
        if (active)
          setRoots(
            data.configuration.general.stashes.filter(item => item.path && !item.excludeVideo).map(item => item.path),
          );
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  return (
    <RuleList
      workflow={workflow}
      action="move"
      rules={workflow.state.draft.moveRules}
      saved={workflow.state.savedSettings.moveRules}
      noun="rule"
      addLabel="+ Add destination rule"
      newRule={newRule}
      onChange={moveRules => workflow.changed({ moveRules })}
      notice={
        error && (
          <div role="alert" className="dirty-ui-text-error">
            Could not load Stash video sources.{" "}
            <ui.Button compact onClick={() => retry(value => value + 1)}>
              Retry
            </ui.Button>
          </div>
        )
      }
      render={(_rule, index) => <FolderLayout workflow={workflow} roots={roots} rule={index} />}
    />
  );
}

export function FolderStrategy({ workflow, trigger }: { workflow: Workflow; trigger?: ReactNode }) {
  const { draft, openRow } = workflow.state;
  const detail = rulesDetail(draft.moveRules, rule => folderPath(rule.destinationRoot, rule.hierarchyLevels));
  return (
    <StrategyRow
      trigger={trigger}
      title="Move into folders"
      detail={detail}
      enabled={draft.moveEnabled}
      onEnabled={value => workflow.changed({ moveEnabled: value })}
      open={openRow === "move"}
      onToggle={() => workflow.view({ openRow: openRow === "move" ? "" : "move" })}
    >
      <MoveRules workflow={workflow} />
    </StrategyRow>
  );
}
