import { React, ui } from "../../runtime";
export interface WorkflowDialogsProps {
  removing?: { kind: "rule" | "profile"; name: string };
  onCloseRemove(): void;
  onRemove(): void;
}
export function WorkflowDialogs(props: WorkflowDialogsProps) {
  return (
    <ui.Dialog
      open={Boolean(props.removing)}
      ariaLabel={"Delete " + (props.removing?.kind || "rule")}
      onClose={props.onCloseRemove}
      className="dirty-ui-panel dirty-tasks-encoding-confirm"
    >
      <h2>{"Delete " + (props.removing?.kind || "rule") + ": " + (props.removing?.name || "") + "?"}</h2>
      <p>{"Only the " + (props.removing?.kind || "rule") + " is removed. Media files are not affected."}</p>
      <div className="dirty-ui-control-row">
        <ui.Button onClick={props.onCloseRemove}>Cancel</ui.Button>
        <ui.Button tone="danger" onClick={props.onRemove}>
          {"Delete " + (props.removing?.kind || "rule")}
        </ui.Button>
      </div>
    </ui.Dialog>
  );
}
