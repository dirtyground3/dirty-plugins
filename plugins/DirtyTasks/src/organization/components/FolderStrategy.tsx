import { DirtyPlugins, React, ui } from "../runtime";
import { StrategyRow } from "./StrategyRow";
import { VariableMenu } from "./VariableMenu";
import { DestinationSelect, sourceLabel } from "./DestinationSelect";
import { SceneFilterPicker } from "../../SceneFilterPicker";
import { filterSummary } from "../../encoding/domain/rules";
import { NAME_LENGTH, hasFilter, levelError, newRule, ruleError, sameSceneSelection } from "../domain/settings";
import type { ReactNode } from "react";
import type { Workflow } from "../workflow";
import type { MoveRule } from "../types";

const FOLDER_HELP =
  "Folders start at the selected Stash source. With no levels, files go directly into that source. Missing values become “Unknown”.";

function folderPath(root: string, levels: string[]) {
  const label = sourceLabel(root);
  const folders = levels.map(level => level.trim()).filter(Boolean);
  if (!folders.length) return label;
  if (!root || label !== root) return [label, ...folders].join(" / ");
  const separator = root.includes("\\") ? "\\" : "/";
  return [root.replace(/[\\/]+$/, ""), ...folders].join(separator);
}

export function ruleLabel(rule: MoveRule | undefined, index: number) {
  return rule?.name || "Rule " + (index + 1);
}

function scenesText(rule: MoveRule, count: number) {
  if (DirtyPlugins.captureEnabled(window.location.search)) return "Filter hidden";
  if (hasFilter(rule.condition)) return filterSummary(rule.condition);
  return count === 1 ? "All scenes" : "";
}

function Reorder(props: {
  label: string;
  index: number;
  count: number;
  onMove(delta: number): void;
  onRemove?(): void;
}) {
  return (
    <span className="dirty-tidy-reorder">
      <ui.IconButton
        ariaLabel={"Move " + props.label + " up"}
        fallback="↑"
        disabled={props.index === 0}
        onClick={() => props.onMove(-1)}
      />
      <ui.IconButton
        ariaLabel={"Move " + props.label + " down"}
        fallback="↓"
        disabled={props.index === props.count - 1}
        onClick={() => props.onMove(1)}
      />
      <ui.IconButton
        tone="danger"
        ariaLabel={"Remove " + props.label}
        fallback="×"
        disabled={!props.onRemove}
        onClick={props.onRemove}
      />
    </span>
  );
}

