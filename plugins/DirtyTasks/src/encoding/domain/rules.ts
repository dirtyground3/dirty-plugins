import { constants as allConstants } from "@generated/dirtyTasks.settings";
const constants = allConstants.encoding;
import type { SceneCondition } from "../../../../DirtyPlugins/src/types";
import { extrasProblem } from "./extras";
import type {
  FileOperation,
  AudioMode,
  Profile,
  Quality,
  Recipe,
  Rule,
  SettingsValue,
  MediaFile,
  Sample,
  Option,
  LimitKey,
  RepairCheck,
} from "../types";
export const performanceSpec = constants.performance;
export const limitKeys = Object.keys(performanceSpec.fields) as LimitKey[];
export function limitError(key: LimitKey, value?: number) {
  const { min, max, label } = performanceSpec.fields[key];
  return value == null || (Number.isInteger(value) && value >= min && value <= max)
    ? ""
    : label + " must be a whole number from " + min + " to " + max + ".";
}
// Quality tables are generated from schemas/dirtyTasks.settings.json and shared with the
// Go server. QUALITY_MBPS_1080P is the typical video Mbps of each constant-quality preset
// for a 1080p, 30 fps output.
export const QUALITY_MBPS_1080P: Record<string, Record<string, number>> = constants.qualityMbps1080p;
export const CRF: Record<string, Record<string, number>> = constants.crf;
export const CRF_RANGE = constants.crfRange as Record<string, number[]>;
export const SPEEDS: Option[] = constants.speeds.map((item): Option => [item.value, item.label]);
export const FRAME_RATES: Option[] = constants.frameRates.map((item): Option => [String(item.value), item.label]);
export const QUALITIES: Option[] = constants.qualities.map((item): Option => [item.value, item.label]);
export const VMAF_TARGETS: Option[] = constants.vmafTargets.map((item): Option => [String(item.value), item.label]);
// Typical audio track, used only for the in-editor estimate; the planner
// measures the real audio and subtitle streams.
export const ESTIMATE_AUDIO_MBPS = 0.128;
export const RESOLUTIONS: Option[] = [
  ["854x480", "480p"],
  ["1280x720", "720p"],
  ["1920x1080", "1080p"],
  ["2560x1440", "1440p"],
  ["3840x2160", "2160p (4K)"],
];
export const ACTIONS: Record<string, string> = { resize: "Resize", reencode: "Reencode", repair: "Repair" };
/** What a video profile does with audio. Converting only the audio is a kind of profile of its own. */
export const AUDIO_MODES: Option[] = [
  ["aac", "Convert for browsers"],
  ["keep", "Same as original"],
];
export const AUDIO_HELP: Record<AudioMode, string> = {
  aac: "Audio that browsers cannot play, such as WMA, AC3 or MP2, becomes AAC. Other audio tracks are copied unchanged.",
  keep: "Every audio track is copied unchanged. Files with WMA, AC3 or similar audio still need Stash's live conversion to play.",
  only: "Copies the video unchanged and converts audio that browsers cannot play, such as WMA, AC3 or MP2, to AAC. Skips files that need no change or whose video browsers cannot play. Also takes files that the other rules leave unchanged.",
};

export const REPAIR_HELP =
  "Finds videos with the problems you choose and skips healthy ones. A damaged video is copied into a clean file without losing quality. Only what a copy cannot fix, the video or the audio, is re-encoded. Missing parts cannot be brought back.";
export const REPAIR_CHECKS = constants.repairChecks as {
  value: RepairCheck;
  label: string;
  cost: string;
  help: string;
}[];
export const checksFor = (rule: Pick<Recipe, "skipChecks">, check: RepairCheck) => !rule.skipChecks?.includes(check);
export const PICTURE_CHECKS: Option[] = [
  ["quick", "Key pictures"],
  ["", "Every frame"],
];
export const PICTURE_HELP =
  "Key pictures are the complete pictures in a video, usually one every few seconds. Checking only those is many times faster but can miss small damage.";
