import type { Profile } from "../types";
import { CODECS, fitRecipe, newProfile, profileError } from "./rules";

// Not "replace": a shared profile must not delete files.
const FIELDS = [
  "action",
  "audio",
  "level",
  "check",
  "skipChecks",
  "direct",
  "width",
  "height",
  "quality",
  "crf",
  "vmaf",
  "mbps",
  "speed",
  "fps",
  "bits",
  "options",
  "filters",
  "codec",
  "encoder",
  "format",
] as const;
const ENCODERS = ["auto", "cpu", "nvenc", "qsv", "amf"];
const UNREADABLE = "This file is not a DirtyTasks encoding profile.";

export function profileFileName(profile: Profile): string {
  return (
    (profile.name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "profile") + ".encoding-profile.json"
  );
}

export function profileText(profile: Profile): string {
  const recipe = Object.fromEntries(FIELDS.filter(key => key in profile).map(key => [key, profile[key]]));
  return JSON.stringify({ dirtyTasksEncodingProfile: 1, name: profile.name, ...recipe }, null, 2) + "\n";
}

/** Reads an exported profile as a new one. Throws a message for the user when it is not usable. */
export function readProfile(text: string): Profile {
  let file: Record<string, unknown>;
  try {
    file = JSON.parse(text);
  } catch {
    throw Error(UNREADABLE);
  }
  if (file?.dirtyTasksEncodingProfile !== 1 || typeof file.name !== "string") throw Error(UNREADABLE);
  const { audio: _audio, bits: _bits, ...base } = newProfile(undefined, file.name);
  const recipe = Object.fromEntries(FIELDS.filter(key => key in file).map(key => [key, file[key]]));
  const profile = fitRecipe({ ...base, ...recipe } as Profile);
  if (!(profile.codec in CODECS) || !ENCODERS.includes(profile.encoder) || !["keep", "allow"].includes(profile.format))
    throw Error("This profile uses a codec, encoder or container that this version does not support.");
  const error = profileError(profile);
  if (error) throw Error(error);
  return profile;
}

export function saveProfile(profile: Profile) {
  const url = URL.createObjectURL(new Blob([profileText(profile)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = profileFileName(profile);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickProfile(onRead: (text: string) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = () => {
    void input.files?.[0]?.text().then(onRead);
  };
  input.click();
}
