import { React } from "./runtime";

/** A keyboard-reachable ⓘ whose text shows as a tooltip and is read by screen readers. */
export function Info({ text }: { text: string }) {
  return (
    <span className="dirty-tasks-organization-info" tabIndex={0} role="img" aria-label={text} title={text}>
      ⓘ
    </span>
  );
}
