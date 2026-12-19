import { hub, runTask, React } from "../../runtime";
import type { Workflow } from "../workflow";
import type { Operation } from "../types";

type Example = Pick<Operation, "scene_id" | "source_path" | "destination_path">;
interface RuleSummary {
  rules: { count: number; example: Example | null }[];
  unmatched: number;
  total: number;
}

/** One debounced request for the entire expanded list, including its unmatched remainder. */
export function useRuleSummary(workflow: Workflow, action: "move" | "rename") {
  const [seed] = React.useState(() => Math.floor(Math.random() * 2147483647));
  const [result, setResult] = React.useState<RuleSummary | "error" | null>(null);
  const pending = React.useRef(Promise.resolve());
  const { draft } = workflow.state;
  const skip = hub.captureEnabled(window.location.search) || workflow.invalidRules();
  // Names, approval and Catalogue edits don't affect the result.
  const inputs = JSON.stringify([
    draft.moveEnabled,
    draft.moveRules.map(({ name, ...rule }) => rule),
    draft.renameEnabled,
    draft.renameRules.map(({ name, ...rule }) => rule),
    draft.maxFilenameLength,
    draft.multiValueSeparator,
  ]);
  React.useEffect(() => {
    setResult(null);
    if (skip) return;
    let active = true;
    const timer = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!active) return;
        try {
          const value = await runTask<RuleSummary>("organization", "ruleSummary", {
            action,
            settings: draft,
            seed,
          });
          if (active) setResult(Array.isArray(value?.rules) ? value : "error");
        } catch {
          if (active) setResult("error");
        }
      });
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [inputs, action, seed, skip]);
  return skip ? undefined : result;
}

export function sceneCount(count: number, total: number) {
  const percent = total ? (100 * count) / total : 0;
  const share =
    percent > 0 && percent < 0.1
      ? "<0.1"
      : percent < 100 && percent > 99.9
        ? ">99.9"
        : percent.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return (
    count.toLocaleString() +
    " of " +
    total.toLocaleString() +
    (total === 1 ? " scene" : " scenes") +
    " (" +
    share +
    "%)"
  );
}

export function RuleExample({ example }: { example: Example | null }) {
  if (!example)
    return (
      <span className="dirty-tasks-organization-help">No example path available. Check Preview for file issues.</span>
    );
  return (
    <div className="dirty-tasks-organization-example">
      <a href={"/scenes/" + encodeURIComponent(example.scene_id)} target="_blank" rel="noopener noreferrer">
        Example · Scene {example.scene_id}
      </a>
      <span className="dirty-tasks-organization-template">{example.source_path}</span>
      <strong className="dirty-tasks-organization-template">→ {example.destination_path}</strong>
    </div>
  );
}
