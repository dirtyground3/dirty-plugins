import type { ReactNode } from "react";
import type { SceneCondition } from "../../DirtyPlugins/src/types";
import { React, hub, ui } from "../../DirtyPlugins/src/shared/host";

export function hasSceneFilter(condition: SceneCondition) {
  return Boolean(Object.keys(condition.scene || {}).length || String(condition.find?.q || "").trim());
}

export function SceneFilterPicker({
  condition,
  onChange,
  children,
}: {
  condition: SceneCondition;
  onChange(condition: SceneCondition): void;
  children?: ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const selected = hasSceneFilter(condition);
  // Preserve native criterion encoding and repeated criteria, starting on page one.
  const sceneQuery = (condition.query || "")
    .replace(/^\?/, "")
    .split("&")
    .filter(part => !/^(p|page|per_page)=/.test(part))
    .join("&");
  return (
    <>
      <div className="dirty-ui-control-row">
        <ui.Button onClick={() => setOpen(true)}>{selected ? "Edit filter" : "Choose filter"}</ui.Button>
        {selected && sceneQuery ? (
          <a
            className="btn btn-secondary dirty-ui-button"
            href={hub.captureUrl("/scenes?" + sceneQuery)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View matching scenes (opens in a new tab)"
          >
            View scenes
          </a>
        ) : (
          <ui.Button disabled>View scenes</ui.Button>
        )}
        {children}
      </div>
      <ui.SceneFilterEditor
        open={open}
        value={condition}
        onClose={() => setOpen(false)}
        // An empty filter takes every scene; the editor's All scenes flag is not used here.
        onChange={({ all: _all, ...selection }) => onChange(selection)}
      />
    </>
  );
}