function FolderLayout({ workflow, roots, rule }: { workflow: Workflow; roots: string[]; rule: number }) {
  const { hierarchyLevels, destinationRoot } = workflow.layout(rule);
  const { draft, rejectedLevel } = workflow.state;
  const prefix = draft.moveRules.length > 1 ? "Rule " + (rule + 1) + " · " : "";
  return (
    <div className="dirty-tidy-destination">
      <ui.Field label="Destination source" id={"dirty-tidy-destination-" + rule}>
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
      <div className="dirty-tidy-levels">
        {hierarchyLevels.map((level, index) => {
          const rejected = rejectedLevel?.rule === rule && rejectedLevel.index === index;
          const error = rejected ? rejectedLevel.message : levelError(level);
          const errorId = "dirty-tidy-level-error-" + rule + "-" + index;
          return (
            <div className="dirty-tidy-level-row" key={index}>
              <div className="dirty-tidy-level">
                <span className="dirty-tidy-level-number">{String(index + 1)}</span>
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
                <span id={errorId} role="alert" className="dirty-ui-text-error dirty-tidy-level-error">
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
      <p className="dirty-tidy-output">
        <strong>Final folder</strong>{" "}
        <span className="dirty-tidy-template">{folderPath(destinationRoot, hierarchyLevels)}</span>{" "}
        <span className="dirty-tidy-info" tabIndex={0} role="img" aria-label={FOLDER_HELP} title={FOLDER_HELP}>
          ⓘ
        </span>
      </p>
    </div>
  );
}

function MoveRules({ workflow }: { workflow: Workflow }) {
  const rules = workflow.state.draft.moveRules;
  const [roots, setRoots] = React.useState<string[]>([]);
  const [error, setError] = React.useState(false);
  const [attempt, retry] = React.useState(0);
  React.useEffect(() => {
    let active = true;
    setError(false);
    DirtyPlugins.graphql<{ configuration: { general: { stashes: { path: string; excludeVideo: boolean }[] } } }>(
      "query DirtyTidySources { configuration { general { stashes { path excludeVideo } } } }",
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
  const change = (moveRules: MoveRule[]) => workflow.changed({ moveRules });
  const update = (index: number, patch: Partial<MoveRule>) =>
    change(rules.map((item, i) => (index === i ? { ...item, ...patch } : item)));
  function updateFilter(index: number, condition: MoveRule["condition"]) {
    if (sameSceneSelection(rules[index].condition, condition)) return;
    const saved = workflow.state.savedSettings.moveRules[index]?.condition;
    update(index, { condition: saved && sameSceneSelection(saved, condition) ? saved : condition });
  }
  function move(index: number, delta: number) {
    const next = rules.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    change(next);
  }
  return (
    <div className="dirty-tidy-routes">
      {error && (
        <div role="alert" className="dirty-ui-text-error">
          Could not load Stash video sources.{" "}
          <ui.Button compact onClick={() => retry(value => value + 1)}>
            Retry
          </ui.Button>
        </div>
      )}
      {rules.map((item, index) => {
        const problem = ruleError({ ...item, hierarchyLevels: [] }, rules.length);
        return (
          <section key={index} className="dirty-tidy-route" aria-label={ruleLabel(item, index)}>
            <div className="dirty-tidy-route-head">
              <span className="dirty-tidy-route-number">{String(index + 1)}</span>
              <input
                className="form-control dirty-tidy-route-name"
                aria-label={"Name of rule " + (index + 1)}
                placeholder={"Rule " + (index + 1)}
                maxLength={NAME_LENGTH}
                value={item.name}
                onChange={event => update(index, { name: event.target.value })}
              />
              <Reorder
                label={"rule " + (index + 1)}
                index={index}
                count={rules.length}
                onMove={delta => move(index, delta)}
                onRemove={rules.length > 1 ? () => change(rules.filter((_, i) => i !== index)) : undefined}
              />
            </div>
            <div className="dirty-tidy-route-body">
              <div className="dirty-tidy-scenes" role="group" aria-label={"Rule " + (index + 1) + " · Scenes"}>
                <span className="dirty-tidy-label">Scenes</span>
                <SceneFilterPicker condition={item.condition} onChange={condition => updateFilter(index, condition)}>
                  {problem ? (
                    <span className="dirty-ui-text-error">{problem}</span>
                  ) : (
                    <span className="dirty-tidy-filter-summary">{scenesText(item, rules.length)}</span>
                  )}
                </SceneFilterPicker>
              </div>
              <FolderLayout workflow={workflow} roots={roots} rule={index} />
            </div>
          </section>
        );
      })}
      <div className="dirty-tidy-route-add">
        <ui.Button onClick={() => change([...rules, newRule()])}>+ Add destination rule</ui.Button>
        <span className="dirty-tidy-help">
          Each scene uses the first rule whose filter matches. Scenes that match no rule stay where they are.
        </span>
      </div>
    </div>
  );
}

export function FolderStrategy({ workflow, trigger }: { workflow: Workflow; trigger?: ReactNode }) {
  const { draft, openRow } = workflow.state;
  const rules = draft.moveRules;
  const detail =
    rules.length === 1
      ? [scenesText(rules[0], 1), folderPath(rules[0].destinationRoot, rules[0].hierarchyLevels)]
          .filter(Boolean)
          .join(" → ")
      : rules.length + " rules · " + rules.map((rule, index) => ruleLabel(rule, index)).join(", ");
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
