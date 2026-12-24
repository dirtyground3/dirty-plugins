import { notify } from "./dialogs";
import { callPlugin, graphql } from "./graphql";

/**
 * On Linux and macOS the server program is a package of its own, so nobody downloads the others. The
 * hub's launcher names the package it lacks, or has too old, in parentheses. Then this page has Stash
 * install it from the source the hub came from and repeats the call, which never reached a program.
 */
const NEEDED = /\((program-dirtyPlugins-(?:linux|darwin)-(?:amd64|arm64))\)/;
const JOB_CHECK_MS = 1000;
// One attempt per page load: a refresh tries again.
let installation: Promise<void> | null = null;

function neededProgram(error: unknown) {
  return NEEDED.exec(error instanceof Error ? error.message : String(error))?.[1];
}

export async function withProgram<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const id = neededProgram(error);
    if (!id) throw error;
    installation ||= installProgram(id);
    await installation;
    return call();
  }
}

/** A read shows whether the launcher still lacks its program; any other failure is the caller's to report. */
function programNeeded() {
  return callPlugin("dirtyPlugins", { mode: "getSettings", pluginId: "dirtyPlugins" }).then(
    () => false,
    error => Boolean(neededProgram(error)),
  );
}

async function jobs() {
  return (await graphql<{ jobQueue: { id: string; description: string }[] | null }>("{jobQueue{id description}}"))
    .jobQueue;
}

async function jobFinished(id: string) {
  while ((await jobs())?.some(job => job.id === id))
    await new Promise(resolve => window.setTimeout(resolve, JOB_CHECK_MS));
}

async function installProgram(id: string) {
  const progress = notify(
    "DirtyPlugins is installing its program for this computer. If Stash is running a task, it waits for that first.",
    { duration: 24 * 60 * 60 * 1000 },
  );
  try {
    // An update, or another tab, may already be bringing it.
    const busy = (await jobs())?.filter(job => /packages\.\.\.$/.test(job.description)) || [];
    for (const job of busy) await jobFinished(job.id);
    if (busy.length && !(await programNeeded())) return;
    const { installedPackages } = await graphql<{ installedPackages: { package_id: string; sourceURL: string }[] }>(
      "{installedPackages(type:Plugin){package_id sourceURL}}",
    );
    const hub = installedPackages.find(item => item.package_id === "dirtyPlugins");
    if (!hub)
      throw new Error(
        "DirtyPlugins was installed by hand and lacks its program for this computer. Put the package " +
          id +
          " beside the dirtyPlugins folder and refresh this page.",
      );
    const { installPackages } = await graphql<{ installPackages: string }>(
      "mutation($packages:[PackageSpecInput!]!){installPackages(type:Plugin,packages:$packages)}",
      { packages: [{ id, sourceURL: hub.sourceURL }] },
    );
    await jobFinished(installPackages);
    // Stash logs a failed download but still finishes its job.
    if (await programNeeded())
      throw new Error("Stash could not install " + id + ". Its log has the reason. Refresh this page to try again.");
    notify("DirtyPlugins is ready.");
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error), "error");
    throw error;
  } finally {
    progress.remove();
  }
}
