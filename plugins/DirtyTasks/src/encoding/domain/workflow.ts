import { duration } from "./rules";
import type { WorkflowRecord } from "../types";
export const FINISHED = ["completed", "failed", "cancelled"];
export const PLANNING = ["queued", "planning"];
export const RECOVERABLE = ["recovery", "running", "finalizing", "reconciling", "queued"];
/** Whether a run goes on by itself; one that is paused or needs recovery waits for the user. */
export const goesOn = (run: Pick<WorkflowRecord, "status" | "fileActionPending" | "fileAction">) =>
  ![...FINISHED, "paused", "recovery"].includes(run.status) ||
  Boolean(run.fileActionPending) ||
  ["queued", "running"].includes(run.fileAction?.status || "");
/** What to promise about the original files while this record works or for what it can start next, if anything. */
export function promise(
  kind: "preview" | "run",
  record: Pick<WorkflowRecord, "status" | "checkOnly" | "replaces" | "repairable" | "counts">,
) {
  const finished = FINISHED.includes(record.status);
  if (PLANNING.includes(record.status) ? kind === "preview" : record.checkOnly && !finished)
    return "Your files are only read, not changed.";
  const starts = kind === "preview" ? record.repairable || record.counts?.ready : finished ? record.repairable : true;
  return starts && !record.replaces ? "Your original files are kept." : "";
}
/** The colour of a file's state; one that waits has none. */
export function stateTone(status: string) {
  if (status === "completed" || status === "repaired") return "success";
  if (status === "found" || status === "blocked") return "warning";
  if (status === "failed") return "danger";
  if (status === "unchanged" || status === "cancelled") return "muted";
  return status === "ready" ? "waiting" : "info";
}
export const countFiles = (count: number) => count + (count === 1 ? " file" : " files");
export const foundFiles = ({ counts }: Pick<WorkflowRecord, "counts">) =>
  counts?.found ? countFiles(counts.found) + " needed a repair" : "nothing to repair";
export function runDescription(
  run: Pick<WorkflowRecord, "status" | "pauseRequested" | "checkOnly" | "counts" | "repairable" | "replaces">,
): string {
  if (run.status === "paused")
    return "Paused. Resume continues with the remaining files; an interrupted file starts over.";
  if (run.pauseRequested) return "Pausing… active encodes will stop and unfinished outputs will be discarded.";
  if (run.checkOnly && run.status === "running") return "Finds files that need a repair.";
  const { repaired = 0, repairing = 0, failed = 0 } = run.counts || {};
  if (run.checkOnly && run.repairable)
    return (
      (repaired + repairing ? countFiles(run.repairable) + " left to repair." : "Nothing has changed yet.") +
      (run.replaces ? " Repaired files will replace their originals." : "")
    );
  if (run.checkOnly && run.status === "completed") {
    if (repaired + repairing) return "Nothing is left to repair.";
    return failed
      ? countFiles(failed) + " could not be checked. No other file needs a repair."
      : "No file needs a repair.";
  }
  return "Status: " + run.status;
}
/** Tells whether a preview has files to repair and files to encode. */
export function previewWork(preview: Pick<WorkflowRecord, "counts" | "readyActions" | "healthy">) {
  const checks = preview.readyActions?.repair || 0;
  return {
    repairs:
      checks +
        (preview.counts?.found || 0) +
        (preview.counts?.repaired || 0) +
        (preview.counts?.repairing || 0) +
        (preview.healthy || 0) >
      0,
    encodes: (preview.counts?.ready || 0) > checks,
  };
}
export function previewDescription(
  preview: Pick<
    WorkflowRecord,
    | "status"
    | "cancelRequested"
    | "readyActions"
    | "counts"
    | "healthy"
    | "total"
    | "repairable"
    | "replaces"
    | "checkSeconds"
  >,
): string {
  if (preview.status === "queued") return "Waiting for Stash to start the preview task…";
  if (preview.cancelRequested) return "Stopping the preview…";
  if (preview.status === "planning") return "Looking at each file to see whether it needs work.";
  if (preview.status === "failed") return "Preview failed.";
  const { repairs, encodes } = previewWork(preview);
  const { ready = 0, found = 0, repaired = 0, repairing = 0 } = preview.counts || {};
  const checks = preview.readyActions?.repair || 0;
  const skipped =
    repairs && !encodes
      ? "need no repair or cannot be repaired"
      : encodes && !repairs
        ? "need no encoding or cannot be encoded"
        : "need nothing or cannot be processed";
  return (
    "Looked at " +
    countFiles(preview.total) +
    (preview.total > ready + found + repaired + repairing ? " and left out those that " + skipped : "") +
    (repaired + repairing ? "." : ". Nothing has changed yet.") +
    (checks
      ? " Check reads " +
        countFiles(checks) +
        " in full to find damage inside" +
        (preview.checkSeconds == null ? "." : ", which takes " + duration(preview.checkSeconds) + ".")
      : "") +
    (preview.repairable && preview.replaces ? " Repaired files will replace their originals." : "")
  );
}
