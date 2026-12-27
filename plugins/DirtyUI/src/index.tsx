import type { ReactNode } from "react";
import { showMissingHub } from "../../DirtyPlugins/src/shared/missingHub";
import { CardPerformers } from "./components/CardPerformers";
import { ThemeMenu } from "./components/ThemeMenu";
import { applyLastTheme } from "./lastTheme";
import { hub, PLUGIN_ID, PluginApi, React } from "./runtime";

// DirtyUI only adds to Stash's own parts: never patch.instead, so a Stash update keeps its pages.
if (!hub) showMissingHub();
hub?.registerPlugin(PLUGIN_ID, () => {
  applyLastTheme();
  PluginApi.patch.before("MainNavBar.UtilityItems", props => [
    {
      ...props,
      children: (
        <React.Fragment>
          <ThemeMenu />
          {props.children}
        </React.Fragment>
      ),
    },
  ]);
  PluginApi.patch.after("SceneCard.Details", (...args) => {
    const result = args.pop() as ReactNode;
    return (
      <React.Fragment>
        <CardPerformers performers={args[0]?.scene?.performers} />
        {result}
      </React.Fragment>
    );
  });
});
