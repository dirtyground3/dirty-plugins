import type { ReactNode } from "react";
import type { PanelProps, SceneCondition } from "../../../DirtyPlugins/src/types";
import type { TaskHistory, TaskTab } from "../history";
export type AutomationMode = "manual" | "scan" | "generate" | "schedule";
export interface MoveRule {
  name: string;
  condition: SceneCondition;
  destinationRoot: string;
  hierarchyLevels: string[];
}
export type DestinationOverrides = Record<string, string>;
export interface Settings extends Record<string, unknown> {
  moveEnabled: boolean;
  moveRules: MoveRule[];
  renameEnabled: boolean;
  renameRequireStashId: boolean;
  renamePattern: string;
  maxFilenameLength: number;
  multiValueSeparator: string;
  automationMode: AutomationMode;
  tagUpdateEnabled: boolean;
  taggerEndpoint: string;
  approvedStrategyHash: string;
  approvedPlanDigest: string;
}
export interface Operation {
  scene_id: string;
  scene_title: string;
  file_id: string;
  source?: string;
  destination_root?: string;
  destination_rule?: number;
  cross_source?: boolean;
  can_route?: boolean;
  source_path: string;
  destination_path: string;
  status: "ready" | "warning" | "blocked" | "unchanged";
  actions: string[];
  warnings: string[];
  blocked_scenes?: { id: string; title?: string }[];
}
export interface Summary {
  cross_source?: number;
  ready?: number;
  moves?: number;
  renames?: number;
  warnings?: number;
  unchanged?: number;
  blocked?: number;
}
export interface Preview {
  roots?: string[];
  overrides?: DestinationOverrides;
  settings?: Record<string, unknown>;
  strategy_hash: string;
  plan_digest: string;
  summary: Summary;
  operations: Operation[];
  total: number;
}
export type PreviewFilter = "all" | "ready" | "move" | "rename" | "warning" | "unchanged" | "blocked" | "cross_source";
export type Variable = readonly [token: string, label: string, group: string];
export interface SettingsProps extends PanelProps {
  history?: TaskHistory;
  active?: TaskTab;
  recovery?: ReactNode;
  onTagsDirtyChange?(dirty: boolean): void;
  executionMode?: AutomationMode;
  triggers?: Partial<Record<"move" | "rename" | "tags", ReactNode>>;
}
