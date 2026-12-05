import type { SettingControlProps } from "../../../DirtyPlugins/src/types";
import { coerceBoolean } from "../../../DirtyPlugins/src/shared/values";
import { SCREEN_BUTTON_SETTINGS } from "../domain/settings";
import { DirtyPlugins, React } from "../runtime";
import type { ScreenButtons } from "../types";
import { icon } from "./Controls";

const BUTTONS: Array<{ key: keyof ScreenButtons; name: string; icon: Parameters<typeof icon>[0]; fallback: string }> = [
  { key: "sceneLink", name: "Scene page", icon: "scene", fallback: "↗" },
  { key: "performers", name: "Performers", icon: "performer", fallback: "◇" },
  { key: "search", name: "Search", icon: "search", fallback: "⌕" },
  { key: "oCounter", name: "O counter", icon: "oCounter", fallback: "O" },
];
const ID = "dirty-plugin-multiscreen-screen-buttons";

/** The buttons at the top left of every screen, drawn as they look there: a click shows or hides one. */
export function ScreenButtonsSetting({ settings, values, onChange }: SettingControlProps) {
  return (
    <div className="dirty-ui-field dirty-plugins-setting ms-screen-buttons-setting">
      <label id={`${ID}-label`}>Buttons on every screen</label>
      <div
        className="dirty-ui-field-control ms-screen-buttons"
        role="group"
        aria-labelledby={`${ID}-label`}
        aria-describedby={`${ID}-help`}
      >
        {BUTTONS.map(button => {
          const setting = settings.find(entry => entry.name === SCREEN_BUTTON_SETTINGS[button.key]);
          if (!setting) return null;
          const shown = coerceBoolean(values[setting.name], true);
          return (
            <React.Fragment key={button.key}>
              {button.key === "oCounter" && <span className="ms-pane-separator" aria-hidden="true" />}
              <button
                type="button"
                className="ms-screen-button-choice"
                aria-pressed={shown}
                title={setting.description}
                onClick={() => onChange(setting.name, !shown)}
              >
                <span className="ms-screen-button-icon" aria-hidden="true">
                  <DirtyPlugins.react.Glyph icon={icon(button.icon)} fallback={button.fallback} />
                  {button.key === "performers" && (
                    <span className="ms-performer-next-mark">
                      <DirtyPlugins.react.Glyph icon={icon("next")} fallback="›" />
                    </span>
                  )}
                </span>
                <span className="ms-screen-button-name">{button.name}</span>
              </button>
            </React.Fragment>
          );
        })}
      </div>
      <p className="dirty-ui-field-help" id={`${ID}-help`}>
        Click a button to show or hide it on every screen. Hidden buttons are crossed out.
      </p>
    </div>
  );
}
