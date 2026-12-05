import { captureEnabled } from "../capture";
import { React } from "../runtime";
import { fieldDefinition, getFieldAction } from "../settings";
import type { SettingInputProps } from "../types";
import { SettingsField } from "./SettingsField";
export function SettingInput({ disabled, pluginId, setting, value, onChange, actionRevision }: SettingInputProps) {
  const maskedValue = captureEnabled(window.location && window.location.search)
    ? setting.metadata?.capturePlaceholder
    : undefined;
  const action = React.useMemo(() => getFieldAction(pluginId, setting.name), [actionRevision, pluginId, setting.name]);
  const actionButton = action && (
    <button type="button" className="btn btn-secondary dirty-ui-button" onClick={event => action.onClick(event)}>
      {action.label}
    </button>
  );
  const definition = fieldDefinition(pluginId, setting);
  // The selected choice describes itself.
  const chosen = definition.options?.find(option => String(option.value) === String(value));
  if (chosen?.description) definition.help = chosen.description;
  return (
    <SettingsField
      definition={definition}
      className="dirty-plugins-setting"
      value={maskedValue ?? value}
      disabled={maskedValue !== undefined || disabled}
      onChange={onChange}
      action={actionButton}
    />
  );
}
