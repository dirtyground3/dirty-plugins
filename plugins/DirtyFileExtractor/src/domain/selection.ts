import type { Kind, Selection } from "../types";
export function selectionFor(kind: Kind, selectedIds: Iterable<unknown>): Selection {
  return { kind, ids: Array.from(selectedIds).map(id => String(id)) };
}
export function selectionLabel(selection: Selection, busy: boolean): string {
  const count = selection.ids.length;
  return busy
    ? "Queuing extraction…"
    : count === 1
      ? "Extract selected " + selection.kind
      : "Extract " + count + " selected " + selection.kind + "s";
}
export function taskRequest(selection: Selection) {
  return {
    query:
      "mutation ExtractScenesRun($pluginId:ID!,$description:String!,$args:Map){runPluginTask(plugin_id:$pluginId,description:$description,args_map:$args)}",
    variables: {
      pluginId: "extractScenes",
      description:
        "Copy files for " +
        selection.ids.length +
        " selected " +
        selection.kind +
        (selection.ids.length === 1 ? "" : "s"),
      args: { [selection.kind + "_ids"]: selection.ids },
    },
  };
}