export const REPAIR_RESULTS: Option[] = [
  ["", "Add a repaired copy"],
  ["replace", "Replace the original file"],
];
export const REPLACE_HELP =
  "When the run ends, each original whose repair passed a check of every frame is deleted, or moved to Stash's trash folder if you set one.";
export const DIRECT_HELP = "Skips the lossless copy that a repair tries first. Turn it on when that copy did not help.";
/** A file's current Mbps with its sound, which is what Stash shows and filters by. Planning uses the video's alone. */
export const fileMbps = ({ identity, media }: Pick<FileOperation, "identity" | "media">) =>
  !media ? 0 : (identity && media.duration ? (identity.size * 8) / media.duration : media.bitrate) / 1e6;
const shortMbps = (value: number) => Number(value.toFixed(value < 1 ? 2 : 1));
/** The bitrate change in the list of files, such as "21 → ~12 Mbps". */
export function bitrateChange(op: FileOperation) {
  const target = shortMbps(Number(op.mbps || op.rule.mbps));
  if (op.convert) return target + " Mbps (original bitrate)";
  const current = shortMbps(fileMbps(op));
  const estimate = op.crf != null || op.rule.quality === "visual" ? "~" : "";
  return (current ? current + " → " : "") + estimate + target + " Mbps";
}
/** What a repair did, for the list of files. */
export function repairSummary(op: { status: string; remade?: string }) {
  if (op.remade)
    return (op.remade === "both" ? "Video and audio" : op.remade === "video" ? "Video" : "Audio") + " re-encoded";
  return (
    {
      completed: "Copied into a clean file",
      unchanged: "Nothing to repair",
      found: "Needs a repair",
      repaired: "Repaired",
    }[op.status] || "Not checked yet"
  );
}
export const LEVEL_HELP =
  "Raises quiet videos and lowers loud ones to a similar volume. Quiet and loud moments keep their difference. Videos that are already level are skipped or keep their audio.";

/** Rules that only change the audio copy the video. Earlier previews and runs store a separate action. */
export function audioOnly(rule: { action: string; audio?: string }) {
  return rule.action === "audio" || (rule.action === "reencode" && rule.audio === "only");
}
export const CODECS: Record<string, string> = { h264: "H.264", hevc: "H.265" };

export function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

export function bytes(value?: number): string {
  let amount = Number(value || 0),
    units = ["B", "KiB", "MiB", "GiB", "TiB"],
    index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index++;
  }
  return amount.toFixed(index ? 2 : 0) + " " + units[index];
}

// Encoded versions sit beside their originals: compare the new file with its
// original instead of reporting the extra disk space as a gain.
export function sizeComparison(output?: number, original?: number): string {
  let percent = original ? Math.round((1 - Number(output || 0) / original) * 100) : 0;
  return percent > 0 ? percent + "% smaller" : percent < 0 ? -percent + "% larger" : "the same size";
}

export function createdFiles(output: number, original: number, count: number): string {
  let comparison = sizeComparison(output, original);
  if (comparison === "the same size")
    return count > 1 ? "Created files of the same size" : "Created a file of the same size";
  return count > 1 ? "Created " + comparison + " files" : "Created a " + comparison + " file";
}

export const newId = (kind: string) => kind + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);

/** The profiles that settings start with. After that they are like any other. */
export const DEFAULT_PROFILES = constants.profiles as Profile[];
/** The rules that settings start with until they are first saved. */
export const DEFAULT_RULES: Rule[] = constants.rules;

export function findProfile(id: string, profiles: Profile[]): Profile | undefined {
  return profiles.find(profile => profile.id === id);
}

export function newRule(profiles: Profile[] = DEFAULT_PROFILES): Rule {
  return {
    id: newId("rule"),
    name: "New rule",
    enabled: false,
    condition: { scene: {}, find: {}, query: "" },
    profile: (findProfile(DEFAULT_PROFILES[0].id, profiles) || profiles[0])?.id || "",
  };
}

export function newProfile(from: Profile = DEFAULT_PROFILES[0], name = "New profile"): Profile {
  return { ...copy(from), id: newId("profile"), name };
}

