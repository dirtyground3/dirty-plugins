import { hub } from "../../DirtyPlugins/src/shared/host";

export { hub, PluginApi, React, ui } from "../../DirtyPlugins/src/shared/host";
export const PLUGIN_ID = "dirtyTasks";

type Task = "organization" | "encoding" | "backup";

export function runTask<T>(task: Task, mode: string, args?: Record<string, unknown>) {
  return hub.runPluginOperation<T>(PLUGIN_ID, { ...args, task, mode });
}

export async function queueTask(task: Task, description: string, args?: Record<string, unknown>) {
  const result = await hub.graphql<{ runPluginTask: string }>(
    "mutation DirtyTasksQueue($pluginId:ID!,$description:String,$args:Map){runPluginTask(plugin_id:$pluginId,description:$description,args_map:$args)}",
    { pluginId: PLUGIN_ID, description: "DirtyTasks: " + task + ": " + description, args: { ...args, task } },
  );
  if (!result.runPluginTask) throw new Error("Stash did not return a task ID.");
  return result.runPluginTask;
}
