import { React, ui } from "../../runtime";
import {
  audioOnly,
  bitrateChange,
  bytes,
  createdFiles,
  fileMbps,
  repairSummary,
  sizeComparison,
} from "../domain/rules";
import { stateTone } from "../domain/workflow";
import { hidden } from "./RuleField";
import type { ResultsProps } from "./Results";
export function OperationTable(props: Pick<ResultsProps, "record" | "capture" | "excluded" | "onExclude" | "onPage">) {
  const record = props.record;
  return (
    <React.Fragment>
      <div className="dirty-ui-table-wrap">
        <table className="dirty-ui-table dirty-tasks-encoding-table">
          <thead>
            <tr>
              {["Scene", "Action", "Output / difference", "Status"].map(label => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(record.operations || []).map(op => {
              return (
                <tr key={op.id}>
                  <td>
                    {props.onExclude && (op.status === "found" || (!record.checkOnly && op.status === "ready")) && (
                      <ui.SettingsToggle
                        checked={(props.excluded || []).indexOf(op.sceneId) < 0}
                        label={hidden("Include scene " + op.sceneId)}
                        onChange={value => {
                          props.onExclude!(op.sceneId, !value);
                        }}
                      />
                    )}
                    <a href={"/scenes/" + op.sceneId}>{props.capture ? "Scene hidden" : op.title}</a>
                    <details>
                      <summary>File details</summary>
                      <span className="dirty-tasks-encoding-path">{props.capture ? "Path hidden" : op.source}</span>
                      {op.media && (
                        <div>
                          {op.media.width + " × " + op.media.height + " · " + fileMbps(op).toFixed(2) + " Mbps"}
                        </div>
                      )}
                      {op.identity && <div>{bytes(op.identity.size)}</div>}
                      {op.destination && op.destination !== op.source && (
                        <div className="dirty-tasks-encoding-path">
                          {"→ " + (props.capture ? "Path hidden" : op.destination)}
                        </div>
                      )}
                    </details>
                  </td>
                  <td>
                    {op.rule.action === "repair" ? (
                      repairSummary(op)
                    ) : audioOnly(op.rule) ? (
                      "Audio → AAC · video copied"
                    ) : op.dimensions ? (
                      op.dimensions.join(" × ") +
                      " · " +
                      (op.crf != null
                        ? "CRF " + op.crf + (op.vmaf ? " · VMAF " + op.vmaf : "") + " · "
                        : op.rule.quality === "visual"
                          ? "measured when run · "
                          : "") +
                      bitrateChange(op)
                    ) : (
                      <span>{op.rule.action}</span>
                    )}
                    {op.gains?.some(Boolean) && (
                      <div>
                        {"Volume " +
                          op.gains
                            .map(gain => (gain > 0 ? "+" : gain < 0 ? "−" : "") + Math.abs(gain) + " dB")
                            .join(", ")}
                      </div>
                    )}
                    <div className="dirty-tasks-encoding-muted">{op.rule.name}</div>
                  </td>
                  <td>
                    {op.addedBytes && op.identity
                      ? createdFiles(op.addedBytes, op.identity.size, 1)
                      : op.savings && op.identity
                        ? "~" + sizeComparison(op.identity.size - op.savings, op.identity.size)
                        : op.rule.action === "repair" && ["ready", "found"].includes(op.status)
                          ? "Not calculated yet"
                          : "—"}
                  </td>
                  <td>
                    <ui.Badge className={"dirty-tasks-encoding-state-" + stateTone(op.status)}>{op.status}</ui.Badge>
                    {op.reason && (
                      <div className="dirty-tasks-encoding-muted">{props.capture ? "Details hidden" : op.reason}</div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ui.Pagination
        page={record.page}
        totalPages={record.pages}
        onPageChange={props.onPage}
        ariaLabel="Operation pages"
      />
    </React.Fragment>
  );
}