/** The parts of the settings a preview depends on: file limits, unused profiles and profile names are not. */
export function planKey(value: SettingsValue): string {
  return JSON.stringify(
    value.rules.map(({ maxFiles: _maxFiles, profile, ...rule }) => {
      const { id: _id, name: _name, ...recipe } = findProfile(profile, value.profiles) || { id: "", name: "" };
      return [rule, recipe];
    }),
  );
}

export function normalize(value: Partial<SettingsValue>): SettingsValue {
  let list = Array.isArray(value.rules) ? value.rules : value.profiles ? [] : DEFAULT_RULES;
  return {
    schemaVersion: 1,
    performance: { profile: performanceSpec.defaultProfile, ...value.performance },
    profiles: (Array.isArray(value.profiles) ? value.profiles : DEFAULT_PROFILES).map(fitRecipe),
    rules: list.map(fitCondition),
  };
}

/** The scene filter editor's All scenes flag is an empty filter here. */
function fitCondition(rule: Rule): Rule {
  if (!rule.condition || !("all" in rule.condition)) return rule;
  const { all: _all, ...condition } = rule.condition;
  return { ...rule, condition };
}

/** Drops choices that the profile's action does not offer. */
export function fitRecipe(profile: Profile): Profile {
  let next = profile;
  if ("audio" in next && (next.action !== "reencode" || next.audio === "aac")) {
    const { audio: _audio, ...rest } = next;
    next = rest;
  }
  if ("level" in next && (!next.level || next.audio === "keep")) {
    const { level: _level, ...rest } = next;
    next = rest;
  }
  if ("check" in next && (next.action !== "repair" || next.check !== "quick")) {
    const { check: _check, ...rest } = next;
    next = rest;
  }
  if ("skipChecks" in next) {
    const { skipChecks: chosen, ...rest } = next;
    const skipChecks = REPAIR_CHECKS.map(check => check.value).filter(
      check => next.action === "repair" && Array.isArray(chosen) && chosen.includes(check),
    );
    next = skipChecks.length ? { ...rest, skipChecks } : rest;
  }
  if ("direct" in next && (next.action !== "repair" || next.direct !== true)) {
    const { direct: _direct, ...rest } = next;
    next = rest;
  }
  if ("replace" in next && (next.action !== "repair" || next.replace !== true)) {
    const { replace: _replace, ...rest } = next;
    next = rest;
  }
  if (next.action === "repair") {
    const { level: _level, fps: _fps, bits: _bits, options: _options, filters: _filters, ...rest } = next;
    next = constantQuality(rest) == null ? { ...rest, quality: "balanced" } : rest;
  }
  if (next.crf != null && next.quality !== "crf") {
    const { crf: _crf, ...rest } = next;
    next = rest;
  }
  if (next.bits === 10 && next.codec !== "hevc") {
    const { bits: _bits, ...rest } = next;
    next = rest;
  }
  return next.action === "resize" && next.quality === "source" ? { ...next, quality: "balanced" } : next;
}

/** The ways to set the quality. The presets are points on the constant quality slider. */
export function qualities(action: string): Option[] {
  return QUALITIES.filter(item => !(item[0] in CRF.h264) && (action !== "resize" || item[0] !== "source"));
}

/** The CRF of a preset or of the slider; undefined when something else sets the quality. */
export function constantQuality(rule: Pick<Recipe, "quality" | "crf" | "codec">): number | undefined {
  return rule.quality === "crf" ? Number(rule.crf) : (CRF[rule.codec] || CRF.h264)[rule.quality || ""];
}

/** A preset's CRF is stored as the preset, so returning to it finds the files already encoded with it. */
export function withCrf<T extends Recipe>(rule: T, crf: number): T {
  const preset = Object.keys(CRF[rule.codec]).find(key => CRF[rule.codec][key] === crf) as Quality | undefined;
  const { crf: _crf, ...rest } = rule;
  return (preset ? { ...rest, quality: preset } : { ...rest, quality: "crf", crf }) as T;
}

