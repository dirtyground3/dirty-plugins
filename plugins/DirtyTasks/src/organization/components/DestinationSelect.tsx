import { DirtyPlugins, React } from "../runtime";

export function sourceLabel(root: string) {
  if (!root) return "Current source";
  return DirtyPlugins.captureEnabled(window.location.search) ? "Path hidden" : root;
}

export function DestinationSelect(props: {
  roots: string[];
  value: string;
  label: string;
  automatic?: string;
  disabled?: boolean;
  onChange(value: string): void;
}) {
  const hidden = DirtyPlugins.captureEnabled(window.location.search);
  const missing = props.value && !props.roots.includes(props.value);
  return (
    <select
      className="form-control dirty-tidy-source"
      aria-label={props.label}
      title={hidden ? undefined : props.value || props.automatic || "Keep each file in its current source"}
      value={props.value}
      disabled={props.disabled || hidden}
      onChange={event => props.onChange(event.target.value)}
    >
      <option value="">{props.automatic || "Keep each file in its current source"}</option>
      {missing && (
        <option value={props.value} disabled>
          {sourceLabel(props.value)} (unavailable)
        </option>
      )}
      {props.roots.map((root, index) => (
        <option key={root} value={root}>
          {hidden ? "Source " + (index + 1) : root}
        </option>
      ))}
    </select>
  );
}
