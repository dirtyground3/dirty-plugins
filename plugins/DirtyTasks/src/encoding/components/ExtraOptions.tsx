import { React, runTask, ui } from "../../runtime";
import { filtersProblem, optionsProblem } from "../domain/extras";
import { profileError } from "../domain/rules";
import type { Profile, ProfileCheck } from "../types";

/** FFmpeg text for what the other controls do not cover, tested with FFmpeg after each change. */
export function ExtraOptions(props: {
  id: string;
  profile: Profile;
  onChange(values: Partial<Profile>): void;
  /** Lets a closed Advanced section say that something here needs attention. */
  onRefused(refused: boolean): void;
}) {
  const { id, profile, onChange } = props;
  const [open, setOpen] = React.useState(false);
  const [check, setCheck] = React.useState<ProfileCheck | null>(null);
  // Renaming the profile must not test it again.
  const recipe = { ...profile, name: "Profile" };
  const used = Boolean(profile.options?.trim() || profile.filters?.trim());
  const auto = profile.encoder === "auto";
  // Only a complete profile can be tested.
  const tested = (open || used) && !profileError(recipe) ? JSON.stringify(recipe) : "";
  React.useEffect(() => {
    setCheck(null);
    if (!tested) return;
    let current = true;
    const timer = setTimeout(() => {
      runTask<ProfileCheck>("encoding", "checkProfile", { profile: JSON.parse(tested) })
        .catch((failure: Error) => ({ problem: failure.message }))
        .then(result => {
          if (current) setCheck(result);
        });
    }, 600);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [tested]);
  const text = (key: "options" | "filters", label: string, placeholder: string, help: string, error: string) => (
    <ui.Field id={id + "-" + key} label={label} error={error}>
      <input
        type="text"
        className="form-control"
        spellCheck={false}
        autoComplete="off"
        placeholder={placeholder}
        title={help}
        value={profile[key] || ""}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => onChange({ [key]: event.target.value || undefined })}
        onBlur={(event: React.FocusEvent<HTMLInputElement>) => {
          // Spaces around the text would make the same settings look different.
          const value = event.target.value;
          if (value !== value.trim()) onChange({ [key]: value.trim() || undefined });
        }}
      />
    </ui.Field>
  );
  const optionsError =
    optionsProblem(profile.options) ||
    (auto && profile.options?.trim() ? "Choose CPU or a GPU under Encoder: each has its own options" : "");
  const filtersError = filtersProblem(profile.filters);
  const refused = Boolean(optionsError || filtersError || (used && check?.problem));
  React.useEffect(() => {
    props.onRefused(refused);
    return () => props.onRefused(false);
  }, [refused]);
  return (
    <>
      {text(
        "options",
        "Extra FFmpeg options (optional)",
        "Example: -bf 4 -tune film",
        "Encoder options as name and value pairs. They need a chosen encoder, not Auto.",
        optionsError,
      )}
      {text(
        "filters",
        "Extra video filters (optional)",
        "Example: hqdn3d=1.5,unsharp",
        "Separated by commas and applied in this order, before resizing.",
        filtersError,
      )}
      {used && tested && (
        <p role="status" className={check?.problem ? "dirty-tasks-encoding-danger" : "dirty-tasks-encoding-muted"}>
          {!check
            ? "Testing with FFmpeg…"
            : check.problem
              ? "FFmpeg refuses this: " + check.problem + "."
              : "FFmpeg accepts this with " + check.encoder + "."}
        </p>
      )}
      <details
        className="dirty-tasks-encoding-more"
        onToggle={(event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open)}
      >
        <summary>Show full command</summary>
        <p className="dirty-tasks-encoding-muted">Example for a 4K, 60 fps video</p>
        <pre className="dirty-tasks-encoding-command">
          {!tested
            ? "Fix the profile to see its command."
            : check
              ? check.command || "Not available: " + check.problem
              : "Loading…"}
        </pre>
      </details>
    </>
  );
}