/** The same CRF looks different in each codec, so the slider keeps its place instead. */
export function withCodec(profile: Profile, codec: Recipe["codec"]): Profile {
  const next = { ...profile, codec };
  return fitRecipe(
    profile.quality === "crf"
      ? withCrf(next, Number(profile.crf) + CRF_RANGE[codec][0] - CRF_RANGE[profile.codec][0])
      : next,
  );
}

export function quality(rule: Pick<Recipe, "quality">): string {
  return rule.quality || "custom";
}

export function validation(value: SettingsValue): string {
  const performance = value.performance;
  if (performance) {
    if (performance.profile !== "custom" && !performanceSpec.profiles.some(p => p.value === performance.profile))
      return "Choose a performance profile.";
    if (performance.priority != null && !performanceSpec.priorities.some(p => p.value === performance.priority))
      return "Choose a process priority.";
    if (performance.fallback != null && !performanceSpec.fallbacks.some(p => p.value === performance.fallback))
      return "Choose a hardware fallback.";
    if (performance.waitForSpace != null && typeof performance.waitForSpace !== "boolean")
      return "Choose whether to wait for disk space.";
    for (const key of limitKeys) {
      const error = limitError(key, performance[key]);
      if (error) return error;
    }
    const folders = performance.folders || [];
    if (folders.length > performanceSpec.maxFolders) return "Too many folder limits.";
    if (new Set(folders.map(item => item.path)).size !== folders.length) return "Choose each folder only once.";
    for (const folder of folders) {
      if (!folder.path || folder.files == null || limitError("files", folder.files))
        return "Choose a folder and a valid file limit.";
    }
  }
  let ids: Record<string, boolean> = {};
  for (const r of value.rules) {
    if (!r.id || ids[r.id]) return "Rules need unique IDs.";
    ids[r.id] = true;
    if (limitError("files", r.maxFiles)) return "Check the file limit for “" + r.name + "”.";
    if (r.enabled && !r.name.trim()) return "Name each enabled rule.";
    if (!findProfile(r.profile, value.profiles)) return "Choose a profile for “" + r.name + "”.";
  }
  for (const p of value.profiles) {
    if (!p.id || ids[p.id]) return "Profiles need unique IDs.";
    ids[p.id] = true;
    const error = profileError(p);
    if (error) return error;
  }
  return "";
}

export function profileError(p: Profile): string {
  if (!p.name.trim()) return "Name each profile.";
  const problem = recipeError(p);
  return problem && "Profile “" + p.name + "”: " + problem;
}

function recipeError(r: Recipe): string {
  if (!(r.action in ACTIONS)) return "choose an action.";
  if (r.audio != null && (r.action !== "reencode" || !(r.audio in AUDIO_HELP)))
    return "choose what happens to the audio.";
  if (r.level != null && (typeof r.level !== "boolean" || r.audio === "keep")) return "check Level volume.";
  if (r.action === "repair" && !REPAIR_CHECKS.some(check => checksFor(r, check.value)))
    return "turn on at least one check.";
  if (r.speed != null && !SPEEDS.some(item => item[0] === r.speed)) return "choose an encoding speed.";
  if (r.fps != null && !FRAME_RATES.some(item => Number(item[0]) === r.fps)) return "choose a frame rate limit.";
  if (r.bits != null && r.bits !== 8 && !(r.bits === 10 && r.codec === "hevc"))
    return "color must be 8-bit, or 10-bit with H.265.";
  if ([r.options, r.filters].some(text => text != null && typeof text !== "string")) return "check the extra options.";
  const extras = extrasProblem(r);
  if (extras) return extras + ".";
  // Converting only the audio copies the video, so the video settings stay hidden and unchecked.
  if (audioOnly(r)) return "";
  const [low, high] = CRF_RANGE[r.codec] || CRF_RANGE.h264;
  if (r.quality === "crf" && !(Number.isInteger(r.crf) && Number(r.crf) >= low && Number(r.crf) <= high))
    return "constant quality must be a whole number from " + low + " to " + high + ".";
  if (r.quality === "visual" && !VMAF_TARGETS.some(item => Number(item[0]) === r.vmaf))
    return "choose a visual quality target.";
  if (quality(r) === "custom" && (!Number.isFinite(Number(r.mbps)) || Number(r.mbps) < 0.05 || Number(r.mbps) > 1000))
    return "the video bitrate must be 0.05–1000 Mbps.";
  if (
    r.action === "resize" &&
    [r.width, r.height].some(v => !Number.isInteger(Number(v)) || Number(v) < 2 || Number(v) > 16384)
  )
    return "dimensions must be whole numbers from 2 to 16384.";
  return "";
}

