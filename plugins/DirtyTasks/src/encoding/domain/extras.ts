import { constants } from "@generated/dirtyTasks.settings";
import type { Recipe } from "../types";

const extras = constants.encoding.extras;
const owned: Record<string, string | undefined> = extras.owned;
const listed = (names: string, name: string) => names.split(" ").includes(name);

function nameProblem(names: string, name: string, shown: string): string {
  const control = owned[name];
  if (control) return "“" + shown + "” is set by " + control;
  return listed(names, name) ? "" : "“" + shown + "” is not available here";
}

/** Splits text at spaces outside quotation marks; null when one stays open. */
function words(text: string): string[] | null {
  const found: string[] = text.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+|["']/g) || [];
  if (found.includes('"') || found.includes("'")) return null;
  return found.map(word => word.replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single));
}

/** The server checks the same lists again: an option that is not listed might read or write a file. */
export function optionsProblem(text = ""): string {
  if (text.length > extras.maxLength) return "Extra FFmpeg options are too long";
  const found = words(text);
  if (!found) return "Close the quotation mark";
  for (let i = 0; i < found.length; i += 2) {
    const name = /^-([A-Za-z0-9][A-Za-z0-9_-]*?)(?::v(?::0)?)?$/.exec(found[i])?.[1];
    if (!name) return "“" + found[i] + "” is not an option; write a name and a value, such as -bf 4";
    const problem = nameProblem(extras.options, name, "-" + name);
    if (problem) return problem;
    const value = found[i + 1];
    if (!value || /^-[A-Za-z]/.test(value)) return "“-" + name + "” needs a value";
    if (!name.startsWith("x26")) continue;
    for (const part of value.split(":")) {
      const key = part.split("=")[0];
      const wrong = nameProblem(extras.params, key.replace(/_/g, "-").replace(/^no-/, ""), key);
      if (wrong) return "-" + name + ": " + wrong;
    }
  }
  return "";
}

export function filtersProblem(text = ""): string {
  if (text.length > extras.maxLength) return "Extra video filters are too long";
  if (!text.trim()) return "";
  for (const part of text.split(",").map(item => item.trim())) {
    const name = /^([a-z0-9]+)(=[A-Za-z0-9_=:.+*/()| -]*)?$/.exec(part)?.[1];
    if (!name) return "“" + part + "” is not a filter; write filters such as hqdn3d=1.5, separated by commas";
    const problem = nameProblem(extras.filters, name, name);
    if (problem) return problem;
  }
  return "";
}

export function extrasProblem(recipe: Pick<Recipe, "options" | "filters" | "encoder">): string {
  return (
    optionsProblem(recipe.options) ||
    // Each encoder has its own options, so they cannot follow an automatic choice.
    (recipe.options?.trim() && recipe.encoder === "auto"
      ? "Choose an encoder instead of Auto for the extra FFmpeg options"
      : "") ||
    filtersProblem(recipe.filters)
  );
}
