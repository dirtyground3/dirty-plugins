import { SceneFilterPicker } from "../../SceneFilterPicker";
import { React, hub, ui } from "../../runtime";
import * as rules from "../domain/rules";
import { copy, bytes, filterSummary } from "../domain/rules";
import { field, hidden } from "./RuleField";
import type { ReactNode } from "react";
import type { Option, Profile, Rule, Sample } from "../types";
/** A rule says which scenes use which profile; how to encode belongs to the profile. */
export interface RuleRowProps {
  rule: Rule;
  profiles: Profile[];
  trigger?: ReactNode;
  index: number;
  capture: boolean;
  last: boolean;
  open: boolean;
  onToggle(): void;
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
  const profile = rules.findProfile(r.profile, props.profiles);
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
  let matches = sample && typeof sample === "object" ? sample.count : null;
  let scenes = typeof matches === "number" ? matches + (matches === 1 ? " scene" : " scenes") : "";
  let guess = profile && matches && sample && typeof sample === "object" ? rules.estimate(profile, sample) : null;
  let saving =
    guess && guess.saved > 0
      ? "≈ " + bytes(guess.saved) + (guess.total ? " (" + Math.round((100 * guess.saved) / guess.total) + "%)" : "")
      : "";
  // Only shown beside a saving, so an estimate exists.
  const estimated =
    (guess?.sourceMbps
      ? "Video about " + guess.sourceMbps.toFixed(1) + " → " + guess.targetMbps.toFixed(1) + " Mbps. "
      : "") +
    (guess && !guess.exact ? "Estimated from " + guess.sampled + " sample scenes. " : "") +
    (profile?.quality === "visual" ? "Measured per video during the run. " : "") +
    "Earlier rules may take some of these scenes; Preview gives the exact numbers.";
  let condition = r.condition || {};
  let choices = props.profiles.map((item): Option => [item.id, item.name]);
  if (!profile) choices.unshift(["", "Choose a profile"]);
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
          <span className="dirty-ui-row-title">{r.name}</span>
          <span className="dirty-ui-row-detail">
            {filterSummary(condition, props.capture)}
            {" → "}
            <span title={profile && rules.actionSummary(profile)}>{profile ? profile.name : "No profile"}</span>
            {saving && <span title={estimated}>{" · saves " + saving}</span>}
          </span>
        </button>
        {props.trigger}
        <ui.ActionMenu
          ariaLabel={"Actions for " + r.name}
          items={[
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
        <div className="dirty-ui-row-editor dirty-tasks-encoding-rows">
          {field(r.id + "-name", "Name", r.name, v => {
            change("name", v);
          })}
          <div className="dirty-tasks-encoding-row">
            <span className="dirty-tasks-encoding-row-label">
              Scenes
              <span className="dirty-tasks-encoding-muted">
                {filterSummary(condition, props.capture) + (scenes ? " · " + scenes : "")}
              </span>
            </span>
            <SceneFilterPicker condition={condition} onChange={v => change("condition", v)} />
          </div>
          {field(r.id + "-profile", "Profile", profile ? r.profile : "", v => change("profile", v), choices)}
        </div>
      )}
    </div>
  );
}