export function visualPreset(vmaf?: number): string {
  return Number(vmaf) >= 96 ? "high" : Number(vmaf) >= 94 ? "balanced" : "small";
}

/** The frame rate after the limit. The server drops frames evenly by the same rule. */
export function reducedRate(fps: number, limit?: number): number {
  if (!limit || fps <= limit * 1.02) return fps;
  const rate = fps / Math.ceil(fps / limit - 0.02);
  return rate < limit * 0.8 ? limit : rate;
}

/** The usual 1080p bitrate of a CRF: each step from the measured presets multiplies it by the same factor. */
function typicalMbps(codec: string, crf: number): number {
  const values = CRF[codec],
    rates = QUALITY_MBPS_1080P[codec],
    other = crf < values.balanced ? "high" : "small";
  const steps = (crf - values.balanced) / (values[other] - values.balanced);
  return rates.balanced * Math.pow(rates[other] / rates.balanced, steps);
}

export function targetMbps(rule: Recipe, width: number, height: number, fps?: number, sourceBitrate?: number): number {
  if (quality(rule) === "custom") return Number(rule.mbps);
  if (rule.quality === "source") return Number(sourceBitrate || 0) / 1e6;
  let base =
    rule.quality === "crf"
      ? typicalMbps(rule.codec, Number(rule.crf))
      : (QUALITY_MBPS_1080P[rule.codec] || QUALITY_MBPS_1080P.h264)[
          rule.quality === "visual" ? visualPreset(rule.vmaf) : rule.quality || ""
        ];
  let motion = Math.sqrt(Math.max(1, Math.min(reducedRate(Number(fps) || 30, rule.fps), 120) / 30));
  return (
    Math.round(Math.max(0.2, base * Math.pow(Math.max(1, width * height) / (1920 * 1080), 0.75) * motion) * 100) / 100
  );
}

export function outputSize(width: number, height: number, rule: Recipe): [number, number] {
  if (rule.action !== "resize") return [width, height];
  let bw = Number(rule.width),
    bh = Number(rule.height);
  if (height > width && bw > bh) {
    let swap = bw;
    bw = bh;
    bh = swap;
  }
  let factor = Math.min(1, bw / width, bh / height);
  if (factor === 1) return [width, height];
  return [Math.max(2, Math.floor((width * factor) / 2) * 2), Math.max(2, Math.floor((height * factor) / 2) * 2)];
}

export function fileBitrates(rule: Recipe, file: MediaFile): { source: number; target: number } | null {
  if (
    audioOnly(rule) ||
    rule.action === "repair" ||
    quality(rule) === "source" ||
    !Number(file.size) ||
    !Number(file.duration) ||
    !file.width ||
    !file.height
  )
    return null;
  let output = outputSize(file.width, file.height, rule);
  let rate = Number(file.frame_rate) || 0;
  if (
    rule.action === "resize" &&
    output[0] === file.width &&
    output[1] === file.height &&
    reducedRate(rate, rule.fps) === rate
  )
    return null;
  let target = targetMbps(rule, output[0], output[1], file.frame_rate);
  let source = Number(file.bit_rate) / 1e6 - ESTIMATE_AUDIO_MBPS;
  // The planner never raises a bitrate; such files are skipped or converted as-is.
  if (source > 0 && source <= target) return null;
  return { source, target };
}

export function fileSaving(rule: Recipe, file: MediaFile): number {
  let rates = fileBitrates(rule, file);
  if (!rates) return 0;
  return Math.max(
    0,
    Number(file.size) - (((rates.target + ESTIMATE_AUDIO_MBPS) * 1e6 * Number(file.duration)) / 8) * 1.02,
  );
}

