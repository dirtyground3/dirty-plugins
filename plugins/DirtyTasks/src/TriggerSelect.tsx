import { React, ui } from "./runtime";
import { Info } from "./Info";
import { GRACE_MINUTES, RUN_MODES, WEEKDAYS, normalizeSchedule, type RunMode, type Schedule } from "./execution";
export function TriggerSelect({
  label,
  value,
  schedule,
  disabled,
  onChange,
  onSchedule,
}: {
  label: string;
  value: RunMode;
  schedule?: Schedule;
  disabled: boolean;
  onChange(value: RunMode): void;
  onSchedule?(value: Schedule): void;
}) {
  const scheduleHelp =
    "Runs when Stash is next in use after this time: a page, task, Scan or any Dirty plugin. " +
    "If it’s more than " +
    GRACE_MINUTES +
    " minutes late, you’ll be asked first.";
  const [time, setTime] = React.useState(schedule?.time || "");
  React.useEffect(() => setTime(schedule?.time || ""), [schedule?.time]);
  const days = schedule?.days || [];
  const update = (next: Schedule) => {
    const valid = normalizeSchedule(next);
    if (valid) onSchedule?.(valid);
  };
  return (
    <span className="dirty-tasks-trigger-group">
      <select
        aria-label={label + " trigger"}
        className="form-control dirty-ui-select dirty-tasks-trigger"
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value as RunMode)}
      >
        {RUN_MODES.map(item => (
          <option key={item.value} value={item.value} title={item.value === "schedule" ? scheduleHelp : undefined}>
            {item.label}
          </option>
        ))}
      </select>
      {value !== "manual" && (
        <Info
          text={
            value === "schedule"
              ? scheduleHelp
              : value === "scan"
                ? "Runs on the server once each Scan finishes, for the scenes it added or changed. No tab needs to stay open."
                : "Runs on the server once each Identify finishes, for the scenes it changed. No tab needs to stay open."
          }
        />
      )}
      {value === "schedule" && schedule && (
        <span className="dirty-tasks-schedule" role="group" aria-label={label + " schedule"}>
          <input
            type="time"
            required
            aria-label={label + " time"}
            className="form-control dirty-tasks-schedule-time"
            value={time}
            disabled={disabled}
            aria-invalid={normalizeSchedule({ time, days }) ? undefined : "true"}
            onChange={event => {
              setTime(event.target.value);
              update({ time: event.target.value, days });
            }}
            onBlur={() => setTime(schedule.time)}
          />
          {WEEKDAYS.map((name, day) => {
            const selected = days.includes(day);
            return (
              <ui.Button
                key={name}
                compact
                tone={selected ? "primary" : "secondary"}
                className="dirty-tasks-schedule-day"
                ariaLabel={label + " on " + name}
                pressed={selected}
                title={selected && days.length === 1 ? "Keep at least one day" : name}
                disabled={disabled || (selected && days.length === 1)}
                onClick={() =>
                  update({ time: schedule.time, days: selected ? days.filter(item => item !== day) : [...days, day] })
                }
              >
                {name.slice(0, 2)}
              </ui.Button>
            );
          })}
        </span>
      )}
    </span>
  );
}
