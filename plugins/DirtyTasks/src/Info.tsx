import { React } from "../../DirtyPlugins/src/shared/host";

/** A keyboard-reachable ⓘ whose text shows as a tooltip and is read by screen readers. */
export function Info({ text }: { text: string }) {
  return (
    <span className="dirty-tidy-info" tabIndex={0} role="img" aria-label={text} title={text}>
      ⓘ
    </span>
  );
}
