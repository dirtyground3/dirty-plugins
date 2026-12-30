import { hub, React, ui } from "../../runtime";
import { Info } from "../../Info";
import { RuleExample, sceneCount, useRuleSummary } from "./RuleExamples";
import type { Workflow } from "../workflow";
import { SceneFilterPicker } from "../../SceneFilterPicker";
import { filterSummary } from "../../encoding/domain/rules";
import { NAME_LENGTH, addRule, filterError, hasFilter, sameSceneSelection } from "../domain/settings";
import type { ReactNode } from "react";
import type { SceneCondition } from "../../../../DirtyPlugins/src/types";

export interface OrderedRule {
  name: string;
  condition: SceneCondition;
  requireVariables?: boolean;
  primaryOnly?: boolean;
}

const PRIMARY_LABEL = { move: "Move only primary files", rename: "Rename only primary files" };
const PRIMARY_HELP = {
  move:
    "Off: all files of a scene are moved.\n\n" +
    "On: only the primary file is moved. The other files stay in their folders.\n\n" +
    "If a file with the same name is already in the new folder, or two files would get the same name there, those files stay where they are. Nothing is overwritten.",
  rename:
    "Off: all files of a scene are renamed. If there are several, each name ends with its own number, such as “file-12”, so they never get the same name.\n\n" +
    "On: only the primary file is renamed, without a number. The other files keep their names.\n\n" +
    "If a new name is already taken in the folder, or two files would get the same one, those files stay as they are. Nothing is overwritten.",
};

export function ruleLabel(rule: OrderedRule | undefined, index: number) {
  return rule?.name || "Rule " + (index + 1);
}

export function scenesText(rule: OrderedRule, count: number) {
  if (hub.captureEnabled(window.location.search)) return "Filter hidden";
  if (hasFilter(rule.condition)) return filterSummary(rule.condition);
  return count === 1 ? "All scenes" : "All other scenes";
}

/** The collapsed row's summary: one rule's scenes and result, or the rule names. */
export function rulesDetail<T extends OrderedRule>(rules: T[], result: (rule: T) => string) {
  return rules.length === 1
    ? [scenesText(rules[0], 1), result(rules[0])].filter(Boolean).join(" → ")
    : rules.length + " rules · " + rules.map((rule, index) => ruleLabel(rule, index)).join(", ");
}

export function Reorder(props: {
  label: string;
  index: number;
  count: number;
  onMove(delta: number): void;
  onRemove?(): void;
}) {
  return (
    <span className="dirty-tasks-organization-reorder">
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

/** Ordered rules with a name and a Stash scene filter each. The first matching rule wins. */
export function RuleList<T extends OrderedRule>(props: {
  workflow: Workflow;
  action: "move" | "rename";
  rules: T[];
  saved: T[];
  /** Used in accessible names, for example "rule" or "filename rule". */
  noun: string;
  addLabel: string;
  newRule(first: boolean): T;
  onChange(rules: T[]): void;
  render(rule: T, index: number): ReactNode;
  notice?: ReactNode;
}) {
  const { rules, noun } = props;
  const summary = useRuleSummary(props.workflow, props.action);
  const counts = summary && summary !== "error" ? summary : undefined;
  const title = noun.charAt(0).toUpperCase() + noun.slice(1);
  const update = (index: number, patch: Partial<T>) =>
    props.onChange(rules.map((item, i) => (index === i ? { ...item, ...patch } : item)));
  function updateFilter(index: number, condition: SceneCondition) {
    if (sameSceneSelection(rules[index].condition, condition)) return;
    const saved = props.saved[index]?.condition;
    update(index, { condition: saved && sameSceneSelection(saved, condition) ? saved : condition } as Partial<T>);
  }
  function move(index: number, delta: number) {
    const next = rules.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    props.onChange(next);
  }
  return (
    <div className="dirty-tasks-organization-routes">
      {props.notice}
      {rules.map((item, index) => {
        const problem = filterError(item, index === rules.length - 1);
        const match = counts?.rules[index];
        return (
          <section key={index} className="dirty-tasks-organization-route" aria-label={ruleLabel(item, index)}>
            <div className="dirty-tasks-organization-route-head">
              <span className="dirty-tasks-organization-route-number">{String(index + 1)}</span>
              <input
                className="form-control dirty-tasks-organization-route-name"
                aria-label={"Name of " + noun + " " + (index + 1)}
                placeholder={"Rule " + (index + 1)}
                maxLength={NAME_LENGTH}
                value={item.name}
                onChange={event => update(index, { name: event.target.value } as Partial<T>)}
              />
              <Reorder
                label={noun + " " + (index + 1)}
                index={index}
                count={rules.length}
                onMove={delta => move(index, delta)}
                onRemove={rules.length > 1 ? () => props.onChange(rules.filter((_, i) => i !== index)) : undefined}
              />
            </div>
            <div className="dirty-tasks-organization-route-body">
              <div
                className="dirty-tasks-organization-scenes"
                role="group"
                aria-label={title + " " + (index + 1) + " · Scenes"}
              >
                <div className="dirty-ui-control-row">
                  <span className="dirty-tasks-organization-label">Scenes</span>
                  {match && counts && (
                    <span
                      className="dirty-tasks-organization-count"
                      title="Counts scenes with at least one file assigned to this rule, after earlier rules."
                    >
                      Matches {sceneCount(match.count, counts.total)}
                    </span>
                  )}
                </div>
                <SceneFilterPicker condition={item.condition} onChange={condition => updateFilter(index, condition)}>
                  {problem ? (
                    <span className="dirty-ui-text-error">{problem}</span>
                  ) : (
                    <span className="dirty-tasks-organization-filter-summary">{scenesText(item, rules.length)}</span>
                  )}
                </SceneFilterPicker>
                <div className="dirty-ui-control-row">
                  <ui.SettingsToggle
                    label="Require all variables used by this rule"
                    checked={Boolean(item.requireVariables)}
                    onChange={value => update(index, { requireVariables: value || undefined } as Partial<T>)}
                  />
                  <Info
                    text={
                      props.action === "move"
                        ? "When this is off, missing variables appear as “Unknown” in folder names."
                        : "When this is off, missing variables are skipped in filenames. If all are missing, the original filename is kept."
                    }
                  />
                </div>
                <div className="dirty-ui-control-row">
                  <ui.SettingsToggle
                    label={PRIMARY_LABEL[props.action]}
                    checked={Boolean(item.primaryOnly)}
                    onChange={value => update(index, { primaryOnly: value || undefined } as Partial<T>)}
                  />
                  <Info text={PRIMARY_HELP[props.action]} />
                </div>
              </div>
              {props.render(item, index)}
              {match && match.count > 0 && <RuleExample example={match.example} />}
            </div>
          </section>
        );
      })}
      <div className="dirty-tasks-organization-route-add">
        <ui.Button onClick={() => props.onChange(addRule(rules, props.newRule))}>{props.addLabel}</ui.Button>
        <span role="status" className="dirty-tasks-organization-count">
          {counts
            ? "No match · " + sceneCount(counts.unmatched, counts.total)
            : summary === "error"
              ? "Could not count scenes. Reopen this section to retry."
              : summary === null
                ? "Counting scenes…"
                : null}
        </span>
      </div>
    </div>
  );
}
