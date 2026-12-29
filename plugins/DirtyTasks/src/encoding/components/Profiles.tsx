import { React, ui } from "../../runtime";
import { actionSummary, newProfile } from "../domain/rules";
import { pickProfile, readProfile, saveProfile } from "../domain/profileFile";
import { ProfileEditor, type EncoderDetection } from "./ProfileEditor";
import type { Profile, Rule } from "../types";

export function Profiles(
  props: EncoderDetection & {
    profiles: Profile[];
    rules: Rule[];
    onAdd(profile: Profile, after?: Profile): void;
    onChange(profile: Profile): void;
    onRemove(id: string): void;
    onError(message: string): void;
  },
) {
  const [open, setOpen] = React.useState("");
  const add = (profile: Profile, after?: Profile) => {
    props.onAdd(profile, after);
    setOpen(profile.id);
  };
  const row = (profile: Profile) => {
    const used = props.rules.filter(rule => rule.profile === profile.id).length;
    const usage = used ? used + (used === 1 ? " rule" : " rules") : "not used";
    const toggle = () => setOpen(open === profile.id ? "" : profile.id);
    return (
      <div key={profile.id} className={"dirty-ui-row" + (open === profile.id ? " is-open" : "")}>
        <div className="dirty-ui-row-main">
          <button type="button" className="dirty-ui-row-summary" aria-expanded={open === profile.id} onClick={toggle}>
            <span className="dirty-ui-row-title">{profile.name}</span>
            <span className="dirty-ui-row-detail">{actionSummary(profile) + " · " + usage}</span>
          </button>
          <ui.ActionMenu
            ariaLabel={"Profile actions for " + profile.name}
            items={[
              { label: "Duplicate", onSelect: () => add(newProfile(profile, profile.name + " copy"), profile) },
              { label: "Export", onSelect: () => saveProfile(profile) },
              {
                label: used ? "Delete profile (" + usage + ")" : "Delete profile",
                tone: "danger",
                disabled: used > 0,
                onSelect: () => props.onRemove(profile.id),
              },
            ]}
          />
        </div>
        {open === profile.id && (
          <div className="dirty-ui-row-editor dirty-tasks-encoding-rows">
            <ProfileEditor
              profile={profile}
              capabilities={props.capabilities}
              onDetect={props.onDetect}
              onChange={props.onChange}
            />
          </div>
        )}
      </div>
    );
  };
  return (
    <details className="dirty-tasks-encoding-performance dirty-tasks-encoding-profiles">
      <summary>
        <span>Profiles</span>
        <span className="dirty-tasks-encoding-muted">{props.profiles.length}</span>
      </summary>
      <div className="dirty-ui-control-row">
        <span className="dirty-ui-spacer" />
        <ui.Button
          compact
          onClick={() =>
            pickProfile(text => {
              try {
                add(readProfile(text));
              } catch (failure) {
                props.onError((failure as Error).message);
              }
            })
          }
        >
          Import…
        </ui.Button>
        <ui.Button compact onClick={() => add(newProfile())}>
          Add profile
        </ui.Button>
      </div>
      <div className="dirty-ui-row-list">{props.profiles.map(row)}</div>
    </details>
  );
}
