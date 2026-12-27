import type { MouseEvent } from "react";
import { hub, PluginApi, React } from "../runtime";
import { useNative } from "./native";

/** Opening a scene or running something on it would leave the settings; the filters themselves can be tried. */
function keepHere(event: MouseEvent) {
  if (!(event.target as Element).closest(".grid-card, .list-operations, .table-list, .wall")) return;
  event.preventDefault();
  event.stopPropagation();
}

/** Stash's own scene list with its bar and filters, on an address of its own so this page keeps its. */
export function FilterPreview() {
  const { MemoryRouter } = PluginApi.libraries.ReactRouterDOM;
  const List = useNative("SceneList", "FilteredSceneList");
  const used = React.useRef(false);
  const use = () => void (used.current = true);
  return (
    <div
      className={"dui-filter-preview" + (hub.captureEnabled(window.location.search) ? " dui-preview-capture" : "")}
      role="group"
      aria-label="Preview"
      onClickCapture={keepHere}
      onPointerDownCapture={use}
      onKeyDownCapture={use}
      // The list takes the keyboard for its search as it opens; here it waits to be asked.
      onFocusCapture={event => !used.current && event.target instanceof HTMLInputElement && event.target.blur()}
    >
      <div className="dui-filter-preview-page">
        {List && (
          <MemoryRouter initialEntries={["/scenes?perPage=20"]}>
            <List />
          </MemoryRouter>
        )}
      </div>
    </div>
  );
}