export function estimate(rule: Recipe, sample: Sample) {
  let sampledBytes = 0,
    savedBytes = 0,
    seconds = 0,
    sourceBits = 0,
    targetBits = 0;
  sample.scenes.forEach(scene => {
    (scene.files || []).forEach(file => {
      let rates = fileBitrates(rule, file),
        duration = Number(file.duration) || 0;
      sampledBytes += Number(file.size) || 0;
      savedBytes += fileSaving(rule, file);
      if (rates && rates.source > 0) {
        seconds += duration;
        sourceBits += rates.source * duration;
        targetBits += rates.target * duration;
      }
    });
  });
  let exact = sample.scenes.length >= sample.count;
  let saved = exact ? savedBytes : sampledBytes ? (sample.filesize * savedBytes) / sampledBytes : 0;
  // Duration-weighted average video bitrate of the files that would shrink.
  return {
    saved,
    // Stash's own total leaves out a scene's other files.
    total: exact ? sampledBytes : sample.filesize,
    sampled: sample.scenes.length,
    exact,
    sourceMbps: seconds ? sourceBits / seconds : 0,
    targetMbps: seconds ? targetBits / seconds : 0,
  };
}

export function qualityHint(rule: Recipe): string {
  if (quality(rule) === "custom")
    return (
      "Video bitrate for every file, never above its original bitrate. Audio and subtitles are kept as they are" +
      (rule.audio === "keep" ? "." : ", except audio browsers cannot play, which becomes AAC.")
    );
  if (rule.quality === "visual")
    return "When the run reaches each video, it test-encodes three short clips and keeps the smallest setting that still looks this close to the original, measured with VMAF. That adds about half a minute per video; Preview stays quick and shows typical estimates.";
  if (rule.quality === "source")
    return (
      "Keeps each video's bitrate, so files stay about the same size; a better codec then looks better, not smaller. " +
      "For the same look in less space, choose Match visual quality. Videos already in " +
      CODECS[rule.codec] +
      " are skipped."
    );
  let width = rule.action === "resize" ? Number(rule.width) : 1920,
    height = rule.action === "resize" ? Number(rule.height) : 1080;
  let label = (RESOLUTIONS.find(item => item[0] === width + "x" + height) || [0, width + "×" + height])[1];
  return (
    "Constant quality (CRF " +
    constantQuality(rule) +
    "): each scene gets the bits it needs, never more than the original. " +
    "Typically about " +
    targetMbps(rule, width, height) +
    " Mbps for " +
    label +
    " " +
    CODECS[rule.codec] +
    "; sizes vary with the content."
  );
}

export const FIELD_LABELS: Record<string, string> = {
  rating100: "Rating",
  o_counter: "O count",
  play_count: "Play count",
  play_duration: "Play time",
  resume_time: "Resume time",
  file_count: "File count",
  tag_count: "Tag count",
  performer_count: "Performer count",
  video_codec: "Video codec",
  audio_codec: "Audio codec",
  frame_rate: "Frame rate",
  average_resolution: "Average resolution",
  is_missing: "Missing",
  has_markers: "Has markers",
  performer_favorite: "Favorite performer",
  performer_tags: "Performer tags",
  performer_age: "Performer age",
  studios: "Studio",
  groups: "Groups",
  galleries: "Galleries",
  created_at: "Created",
  updated_at: "Updated",
  last_played_at: "Last played",
  stash_id_endpoint: "StashID",
  code: "Studio code",
  url: "URL",
};
export const NOUNS: Record<string, [string, string]> = {
  tags: ["tag", "tags"],
  performer_tags: ["tag", "tags"],
  performers: ["performer", "performers"],
  studios: ["studio", "studios"],
  groups: ["group", "groups"],
  galleries: ["gallery", "galleries"],
};
export const RESOLUTION_ENUMS: Record<string, string> = {
  VERY_LOW: "144p",
  LOW: "240p",
  R360P: "360p",
  STANDARD: "480p",
  WEB_HD: "540p",
  STANDARD_HD: "720p",
  FULL_HD: "1080p",
  QUAD_HD: "1440p",
  FOUR_K: "4K",
  FIVE_K: "5K",
  SIX_K: "6K",
  SEVEN_K: "7K",
  EIGHT_K: "8K",
  HUGE: "Huge",
};
export const OPERATORS: Record<string, string> = {
  EQUALS: "=",
  NOT_EQUALS: "≠",
  GREATER_THAN: ">",
  LESS_THAN: "<",
  INCLUDES: "contains",
  EXCLUDES: "doesn't contain",
  MATCHES_REGEX: "matches",
  NOT_MATCHES_REGEX: "doesn't match",
};

