import { React, ui, hub } from "../../runtime";
import type { LimitKey, Option, PerformanceSettings, Rule } from "../types";
import { limitError, limitKeys, performanceSpec as spec } from "../domain/rules";
import { field } from "./RuleField";

const groups: [string, LimitKey[]][] = [
  ["Work in progress", ["files", "ffmpeg", "probes", "hashes"]],
  ["Encoding and validation", ["hardware", "software", "audio", "quality", "validation"]],
  ["Processor and GPU", ["cpu", "threads", "gpu"]],
  ["Storage", ["perDrive", "space"]],
];
const options = (values: { value: string; label: string }[]): Option[] => values.map(item => [item.value, item.label]);
const profiles: Option[] = [...options(spec.profiles), ["custom", spec.custom]];
const help: Partial<Record<LimitKey, string>> = {
  files: "Files prepared together before Stash adds them one at a time.",
  ffmpeg: "Includes encoding, quality measurements and validation.",
  cpu: "Thread allowance shared across active media processes. FFmpeg may use additional helper threads.",
  gpu: "NVENC only. The first NVIDIA GPU is 0. Leave empty for automatic selection.",
  perDrive: "Applies independently to each filesystem.",
  space: "Extra space to leave free after reserving estimated output sizes. At least 64 MiB stays free.",
};

export function LimitField(props: {
  name: LimitKey;
  value?: number;
  id?: string;
  label?: string;
  help?: string;
  onChange(value?: number): void;
}) {
  const { name, value } = props;
  const { label, min, max } = spec.fields[name];
  const id = props.id || "dirty-tasks-encoding-limit-" + name;
  return (
    <ui.Field id={id} label={props.label || label} error={limitError(name, value)}>
      <input
        id={id}
        type="number"
        className="form-control"
        min={min}
        max={max}
        step="1"
        placeholder="Auto"
        title={props.help || help[name]}
        value={value ?? ""}
        onChange={event => props.onChange(event.target.value === "" ? undefined : Number(event.target.value))}
      />
    </ui.Field>
  );
}

export function Performance({
  value,
  onChange,
  capture,
  rules,
  onRule,
}: {
  value: PerformanceSettings;
  onChange(value: PerformanceSettings): void;
  capture: boolean;
  rules: Rule[];
  onRule(rule: Rule): void;
}) {
  const preset = spec.profiles.find(p => p.value === value.profile);
  const folders = value.folders || [];
  const update = (patch: Partial<PerformanceSettings>) => onChange({ ...value, ...patch });
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const folderOptions = Array.from({ length: spec.fields.files.max }, (_, i): Option => [String(i + 1), String(i + 1)]);
  return (
    <details className="dirty-tasks-encoding-performance">
      <summary>
        <span>Performance</span>
        <span className="dirty-tasks-encoding-muted">{preset?.label || spec.custom}</span>
      </summary>
      <div className="dirty-tasks-encoding-rows">
        {field(
          "dirty-tasks-encoding-profile",
          "Performance profile",
          value.profile,
          profile => {
            const next = { ...value, profile };
            for (const key of limitKeys) if (limitError(key, next[key])) delete next[key];
            onChange(next);
          },
          profiles,
          "Applies to new previews and runs. An active run keeps its original limits.",
        )}
        {preset ? (
          <p className="dirty-tasks-encoding-muted">
            {preset.files === 1
              ? "One file at a time"
              : preset.files +
                " files · " +
                preset.perDrive +
                " per drive · " +
                preset.ffmpeg +
                " FFmpeg processes · " +
                preset.percent +
                "% of the CPU"}
          </p>
        ) : (
          <>
            {groups.map(([title, keys]) => (
              <React.Fragment key={title}>
                <h4>{title}</h4>
                {keys.map(key => (
                  <LimitField key={key} name={key} value={value[key]} onChange={next => update({ [key]: next })} />
                ))}
                {title === "Processor and GPU" && (
                  <>
                    {field(
                      "dirty-tasks-encoding-priority",
                      "Process priority",
                      value.priority || spec.profiles.find(p => p.value === "balanced")!.priority,
                      priority => update({ priority }),
                      options(spec.priorities),
                    )}
                    {field(
                      "dirty-tasks-encoding-fallback",
                      "Hardware fallback",
                      value.fallback || spec.defaultFallback,
                      fallback => update({ fallback }),
                      options(spec.fallbacks),
                      "Busy slots always wait. Hardware retries last up to one minute.",
                    )}
                  </>
                )}
              </React.Fragment>
            ))}
            <ui.SettingsToggle
              label="Wait for disk space and resume automatically"
              checked={Boolean(value.waitForSpace)}
              onChange={waitForSpace => update({ waitForSpace })}
            />
            {value.waitForSpace && (
              <p className="dirty-tasks-encoding-muted">
                The Stash task stays active while waiting. Pause or cancel to release the file reservation.
              </p>
            )}
          </>
        )}
        <div className="dirty-tasks-encoding-row">
          <span>Drive and folder limits</span>
          <ui.Button
            compact
            title="Lower the limit of a drive or library folder. Nested folders share the parent limit."
            disabled={folders.length >= spec.maxFolders}
            onClick={event =>
              hub.ui.pickFolder({
                title: "Choose a drive or folder",
                opener: event.currentTarget,
                initialPath: () => "",
                onSelect: path => {
                  if (mounted.current && path && !folders.some(item => item.path === path))
                    update({ folders: [...folders, { path, files: 1 }] });
                },
              })
            }
          >
            Add folder…
          </ui.Button>
        </div>
        {folders.map((item, index) => (
          <div className="dirty-tasks-encoding-folder-limit" key={item.path}>
            <span className="dirty-tasks-encoding-path">{capture ? "Path hidden" : item.path}</span>
            {field(
              "dirty-tasks-encoding-folder-" + index,
              "Files",
              item.files,
              count => update({ folders: folders.map(f => (f === item ? { ...f, files: Number(count) } : f)) }),
              folderOptions,
            )}
            <ui.Button compact tone="quiet" onClick={() => update({ folders: folders.filter(f => f !== item) })}>
              Remove
            </ui.Button>
          </div>
        ))}
        {rules.length > 0 && <h4>Files at once per rule</h4>}
        {rules.map(rule => (
          <LimitField
            key={rule.id}
            name="files"
            id={rule.id + "-limit"}
            label={rule.name}
            help="A lower number keeps a heavy rule from taking every slot. It cannot raise the overall limit."
            value={rule.maxFiles}
            onChange={maxFiles => onRule({ ...rule, maxFiles })}
          />
        ))}
      </div>
    </details>
  );
}
