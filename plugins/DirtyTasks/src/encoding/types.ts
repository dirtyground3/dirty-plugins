import type { SceneCondition } from "../../../DirtyPlugins/src/types";
export type NumericDraft = number | string;
export type RepairCheck = "sound" | "jumps" | "ending" | "audio" | "picture";
export type LimitKey = keyof typeof import("@generated/dirtyTasks.settings").constants.encoding.performance.fields;
export interface PerformanceSettings extends Partial<Record<LimitKey, number>> {
  profile: string;
  priority?: string;
  fallback?: string;
  waitForSpace?: boolean;
  folders?: { path: string; files: number }[];
}
export type Option = [string, string];
export type AudioMode = "aac" | "keep" | "only";
export type Quality = "high" | "balanced" | "small" | "crf" | "visual" | "source" | "custom";
/** What an encode does to a file. */
export interface Recipe {
  /** "repair" copies a damaged file into a clean one and re-encodes only what stays damaged. */
  action: "resize" | "reencode" | "repair";
  /** Reencode only: "aac" converts audio browsers cannot play (default), "keep" copies all audio, "only" copies the video. */
  audio?: AudioMode;
  /** Repair only: "quick" decodes keyframes only. Not stored when every frame is checked. */
  check?: "quick";
  /** Repair only: the checks that are off. Stored only when some are. */
  skipChecks?: RepairCheck[];
  /** Repair only: re-encodes what is damaged without trying a copy first. Stored only when on. */
  direct?: boolean;
  /** Repair only: deletes the original once a run ends. Stored only when on. */
  replace?: boolean;
  /** Evens out the volume. Stored only when on, and not with "keep". */
  level?: boolean;
  // Keep raw field text until validation/save, including empty and invalid input.
  width: NumericDraft;
  height: NumericDraft;
  mbps: NumericDraft;
  quality?: Quality;
  /** Only with quality "crf"; the presets store their name instead. */
  crf?: number;
  vmaf?: number;
  /** An encoder preset name. Medium is not stored. */
  speed?: string;
  /** Highest frame rate. Not stored when the original rate stays. */
  fps?: number;
  /** Color depth. Not stored when the original's stays. */
  bits?: number;
  /** Extra FFmpeg encoder options and video filters. Not stored when empty. */
  options?: string;
  filters?: string;
  codec: "h264" | "hevc";
  encoder: string;
  format: "keep" | "allow";
}
/** A named recipe that any number of rules can use. */
export interface Profile extends Recipe {
  id: string;
  name: string;
}
export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  condition: SceneCondition;
  profile: string;
  maxFiles?: number;
}
export interface SettingsValue extends Record<string, unknown> {
  schemaVersion: number;
  profiles: Profile[];
  rules: Rule[];
  performance: PerformanceSettings;
}
export interface MediaFile {
  size: number;
  duration: number;
  width: number;
  height: number;
  bit_rate?: number;
  frame_rate?: number;
}
export interface Sample {
  count: number;
  filesize: number;
  scenes: { files: MediaFile[] }[];
}
export interface MediaInfo {
  width: number;
  height: number;
  codec: string;
  bitrate: number;
  duration?: number;
}
export interface FileOperation {
  id: string;
  sceneId: string;
  title: string;
  source: string;
  destination?: string;
  rule: Recipe & { id: string; name: string };
  status: string;
  savings: number;
  addedBytes?: number;
  dimensions?: [number, number];
  crf?: number;
  vmaf?: number;
  mbps?: number;
  convert?: boolean;
  /** Volume change of each audio track in dB, once measured. */
  gains?: number[];
  /** What a repair re-encoded. Absent when copying was enough. */
  remade?: "audio" | "video" | "both";
  media?: MediaInfo;
  identity?: { size: number };
  reason?: string;
}
export interface WorkflowRecord {
  id: string;
  status: string;
  total: number;
  page: number;
  pages: number;
  counts?: Partial<
    Record<"ready" | "blocked" | "unchanged" | "completed" | "failed" | "found" | "repaired" | "repairing", number>
  >;
  operations?: FileOperation[];
  estimatedSavings?: number;
  addedBytes?: number;
  originalBytes?: number;
  created?: number;
  /** A file action of this run waits, runs or was interrupted. */
  fileActionPending?: boolean;
  /** This run only finds which files need a repair. */
  checkOnly?: boolean;
  error?: string;
  filesPerHour?: number;
  remainingSeconds?: number;
  parallelism?: number;
  progress?: {
    stage: string;
    progress: number | null;
    eta?: number | null;
    active?: { id: string; fileId: string; name?: string; stage: string; progress: number | null; encoder?: string }[];
    limits?: Partial<Record<LimitKey, number>>;
    used?: Partial<Record<LimitKey, number>>;
  };
  skipReasons?: [string, number][];
  cancelRequested?: boolean;
  pauseRequested?: boolean;
  readyActions?: { repair?: number };
  /** Its repairs delete originals. */
  replaces?: boolean;
  /** Files without damage. */
  healthy?: number;
  /** Files this check has read in full, of how many. */
  checked?: number;
  toCheck?: number;
  /** Roughly how long a check of this preview takes. */
  checkSeconds?: number;
  /** Files found to need a repair that no run has repaired. */
  repairable?: number;
  fileActions?: { makePrimary: boolean; deleteOriginals: boolean; error?: string };
  fileAction?: {
    mode: FileActionMode;
    status: "queued" | "running" | "completed" | "failed";
    changed: number;
    skipped: number;
    failed: number;
    reasons: [string, number][];
    progress?: { current: number; total: number; stage: string; progress: number | null };
  };
}
export type FileActionMode = "makePrimary" | "deleteOriginals" | "replaceOriginals";
export interface Capabilities {
  encoders: Record<string, string[]>;
}
/** FFmpeg's answer to a profile: the encoder it would use, its command, and what is wrong. */
export interface ProfileCheck {
  encoder?: string;
  command?: string;
  problem?: string;
}
export interface OperationResults {
  listRuns: WorkflowRecord[];
  latestPreview: WorkflowRecord | null;
  /** Nothing once the preview was cancelled, used or replaced. */
  getPreview: WorkflowRecord | null;
  getRun: WorkflowRecord;
  preview: WorkflowRecord;
  startRun: WorkflowRecord;
  startRepair: WorkflowRecord;
  capabilities: Capabilities;
  cancelPreview: unknown;
  discardPreview: unknown;
  cancelRun: unknown;
  pauseRun: unknown;
  resumeRun: unknown;
  retryRecovery: unknown;
  makePrimary: WorkflowRecord;
  deleteOriginals: WorkflowRecord;
  replaceOriginals: WorkflowRecord;
}
export type OperationMode = keyof OperationResults;
export type Operation = <M extends OperationMode>(
  mode: M,
  args?: Record<string, unknown>,
) => Promise<OperationResults[M]>;
export type Act = (mode: OperationMode, args?: Record<string, unknown>) => Promise<unknown>;
export interface SettingsProps {
  history?: import("../history").TaskHistory;
  active?: boolean;
  configuration?: Partial<SettingsValue>;
  onDirtyChange?(dirty: boolean): void;
}