export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] || (key.charAt(0).toUpperCase() + key.slice(1)).replace(/_/g, " ");
}

export function countLabel(type: string, count: number): string {
  let noun = NOUNS[type] || ["item", "items"];
  return count + " " + noun[count === 1 ? 0 : 1];
}

export function clock(seconds: number): string {
  let h = Math.floor(seconds / 3600),
    m = Math.floor((seconds % 3600) / 60),
    s = Math.round(seconds % 60);
  return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (s < 10 ? "0" : "") + s;
}

export function formatValue(type: string, value: unknown): string {
  if (value === true || value === "true") return "yes";
  if (value === false || value === "false") return "no";
  if (type === "rating100" && Number.isFinite(Number(value))) {
    let stars = Math.round(Number(value) / 2) / 10;
    return stars + (stars === 1 ? " star" : " stars");
  }
  if (/^(duration|play_duration|resume_time)$/.test(type) && Number.isFinite(Number(value)))
    return clock(Number(value));
  if (type === "bitrate" && Number.isFinite(Number(value))) return Number(value) / 1e6 + " Mbps";
  if (/resolution$/.test(type)) return RESOLUTION_ENUMS[String(value)] || String(value).replace(/k$/, "K");
  if (typeof value === "string" && /^[A-Z][A-Z0-9_]*$/.test(value)) return value.toLowerCase().replace(/_/g, " ");
  return typeof value === "string" ? "“" + value + "”" : String(value);
}

export function names(items: unknown[], type: string, hideNames: boolean): string {
  if (hideNames || items.some(item => !isRecord(item) || !item.label)) return countLabel(type, items.length);
  let labels = items.map(item => (isRecord(item) ? String(item.label) : ""));
  return labels.slice(0, 3).join(", ") + (labels.length > 3 ? " +" + (labels.length - 3) + " more" : "");
}

export function describeCriterion(
  type: string,
  modifier: string | undefined,
  value: unknown,
  hideNames: boolean,
): string {
  let label = fieldLabel(type);
  if (/^(AND|OR|NOT)$/.test(type)) return "Combined filter";
  if (modifier === "IS_NULL") return label + " is empty";
  if (modifier === "NOT_NULL") return label + " is set";
  let group = isRecord(value) && Array.isArray(value.items) ? value : null;
  if (group || Array.isArray(value)) {
    let included = group ? (group.items as unknown[]) : (value as unknown[]),
      excluded = group && Array.isArray(group.excluded) ? group.excluded : [];
    let prefix = modifier === "INCLUDES_ALL" ? "all of " : modifier === "EXCLUDES" ? "not " : "";
    let text = included.length ? label + ": " + prefix + names(included, type, hideNames) : label + ": any";
    return text + (excluded.length ? ", not " + names(excluded, type, hideNames) : "");
  }
  if (isRecord(value) && "value" in value) {
    if (modifier === "BETWEEN" || modifier === "NOT_BETWEEN")
      return (
        label +
        (modifier === "NOT_BETWEEN" ? " not" : "") +
        " between " +
        formatValue(type, value.value) +
        " and " +
        formatValue(type, value.value2)
      );
    value = value.value;
  }
  return modifier && OPERATORS[modifier]
    ? label + " " + OPERATORS[modifier] + " " + formatValue(type, value)
    : label + ": " + formatValue(type, value);
}

