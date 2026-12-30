import { React, ui } from "../../runtime";
import { StrategyRow } from "./StrategyRow";
import { VariableMenu } from "./VariableMenu";
import { RuleList, rulesDetail } from "./RuleList";
import { newRenameRule, patternError } from "../domain/settings";
import type { ReactNode } from "react";
import type { Workflow } from "../workflow";
import type { RenameRule } from "../types";

function PatternField({ workflow, rule, index }: { workflow: Workflow; rule: RenameRule; index: number }) {
  const { draft } = workflow.state;
  const id = "dirty-tasks-organization-rename-pattern-" + index;
  const prefix = draft.renameRules.length > 1 ? "Filename rule " + (index + 1) + " · " : "";
  const error = draft.renameEnabled ? patternError(rule) : "";
  const set = (pattern: string) =>
    workflow.changed({
      renameRules: draft.renameRules.map((item, i) => (i === index ? { ...item, pattern } : item)),
    });
  return (
    <ui.Field
      id={id}
      label="Filename pattern"
      className="dirty-tasks-organization-field"
      help={
        rule.requireVariables
          ? "The extension is kept. Files with missing variables skip this rule."
          : "The extension is kept. Missing variables are skipped and invalid characters removed."
      }
      error={error}
      action={
        <VariableMenu
          ariaLabel={"Insert variable into " + (prefix ? prefix.toLowerCase() : "") + "filename pattern"}
          onInsert={token => set(rule.pattern + token)}
        />
      }
    >
      <input
        aria-label={prefix + "Filename pattern"}
        className="form-control"
        onChange={event => set(event.target.value)}
        type="text"
        value={rule.pattern}
      />
    </ui.Field>
  );
}

export function FilenameStrategy({ workflow, trigger }: { workflow: Workflow; trigger?: ReactNode }) {
  const { draft, savedSettings, openRow } = workflow.state;
  return (
    <StrategyRow
      trigger={trigger}
      title="Rename files"
      detail={rulesDetail(draft.renameRules, rule => (rule.pattern || "No pattern") + ".ext")}
      enabled={draft.renameEnabled}
      onEnabled={value => workflow.changed({ renameEnabled: value })}
      open={openRow === "rename"}
      onToggle={() => workflow.view({ openRow: openRow === "rename" ? "" : "rename" })}
    >
      <RuleList
        workflow={workflow}
        action="rename"
        rules={draft.renameRules}
        saved={savedSettings.renameRules}
        noun="filename rule"
        addLabel="+ Add filename rule"
        newRule={newRenameRule}
        onChange={renameRules => workflow.changed({ renameRules })}
        render={(rule, index) => <PatternField workflow={workflow} rule={rule} index={index} />}
      />
      <details className="dirty-tasks-organization-advanced">
        <summary>
          {"Advanced · " +
            (draft.maxFilenameLength ? "max " + draft.maxFilenameLength + " characters" : "automatic length") +
            " · separator “" +
            draft.multiValueSeparator +
            "”"}
        </summary>
        <div className="dirty-tasks-organization-field-row">
          <ui.Field
            id="dirty-tasks-organization-max-length"
            label="Maximum filename length"
            className="dirty-tasks-organization-field"
            help="Leave empty for the longest name that suits the system Stash runs on."
          >
            <input
              className="form-control"
              placeholder="Automatic"
              max={255}
              min={16}
              onChange={event => workflow.changed({ maxFilenameLength: Number(event.target.value) })}
              type="number"
              value={draft.maxFilenameLength || ""}
            />
          </ui.Field>
          <ui.Field
            id="dirty-tasks-organization-separator"
            label="Separator for multiple values"
            className="dirty-tasks-organization-field"
            help="Used between performers or tags."
          >
            <input
              className="form-control"
              maxLength={10}
              onChange={event => workflow.changed({ multiValueSeparator: event.target.value })}
              type="text"
              value={draft.multiValueSeparator}
            />
          </ui.Field>
        </div>
      </details>
    </StrategyRow>
  );
}
