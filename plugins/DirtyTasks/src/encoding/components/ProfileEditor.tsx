import { React, ui } from "../../runtime";
import * as rules from "../domain/rules";
import { copy } from "../domain/rules";
import { ExtraOptions } from "./ExtraOptions";
import { Slider, field } from "./RuleField";
import type { Capabilities, Option, Profile, Recipe } from "../types";

/** What the encoder selector needs to list this computer's encoders. */
export interface EncoderDetection {
  capabilities: Capabilities | null;
  /** Lists this computer's encoders, once for all editors. */
  onDetect(): void;
}

const ENCODERS: Record<string, string> = { cpu: "CPU", nvenc: "NVIDIA NVENC", qsv: "Intel QSV", amf: "AMD AMF" };

const KINDS = [
  ["video", "Video", undefined],
  ["audio", "Audio only", rules.AUDIO_HELP.only],
  ["repair", "Repair", rules.REPAIR_HELP],
] as const;

/** The settings that differ from their defaults, so a closed Advanced section hides nothing. */
function advancedSummary(r: Profile) {
  return [
    r.speed && rules.SPEEDS.find(item => item[0] === r.speed)?.[1],
    r.fps && r.fps + " fps",
    r.bits && r.bits + "-bit",
    r.encoder !== "auto" && (ENCODERS[r.encoder] || r.encoder.toUpperCase()),
    (r.options || r.filters) && "FFmpeg options",
    r.direct && "always re-encodes",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What a repair looks for, each with what it costs to run. */
function RepairChecks({ profile, onChange }: { profile: Profile; onChange(values: Partial<Profile>): void }) {
  const skipped = profile.skipChecks || [];
  return (
    <>
      <h4>Look for</h4>
      {rules.REPAIR_CHECKS.map(check => {
        const cost = check.value === "picture" && !profile.check ? "Very expensive" : check.cost;
        return (
          <ui.SettingsToggle
            key={check.value}
            className="dirty-tasks-encoding-check"
            label={
              <span className="dirty-tasks-encoding-check-label" title={check.help}>
                {check.label}
                <ui.Badge className={cost === "Cheap" ? undefined : "dirty-tasks-encoding-costly"}>{cost}</ui.Badge>
              </span>
            }
            checked={rules.checksFor(profile, check.value)}
            onChange={on =>
              onChange({ skipChecks: on ? skipped.filter(item => item !== check.value) : skipped.concat(check.value) })
            }
          />
        );
      })}
      {rules.checksFor(profile, "picture") &&
        field(
          profile.id + "-check",
          "Pictures to check",
          profile.check || "",
          v => onChange({ check: v === "quick" ? v : undefined }),
          rules.PICTURE_CHECKS,
          rules.PICTURE_HELP,
        )}
      <h4>Repair</h4>
    </>
  );
}

/** The rows of one profile. */
export function ProfileEditor(
  props: EncoderDetection & {
    profile: Profile;
    onChange(profile: Profile): void;
  },
) {
  const r = props.profile;
  const id = r.id;
  const listed = rules.RESOLUTIONS.some(item => item[0] === r.width + "x" + r.height);
  const [customSelected, setCustomSize] = React.useState(!listed);
  const [refused, setRefused] = React.useState(false);
  React.useEffect(props.onDetect, []);
  // Undo can restore other dimensions without using the resolution selector.
  const customSize = customSelected || !listed;
  // Copying drops undefined values, so a default choice is not stored.
  const update = (values: Partial<Profile>) => props.onChange(rules.fitRecipe(copy({ ...r, ...values })));
  const detected = props.capabilities && (props.capabilities.encoders[r.codec] || []);
  const encoderOptions: Option[] = [
    ["auto", "Auto"],
    ["cpu", ENCODERS.cpu],
  ];
  for (const kind of detected || [])
    if (kind !== "cpu") encoderOptions.push([kind, ENCODERS[kind] || kind.toUpperCase()]);
  if (!encoderOptions.some(option => option[0] === r.encoder))
    encoderOptions.push([
      r.encoder,
      (ENCODERS[r.encoder] || r.encoder.toUpperCase()) +
        (!detected ? "" : r.options ? " (not detected)" : " (not detected; uses CPU)"),
    ]);
  // Converting only the audio copies the video: only the audio and container choices apply.
  const kind = r.action === "repair" ? "repair" : rules.audioOnly(r) ? "audio" : "video";
  const crf = rules.constantQuality(r);
  const [best, smallest] = rules.CRF_RANGE[r.codec];
  const preset = rules.QUALITIES.find(item => item[0] === r.quality && item[0] !== "crf");
  const speed = Math.max(
    0,
    rules.SPEEDS.findIndex(item => item[0] === (r.speed || "medium")),
  );
  const resize = r.action === "resize";
  const resolution = !resize ? "same" : customSize ? "custom" : r.width + "x" + r.height;
  // The video settings, so looking at the other kinds does not lose them.
  const videoSettings = React.useRef<Profile>({ ...r, action: "reencode", audio: undefined });
  const setKind = (next: string) => {
    if (next === kind) return;
    if (kind === "video") videoSettings.current = r;
    if (next === "audio") update({ action: "reencode", audio: "only" });
    else if (next === "repair") update({ action: "repair", check: "quick" });
    else props.onChange(rules.fitRecipe(copy({ ...videoSettings.current, id: r.id, name: r.name })));
  };
  const level = (
    <ui.SettingsToggle
      label={<span title={rules.LEVEL_HELP}>Level volume</span>}
      checked={Boolean(r.level)}
      onChange={level => update({ level: level || undefined })}
    />
  );
  const container = field(id + "-format", "Container", r.format, v => update({ format: v as Recipe["format"] }), [
    ["keep", "Same as original"],
    ["allow", "MP4 or MKV if needed"],
  ]);
  const qualityLevel = crf != null && (
    <ui.Field id={id + "-crf"} label="Quality level">
      <Slider
        value={best + smallest - crf}
        min={best}
        max={smallest}
        low="Smaller file"
        high="Better picture"
        text={preset ? preset[1] + " · " + crf : "CRF " + crf}
        title={rules.qualityHint(r)}
        onChange={event => props.onChange(rules.withCrf(r, best + smallest - Number(event.target.value)))}
      />
    </ui.Field>
  );
  const codec = field(
    id + "-codec",
    "Video codec",
    r.codec,
    v => props.onChange(rules.withCodec(r, v as Recipe["codec"])),
    [
      ["h264", "H.264 · plays everywhere"],
      ["hevc", "H.265 · smaller files"],
    ],
  );
  const encodingSpeed = (
    <ui.Field id={id + "-speed"} label="Encoding speed">
      <Slider
        value={speed}
        min={0}
        max={rules.SPEEDS.length - 1}
        low="Faster"
        high="Slower"
        text={rules.SPEEDS[speed][1]}
        title="How long encoding takes, not how the video plays. Slower usually gives a cleaner picture, a smaller file or both; the effect is small on a GPU."
        onChange={event => {
          const value = rules.SPEEDS[Number(event.target.value)][0];
          update({ speed: value === "medium" ? undefined : value });
        }}
      />
    </ui.Field>
  );
  const encoder = field(
    id + "-encoder",
    "Encoder",
    r.encoder,
    encoder => update({ encoder }),
    encoderOptions,
    "Auto tries NVIDIA, Intel, then AMD before the CPU.",
  );
  const summary = advancedSummary(r);
  return (
    <>
      {field(id + "-profile-name", "Name", r.name, name => update({ name }))}
      <div className="dirty-tasks-encoding-row">
        <span id={id + "-kind"}>Type</span>
        <div className="dirty-tasks-encoding-segments" role="group" aria-labelledby={id + "-kind"}>
          {KINDS.map(([value, label, help]) => (
            <button key={value} type="button" aria-pressed={kind === value} title={help} onClick={() => setKind(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {kind === "audio" && (
        <>
          <div className="dirty-tasks-encoding-row" title={rules.AUDIO_HELP.only}>
            <span className="dirty-tasks-encoding-row-label">
              Audio
              <span className="dirty-tasks-encoding-muted">The video is copied unchanged</span>
            </span>
            <span>{rules.AUDIO_MODES[0][1]}</span>
          </div>
          {level}
          {container}
        </>
      )}
      {kind === "repair" && (
        <>
          <RepairChecks profile={r} onChange={update} />
          {field(
            id + "-replace",
            "If damaged",
            r.replace ? "replace" : "",
            v => update({ replace: v === "replace" || undefined }),
            rules.REPAIR_RESULTS,
          )}
          {r.replace && <p className="dirty-tasks-encoding-muted">{rules.REPLACE_HELP}</p>}
          {qualityLevel}
          {codec}
          {container}
          <details className="dirty-tasks-encoding-advanced">
            <summary>
              <span>Advanced</span>
              <span className="dirty-tasks-encoding-muted">{summary}</span>
            </summary>
            <div className="dirty-tasks-encoding-rows">
              <ui.SettingsToggle
                label={<span title={rules.DIRECT_HELP}>Always re-encode what is damaged</span>}
                checked={Boolean(r.direct)}
                onChange={direct => update({ direct: direct || undefined })}
              />
              {encodingSpeed}
              {encoder}
            </div>
          </details>
        </>
      )}
      {kind === "video" && (
        <>
          {field(
            id + "-quality",
            "Quality",
            crf == null ? rules.quality(r) : "crf",
            v => {
              if (v === "crf") props.onChange(rules.withCrf(r, rules.CRF[r.codec].balanced));
              else update({ quality: v as Recipe["quality"], vmaf: r.vmaf || 95 });
            },
            rules.qualities(r.action),
            rules.qualityHint(r),
          )}
          {qualityLevel}
          {r.quality === "visual" &&
            field(id + "-vmaf", "Match", String(r.vmaf || 95), v => update({ vmaf: Number(v) }), rules.VMAF_TARGETS)}
          {rules.quality(r) === "custom" &&
            field(id + "-rate", "Video bitrate (Mbps)", r.mbps, mbps => update({ mbps }))}
          {field(
            id + "-preset",
            "Resolution",
            resolution,
            v => {
              setCustomSize(v === "custom");
              if (v === "same") return update({ action: "reencode" });
              const [width, height] = v === "custom" ? [r.width, r.height] : v.split("x").map(Number);
              update({ action: "resize", width, height });
            },
            [["same", "Same as original"] as Option].concat(
              rules.RESOLUTIONS.map((item): Option => [item[0], "At most " + item[1]]),
              [["custom", "Custom size"]],
            ),
            "A limit takes only videos above it and keeps the aspect ratio.",
          )}
          {resize && customSize && field(id + "-width", "Maximum width", r.width, width => update({ width }))}
          {resize && customSize && field(id + "-height", "Maximum height", r.height, height => update({ height }))}
          {codec}
          {resize ? (
            <div className="dirty-tasks-encoding-row" title={rules.AUDIO_HELP.aac}>
              <span>Audio</span>
              <span>{rules.AUDIO_MODES[0][1]}</span>
            </div>
          ) : (
            field(
              id + "-audio",
              "Audio",
              r.audio || "aac",
              v => update({ audio: v as Recipe["audio"] }),
              rules.AUDIO_MODES,
              rules.AUDIO_HELP[r.audio || "aac"],
            )
          )}
          {r.audio !== "keep" && level}
          <details className="dirty-tasks-encoding-advanced">
            <summary>
              <span>Advanced</span>
              <span className={refused ? "dirty-tasks-encoding-danger" : "dirty-tasks-encoding-muted"}>
                {refused ? "Check the extra FFmpeg options" : summary}
              </span>
            </summary>
            <div className="dirty-tasks-encoding-rows">
              {encodingSpeed}
              {field(
                id + "-fps",
                "Frame rate",
                String(r.fps || ""),
                v => update({ fps: Number(v) || undefined }),
                [["", "Same as original"] as Option].concat(rules.FRAME_RATES),
                "A limit drops frames evenly, so 50 fps becomes 25 and 59.94 becomes 29.97.",
              )}
              {field(id + "-bits", "Color", String(r.bits || ""), v => update({ bits: Number(v) || undefined }), [
                ["", "Same as original"],
                ["8", "8-bit · plays everywhere"],
                ...(r.codec === "hevc" ? [["10", "10-bit · smoother gradients"] as Option] : []),
              ])}
              {encoder}
              {container}
              <ExtraOptions id={id} profile={r} onChange={update} onRefused={setRefused} />
            </div>
          </details>
        </>
      )}
    </>
  );
}