export function duration(seconds: number): string {
  if (seconds < 60) return "less than a minute";
  let minutes = Math.round(seconds / 60);
  if (minutes < 60) return "about " + minutes + " min";
  let hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  if (hours >= 48) return "about " + Math.round(minutes / 1440) + " days";
  return "about " + hours + " h" + (rest ? " " + rest + " min" : "");
}
export const timeLeft = (seconds: number) => duration(seconds) + " left";

export function braces(text: string): string {
  let quoted = false,
    escaped = false,
    out = "";
  for (let i = 0; i < text.length; i++) {
    let c = text.charAt(i);
    if (escaped) escaped = false;
    else if (c === "\\" && quoted) escaped = true;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === "(") c = "{";
    else if (!quoted && c === ")") c = "}";
    out += c;
  }
  return out;
}

export function queryCriteria(query?: string): Criterion[] {
  return String(query || "")
    .split("&")
    .filter(part => part.indexOf("c=") === 0)
    .map(part => {
      try {
        return JSON.parse(braces(decodeURIComponent(part.slice(2).replace(/\+/g, " "))));
      } catch (error) {
        return null;
      }
    })
    .filter(criterion => criterion && typeof criterion.type === "string");
}

export function filterSummary(condition: SceneCondition, hideNames?: boolean): string {
  let labels = queryCriteria(condition.query).map(c =>
    describeCriterion(c.type, c.modifier, c.value, Boolean(hideNames)),
  );
  if (!labels.length)
    labels = Object.keys(condition.scene || {}).map(key => {
      let entry = condition.scene![key],
        criterion = isRecord(entry) && "modifier" in entry ? entry : null;
      return describeCriterion(
        key,
        criterion ? String(criterion.modifier) : undefined,
        criterion ? ("value2" in criterion ? criterion : criterion.value) : entry,
        Boolean(hideNames),
      );
    });
  if (condition.find?.q) labels.unshift("Search “" + condition.find.q + "”");
  return labels.join(" · ") || "All scenes";
}

function checkSummary(rule: Recipe): string {
  const on = REPAIR_CHECKS.filter(check => checksFor(rule, check.value));
  return (
    (on.length === REPAIR_CHECKS.length
      ? "all checks"
      : on.every(check => check.cost === "Cheap")
        ? on.length + " cheap check" + (on.length === 1 ? "" : "s")
        : on.length + " of " + REPAIR_CHECKS.length + " checks") +
    (checksFor(rule, "picture") && !rule.check ? ", every frame" : "")
  );
}

export function actionSummary(rule: Recipe): string {
  if (audioOnly(rule)) return "Audio for browsers" + (rule.level ? " · volume leveled" : "") + " · video copied";
  if (rule.action === "repair")
    return (
      "Repair · " + checkSummary(rule) + " · " + (rule.replace ? "replaces the original file" : "adds a repaired copy")
    );
  let parts = [ACTIONS[rule.action]];
  if (rule.action === "resize")
    parts.push(
      "max " +
        (RESOLUTIONS.find(item => item[0] === rule.width + "x" + rule.height) || [
          0,
          rule.width + "×" + rule.height,
        ])[1],
    );
  parts.push(CODECS[rule.codec] || rule.codec);
  parts.push(
    quality(rule) === "custom"
      ? rule.mbps + " Mbps"
      : rule.quality === "source"
        ? "same bitrate"
        : rule.quality === "visual"
          ? "visual match VMAF " + rule.vmaf
          : rule.quality === "crf"
            ? "CRF " + rule.crf
            : (QUALITIES.find(item => item[0] === rule.quality) || ["", rule.quality || ""])[1].toLowerCase(),
  );
  if (rule.speed) parts.push((SPEEDS.find(item => item[0] === rule.speed) || ["", rule.speed])[1].toLowerCase());
  if (rule.fps) parts.push("max " + rule.fps + " fps");
  if (rule.bits === 10) parts.push("10-bit");
  if (rule.options || rule.filters) parts.push("extra FFmpeg options");
  if (rule.audio === "keep") parts.push("audio kept");
  if (rule.level) parts.push("volume leveled");
  return parts.join(" · ");
}

interface Criterion {
  type: string;
  modifier?: string;
  value?: unknown;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
