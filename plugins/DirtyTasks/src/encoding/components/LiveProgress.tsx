import { React } from "../../runtime";
import { performanceSpec, timeLeft } from "../domain/rules";
import type { LimitKey, WorkflowRecord } from "../types";

const resources: LimitKey[] = [
  "ffmpeg",
  "hardware",
  "software",
  "audio",
  "validation",
  "quality",
  "probes",
  "hashes",
  "cpu",
];

export function LiveProgress({ record, capture }: { record: WorkflowRecord; capture: boolean }) {
  const { active, limits, used } = record.progress || {};
  if (!active && record.filesPerHour == null && record.remainingSeconds == null) return null;
  return (
    <div className="dirty-tasks-encoding-live">
      <div className="dirty-ui-control-row">
        {active && (
          <strong>
            {record.checkOnly ? "Checking" : "Processing"} {active.length} / {record.parallelism} files
          </strong>
        )}
        <span className="dirty-ui-spacer" />
        {record.filesPerHour != null && <span>{record.filesPerHour} files/hour</span>}
        {record.remainingSeconds != null && (
          <span>{(record.filesPerHour != null ? " · " : "") + timeLeft(record.remainingSeconds)}</span>
        )}
      </div>
      {active?.map(item => (
        <div key={item.id} className="dirty-tasks-encoding-live-file">
          <span className="dirty-tasks-encoding-path">
            {capture ? "File hidden" : item.name || "File " + item.fileId}
          </span>
          <span>
            {item.stage}
            {item.encoder && item.encoder !== "copy" && " · " + item.encoder}
          </span>
          <progress max="1" value={item.progress ?? undefined} aria-label={item.stage} />
          <span>{item.progress == null ? "…" : Math.round(item.progress * 100) + "%"}</span>
        </div>
      ))}
      {limits && used && (
        <dl className="dirty-tasks-encoding-resources">
          {resources
            .filter(key => limits[key] != null)
            .map(key => (
              <div key={key}>
                <dt>{performanceSpec.fields[key].label}</dt>
                <dd>
                  {used[key] || 0} / {limits[key]}
                </dd>
              </div>
            ))}
        </dl>
      )}
    </div>
  );
}
