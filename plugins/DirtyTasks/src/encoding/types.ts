import type { ReactNode } from "react";
export type NumericDraft = number | string;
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
export type Quality = "high" | "balanced" | "small" | "visual" | "source" | "custom";
export interface Condition {
  scene?: Record<string, unknown>;
  find?: { q?: string; [key: string]: unknown };
  query?: string;
}
export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  trigger?: import("../execution").RunMode;
  condition: Condition;
  action: "resize" | "reencode";
  /** Reencode only: "aac" converts WMA audio (default), "keep" copies all audio, "only" copies the video. */
  audio?: AudioMode;
  // Keep raw field text until validation/save, including empty and invalid input.
  width: NumericDraft;
  height: NumericDraft;
  mbps: NumericDraft;
  quality?: Quality;
  vmaf?: number;
  codec: "h264" | "hevc";
  encoder: string;
  format: "keep" | "allow";
  maxFiles?: number;
}
export interface SettingsValue extends Record<string, unknown> {
  schemaVersion: number;
  rules: Rule[];
  automationPaused: boolean;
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
}
export interface FileOperation {
  id: string;
  sceneId: string;
  title: string;
  source: string;
  destination?: string;
  rule: Rule;
  status: string;
  savings: number;
  actualSavings?: number;
  addedBytes?: number;
  dimensions?: [number, number];
  crf?: number;
  vmaf?: number;
  mbps?: number;
  convert?: boolean;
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
  counts?: Partial<Record<"ready" | "blocked" | "unchanged" | "manual" | "completed" | "failed", number>>;
  operations?: FileOperation[];
  estimatedSavings?: number;
  actualSavings?: number;
  addedBytes?: number;
  originalBytes?: number;
  outputSize?: number;
  created?: number;
  automatic?: boolean;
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
  readyActions?: { resize: number; reencode: number; audio?: number };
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
export type FileActionMode = "makePrimary" | "deleteOriginals";
export interface Capabilities {
  encoders: Record<string, string[]>;
}
export interface OperationResults {
  listRuns: WorkflowRecord[];
  latestPreview: WorkflowRecord | null;
  getPreview: WorkflowRecord;
  getRun: WorkflowRecord;
  preview: WorkflowRecord;
  startRun: WorkflowRecord;
  capabilities: Capabilities;
  cancelPreview: unknown;
  discardPreview: unknown;
  cancelRun: unknown;
  pauseRun: unknown;
  resumeRun: unknown;
  retryRecovery: unknown;
  startAutomaticRun: unknown;
  makePrimary: WorkflowRecord;
  deleteOriginals: WorkflowRecord;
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
  renderTrigger?(rule: Rule): ReactNode;
  onDirtyChange?(id: string, dirty: boolean): void;
}
