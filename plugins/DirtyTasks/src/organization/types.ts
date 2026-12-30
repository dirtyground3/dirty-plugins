import type { ReactNode } from "react";
import type { SceneCondition } from "../../../DirtyPlugins/src/types";
import type { RunMode } from "../execution";
import type { TaskHistory, TaskTab } from "../history";
export interface MoveRule {
  name: string;
  condition: SceneCondition;
  requireVariables?: boolean;
  /** Leaves a scene's other files where they are. */
  primaryOnly?: boolean;
  destinationRoot: string;
  hierarchyLevels: string[];
}
export interface RenameRule {
  name: string;
  condition: SceneCondition;
  requireVariables?: boolean;
  /** Leaves a scene's other files as they are. */
  primaryOnly?: boolean;
  pattern: string;
}
/** Merge keeps every existing value; Replace lets the source's values win. */
export type UpdateMode = "merge" | "replace";
export interface Settings extends Record<string, unknown> {
  moveEnabled: boolean;
  moveRules: MoveRule[];
  renameEnabled: boolean;
  renameRules: RenameRule[];
  /** 0 follows the limit of the system Stash runs on. */
  maxFilenameLength: number;
  multiValueSeparator: string;
  automationMode: RunMode;
  tagUpdateEnabled: boolean;
  taggerEndpoint: string;
  tagUpdateMode: UpdateMode;
  tagCreateMissing: boolean;
  performerUpdateEnabled: boolean;
  performerEndpoint: string;
  performerUpdateMode: UpdateMode;
  /** Details a performer update leaves alone, in the order of PERFORMER_FIELDS. */
  performerSkippedFields: string[];
  approvedStrategyHash: string;
}
export interface Operation {
  scene_id: string;
  file_id: string;
  destination_rule?: number;
  rename_rule?: number;
  cross_source?: boolean;
  source_path: string;
  destination_path: string;
  status: "ready" | "warning" | "blocked" | "unchanged";
  actions: string[];
  warnings: string[];
  blocked_scenes?: { id: string; title?: string }[];
  /** How many there are when only the first are listed. */
  blocked_scenes_total?: number;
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
  settings?: Record<string, unknown>;
  strategy_hash: string;
  plan_digest: string;
  summary: Summary;
  operations: Operation[];
  total: number;
}
export type PreviewFilter = "all" | "ready" | "move" | "rename" | "warning" | "unchanged" | "blocked" | "cross_source";
export type Variable = readonly [token: string, label: string, group: string];
export interface SettingsProps {
  configuration: Record<string, unknown>;
  onDirtyChange?(dirty: boolean): void;
  history?: TaskHistory;
  active?: TaskTab;
  recovery?: ReactNode;
  onTagsDirtyChange?(dirty: boolean): void;
  executionModes?: { move: RunMode; rename: RunMode };
  triggers?: Partial<Record<"move" | "rename" | "tags" | "performers", ReactNode>>;
}
