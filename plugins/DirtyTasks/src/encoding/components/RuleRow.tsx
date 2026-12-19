import { SceneFilterPicker } from "../../SceneFilterPicker";
import { React, hub, ui } from "../../runtime";
import * as rules from "../domain/rules";
import { copy, bytes, filterSummary } from "../domain/rules";
import { field, hidden } from "./RuleField";
import { LimitField } from "./Performance";
import type { ReactNode } from "react";
import type { Rule, Sample, Capabilities, Option } from "../types";
export interface RuleRowProps {
  rule: Rule;
  trigger?: ReactNode;
  index: number;
  capture: boolean;
  last: boolean;
  capabilities: Capabilities | null;
  open: boolean;
  detecting: boolean;
  onToggle(): void;
  onDetect(): void;
  onChange(rule: Rule): void;
  onMove(direction: number): void;
  onDuplicate(): void;
  onRemove(): void;
}
const ESTIMATE_SAMPLE = 200;
export function RuleRow(props: RuleRowProps) {
  const { useState, useEffect } = React;
  const r = props.rule;
  const [sample, setSample] = useState<Sample | "unavailable" | null>(null);
  const preset = rules.RESOLUTIONS.some(item => item[0] === r.width + "x" + r.height);
  const [customSelected, setCustomSize] = useState(!preset);
  // Undo can restore non-preset dimensions without using the resolution selector.
  const customSize = customSelected || !preset;
  let matchKey = JSON.stringify(r.condition);
  useEffect(() => {
    let active = true;
    setSample(null);
    let timer = setTimeout(() => {
      let condition = r.condition || {};
      // A fixed-seed random sample keeps the estimate stable while editing.
      hub
        .graphql<{ findScenes: Sample }>(
          "query($find:FindFilterType,$scene:SceneFilterType){findScenes(filter:$find,scene_filter:$scene){count filesize " +
            "scenes{files{size duration width height bit_rate frame_rate}}}}",
          {
            find: Object.assign({}, condition.find, { per_page: ESTIMATE_SAMPLE, page: 1, sort: "random_20260928" }),
            scene: condition.scene || {},
          },
        )
        .then(data => {
          if (active) setSample(data.findScenes);
        })
        .catch(() => {
          if (active) setSample("unavailable");
        });
    }, 500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [matchKey]);
  function change<K extends keyof Rule>(key: K, value: Rule[K]) {
    let next = copy(r);
    next[key] = value;
    props.onChange(next);
  }
  let encoderOptions: Option[] = [
    ["auto", "Auto (GPU if available)"],
    ["cpu", "CPU"],
  ];
  ((props.capabilities && props.capabilities.encoders[r.codec]) || []).forEach(kind => {
    if (kind !== "cpu")
      encoderOptions.push([
        kind,
        ({ nvenc: "NVIDIA NVENC", qsv: "Intel QSV", amf: "AMD AMF" } as Record<string, string>)[kind] ||
          kind.toUpperCase(),
      ]);
  });
  if (!encoderOptions.some(option => option[0] === r.encoder))
    encoderOptions.push([r.encoder, r.encoder.toUpperCase() + " (not detected; CPU fallback)"]);
  let detected = props.capabilities && (props.capabilities.encoders[r.codec] || []);
  let matches = sample && typeof sample === "object" ? sample.count : null;
  let scenes = typeof matches === "number" ? matches + (matches === 1 ? " scene" : " scenes") : "";
  let guess = matches && sample && typeof sample === "object" ? rules.estimate(r, sample) : null;
  let saving = guess && guess.saved > 0 ? "≈ " + bytes(guess.saved) + " smaller output" : "";
  let condition = r.condition || {};
  // Converting only the audio copies the video: only the container choice applies.
  let video = !rules.audioOnly(r);
  let quality = rules.quality(r),
    advanced = (
      video
        ? [r.codec === "hevc" ? "H.265" : "H.264", r.encoder === "auto" ? "auto encoder" : r.encoder.toUpperCase()]
        : []
    ).concat(r.format === "keep" ? "keep format" : "format may change");
  return (
    <div className={"dirty-ui-row" + (props.open ? " is-open" : "") + (r.enabled ? "" : " is-off")}>
      <div className="dirty-ui-row-main">
        <ui.SettingsToggle
          checked={r.enabled}
          label={hidden("Enable " + r.name)}
          onChange={value => {
            change("enabled", value);
          }}
        />
        <button type="button" className="dirty-ui-row-summary" aria-expanded={props.open} onClick={props.onToggle}>
          <span className="dirty-ui-row-title">{props.index + 1 + ". " + r.name}</span>
          <span className="dirty-ui-row-detail">
            {filterSummary(condition, props.capture)}
            {scenes && " (" + scenes + (saving ? " · " + saving : "") + ")"}
            {" → "}
            <span>{rules.actionSummary(r)}</span>
          </span>
        </button>
        {props.trigger}
        <ui.ActionMenu
          ariaLabel={"Actions for " + r.name}
          items={[
            { label: props.open ? "Close editor" : "Edit", onSelect: props.onToggle },
            {
              label: "Move up",
              disabled: props.index === 0,
              onSelect: () => {
                props.onMove(-1);
              },
            },
            {
              label: "Move down",
              disabled: props.last,
              onSelect: () => {
                props.onMove(1);
              },
            },
            { label: "Duplicate", onSelect: props.onDuplicate },
            { label: "Delete rule", tone: "danger", onSelect: props.onRemove },
          ]}
        />
      </div>
      {props.open && (
        <div className="dirty-ui-row-editor">
          <div className="dirty-tasks-encoding-grid">
            {field(r.id + "-name", "Name", r.name, v => {
              change("name", v);
            })}
            <div className="dirty-ui-field">
              <span className="dirty-tasks-encoding-label">Scenes</span>
              <SceneFilterPicker condition={condition} onChange={v => change("condition", v)}>
                <span className="dirty-tasks-encoding-muted">
                  {filterSummary(condition, props.capture) + (scenes ? " · " + scenes : "")}
                </span>
              </SceneFilterPicker>
              <p className="dirty-ui-field-help">Without a filter, the rule takes every scene.</p>
            </div>
          </div>
          <div className="dirty-tasks-encoding-grid">
            {field(
              r.id + "-action",
              "Action",
              r.action,
              v => {
                let next = copy(r);
                next.action = v as Rule["action"];
                props.onChange(rules.fitQuality(rules.fitAction(next)));
              },
              [
                ["resize", "Resize"],
                ["reencode", "Reencode (keep resolution)"],
              ],
            )}
            {r.action === "reencode" &&
              field(
                r.id + "-audio",
                "Audio",
                r.audio || "aac",
                v => {
                  let next = copy(r);
                  if (v === "aac") delete next.audio;
                  else next.audio = v as Rule["audio"];
                  props.onChange(next);
                },
                rules.AUDIO_MODES,
                rules.AUDIO_HELP[r.audio || "aac"],
              )}
            {r.action === "resize" &&
              field(
                r.id + "-preset",
                "Maximum resolution",
                customSize ? "custom" : r.width + "x" + r.height,
                v => {
                  if (v === "custom") {
                    setCustomSize(true);
                    return;
                  }
                  setCustomSize(false);
                  let next = copy(r),
                    d = v.split("x");
                  next.width = Number(d[0]);
                  next.height = Number(d[1]);
                  props.onChange(next);
                },
                rules.RESOLUTIONS.concat([["custom", "Custom size"]]),
                "Never upscales. Aspect ratio is kept.",
              )}
            {r.action === "resize" &&
              customSize &&
              field(r.id + "-width", "Maximum width", r.width, v => {
                change("width", v);
              })}
            {r.action === "resize" &&
              customSize &&
              field(r.id + "-height", "Maximum height", r.height, v => {
                change("height", v);
              })}
            {video &&
              field(
                r.id + "-quality",
                "Quality",
                quality,
                v => {
                  let next = copy(r);
                  next.quality = v as Rule["quality"];
                  if (v === "visual" && !next.vmaf) next.vmaf = 95;
                  props.onChange(next);
                },
                rules.qualities(r.action),
                rules.qualityHint(r),
              )}
            {video &&
              quality === "visual" &&
              field(
                r.id + "-vmaf",
                "Look compared with the original",
                String(r.vmaf || 95),
                v => {
                  change("vmaf", Number(v));
                },
                rules.VMAF_TARGETS,
              )}
            {video &&
              quality === "custom" &&
              field(r.id + "-rate", "Video bitrate (Mbps)", r.mbps, v => {
                change("mbps", v);
              })}
          </div>
          {guess && video && (
            <p
              className="dirty-tasks-encoding-estimate"
              title="Estimated from the matching scenes' sizes, durations, and resolutions before planning. Earlier rules may take some of these scenes; Preview gives the exact numbers."
            >
              {r.quality === "source" ? (
                "Same bitrate means about the same size. For the same look in less space, choose Match visual quality."
              ) : (
                <>
                  <strong>{"≈ " + bytes(guess.saved)}</strong>
                  {" smaller than " +
                    bytes(guess.total) +
                    (guess.total ? " (" + Math.round((100 * guess.saved) / guess.total) + "%)" : "") +
                    (guess.sourceMbps
                      ? " · video about " + guess.sourceMbps.toFixed(1) + " → " + guess.targetMbps.toFixed(1) + " Mbps"
                      : "") +
                    (guess.exact ? "" : " · estimated from " + guess.sampled + " sample scenes") +
                    (r.quality === "visual" ? " · measured per video during the run" : "")}
                </>
              )}
            </p>
          )}
          {
            <details className="dirty-tasks-encoding-advanced">
              <summary>{"Advanced · " + advanced.join(" · ")}</summary>
              <div className="dirty-tasks-encoding-grid">
                {video &&
                  field(
                    r.id + "-codec",
                    "Video codec",
                    r.codec,
                    v => {
                      change("codec", v as Rule["codec"]);
                    },
                    [
                      ["h264", "H.264 · plays everywhere"],
                      ["hevc", "H.265 · smaller files"],
                    ],
                  )}
                {video &&
                  field(
                    r.id + "-encoder",
                    "Encoder",
                    r.encoder,
                    v => {
                      change("encoder", v);
                    },
                    encoderOptions,
                    detected
                      ? detected.length
                        ? "Detected: " + detected.join(", ").toUpperCase()
                        : "No encoder detected for this codec."
                      : "Auto tries NVIDIA, Intel, then AMD before CPU.",
                    <ui.Button compact busy={props.detecting} onClick={props.onDetect}>
                      Detect
                    </ui.Button>,
                  )}
                {field(
                  r.id + "-format",
                  "Container",
                  r.format,
                  v => {
                    change("format", v as Rule["format"]);
                  },
                  [
                    ["keep", "Keep original format"],
                    ["allow", "Allow MP4 or MKV if needed"],
                  ],
                )}
                <LimitField
                  name="files"
                  id={r.id + "-limit"}
                  label={rules.performanceSpec.ruleLabel}
                  help={
                    "How many of this rule's files are processed at the same time. Empty uses Simultaneous files " +
                    "under Performance & parallelism. A lower number keeps a heavy rule, such as 4K or Match visual " +
                    "quality, from taking every slot; it cannot raise the overall limit."
                  }
                  value={r.maxFiles}
                  onChange={value => change("maxFiles", value)}
                />
              </div>
            </details>
          }
        </div>
      )}
    </div>
  );
}
