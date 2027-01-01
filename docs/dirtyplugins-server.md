# The DirtyPlugins server program

Every server operation, task and hook of the plugins runs in one Go
program, `dirty-plugins-hub`, that DirtyPlugins ships or installs. Users install
DirtyPlugins and choose each other plugin individually. FFmpeg and ffprobe do
the media work. [AGENTS.md](../AGENTS.md#go-conventions) has the coding rules.

## Before the 1.2.0 release

Every package is at `1.2.0-rc`. Leave the user's Stash untouched until the
candidate is installed there.

1. Run the final packages on macOS and Linux with the `Go hub install check`
   workflow.
2. Repeat the upgrade rehearsal if stored data or packaging changes. It passed on
   Windows on 2026-12-22: Update all from the packages published on `main`, the
   same with an unreleased DirtyTasks build whose listener was running, and an
   update interrupted after two packages. Settings, grids, Rank verdicts, caption
   results, encoding history, schedules and approved previews survived, the
   listener exited, and requests from an old tab started nothing.
3. The user tries the plugins together and decides the two open cases below.
4. Follow [the release process](../README.md#releases). A changed workflow file
   means releasing by hand. The first upgrade must cover DirtyPlugins and every
   installed Dirty plugin, because packages before 1.2.0 use files the new hub
   no longer has. The release notes say so.

| Open case | What happens in 1.2.0 |
| --- | --- |
| Two tag names differ only by a rare letter that folds to several, such as `ŉ` or a Greek vowel with a subscript iota | `ᾳ` and `αι` are different names; they matched before. Upper and lower case still match, as do `ß` and `ss`, the Turkish `İ`, and joined letters such as `ﬁ`. |
| Encoding or backup settings hold a value of the wrong type, such as `1` for a switch or `"3"` for the number of backups | Saving them fails and changes nothing; some were converted before. The panel always sends typed values, and rule bitrates and dimensions may still be numeric text. A stored encoding section that cannot be read reports an error. A stored backup value of the wrong type uses its default. |

## Packaging and launch

- The hub's ZIP holds the Windows x64 `dirty-plugins-hub.exe` and a POSIX launcher
  `dirty-plugins-hub`. Linux and macOS on amd64 and arm64 each have a package of
  their own, `program-dirtyPlugins-<os>-<arch>`, installed beside the hub. Stash gives a
  download 10 seconds in total
  ([manager.go](https://github.com/stashapp/stash/blob/v0.32.0/internal/manager/manager.go#L162-L169)),
  and one ZIP with every program needed about 22 Mbit/s.
- Stash cannot pick a package by system. When its program is missing or older than
  the hub's `program-version`, the launcher refuses and names the package in
  parentheses. The page ([program.ts](../plugins/DirtyPlugins/src/program.ts)) has Stash
  install it from the hub's source, once per page load, and repeats the call. It
  waits for a package job already under way first. A newer program than the hub's
  runs.
- After a first install or the update to 1.2.2, tasks and hooks on Linux and macOS
  fail until a page has opened. Updating everything later covers both packages.
- The program packages have no manifest, so Stash does not list them as plugins. It
  sorts packages by ID; the `program-` prefix keeps them below the plugins. `version`
  is the last file of the ZIP, so the launcher never runs a half-written program.
- The hub's manifest runs `./dirty-plugins-hub`, the others
  `../dirtyPlugins/dirty-plugins-hub`. Stash joins that to the calling plugin's
  folder ([config.go](https://github.com/stashapp/stash/blob/v0.32.0/pkg/plugin/config.go#L280-L306)),
  so all packages must come from one source. Manual installs need sibling
  folders named by installed ID, including the exact spelling `dirtyPlugins`.
- Stash looks for the command in its own working directory and on its PATH
  before the plugin folder. The program and the launcher refuse to run from
  anywhere but their own folders, so a stray copy cannot shadow an update. An
  unrelated program with the same name would still run; only Stash can fix that.
- Windows cannot replace a running executable: an update during a call removes
  the hub until it is reinstalled. Settings survive and the page shows how to
  recover. Per-build file names would avoid it but tie every manifest to each
  hub release, and a command shim fails on paths containing `&`, `^` or `@`.
- ZIP entries carry Unix modes, which Stash keeps on install and update. Without
  `/bin/sh` or the launcher's execute bit, only Stash's `fork/exec` error appears.
- BusyBox, the shell of Stash's Docker image, answers `[ -x ]` from the mode bits and
  ignores access lists. When it says no, the launcher starts the program once without a
  request to find out, and restores the execute bit if the system refuses too.
- Stash's installer sets no macOS quarantine attribute. Files marked with it, as
  a browser download would be, still ran from a non-GUI process. A manual
  install from a desktop browser is unchecked.

## Calls and compatibility between packages

`server_connection.PluginDir` names the calling plugin and selects its handler
in [main.go](../native/dirtyplugins/cmd/dirty-plugins-hub/main.go).
`args.pluginId` only names whose settings are read. Each handler has a contract
version. `getAllSettings` returns them as `backendVersions`, and a call can state
the version it needs in `args.backendVersion`, which is checked before the
database opens. The page then says "Update DirtyPlugins". Ship hub support
before a manifest that depends on it: with no program there is no check at all.
Disabling the hub hides its UI, but Stash still lets an enabled sibling use the
installed program.

The hub reads each plugin's settings form from the folder beside its own that
carries the plugin's ID, which is where Stash installs it.

## Stored data

The database beside the hub's manifest stays at schema version 1, with every
table and key earlier versions wrote. Newer schemas are refused. Three hashes
over stored JSON must keep their exact text, because saved records are found by
them; `testdata` in `internal/tasks` holds real examples:

- the organization strategy hash of approved previews
- the encoding rule, completed-output and quality-search keys
- the identities of cached stash-box checks

Encoding rules therefore keep their stored JSON beside the typed fields. A rule
in settings names a profile; `resolve` merges the profile's recipe back into it,
so previews, runs and these keys see the same rule as before profiles. The
schema's profiles are only what settings without a `profiles` list start with.

## DirtyTasks automation

Stash offers no way to start plugin code at server startup, and a resident
process would need an autostart and lock the program during Windows updates. So
every trigger runs inside a normal Stash call:

| Trigger | How it runs |
| --- | --- |
| After Scan, After Identify | `Scene.Create.Post` and `Scene.Update.Post` hooks find their job in `jobQueue`, record the scene ID by job ID and start time, and the first one queues one DirtyTasks task. Stash runs one job at a time, so that task starts afterwards and handles those scenes. |
| Edits before a Scan | With an action after Scan, `Scene.Update.Post` hooks of other edits record the scene. The next Scan's task takes them too. A Scan without new or changed files calls no hook, so open pages report finished Scans with `afterScan`, which queues a task only when edited scenes wait. The source row stays after its task took the scenes, so a Scan never gets two. |
| Schedule | Every DirtyPlugins call compares the time with a stored next-due time: one database read, no Stash query. A due slot is claimed atomically and queued. Later than the grace period, it is offered as missed. |

The tag, primary file and caption updates of Dirty plugin jobs do not count as
edits. Generate and Auto Tag fire no hooks, so there is no trigger
for them. Pages start no timers.

## DirtyTasks encoding

`plan` builds a preview. `worker` prepares a batch of files, publishes one
validated output and queues a Scan of it. `finalize` attaches that output to its
scene and queues the next `worker`. `runFileAction` applies file actions.

- One goroutine owns the run journal, the progress record and Stash's progress
  lines. Each file has its own goroutine on a private copy of its operation. A
  shared budget limits processes, threads, encoders, probes and hashes; a process
  takes all its slots at once and never waits while holding one.
- Cancel and pause records are checked every quarter second and cancel one
  `context.Context` for every child process.
- Temporary names are journaled before a child starts, and the published name
  before publication (exclusive rename on Windows, hard link on Unix). A run whose
  Stash task disappeared stays `queued` or `running`; Pause and Cancel check the
  queue before cleaning it up.
- One file reservation keeps encoding and organization apart. An output waiting
  to be attached keeps it until recovery reattaches it.

## Child processes

Stash kills the program on Stop. Extraction and captions therefore run in a
worker that watches a pipe and stops FFmpeg when the hub dies. Windows children
join a job object that ends them with the hub, Linux uses a parent-death signal.
On macOS a forced end of the hub can leave an encode running until it finishes;
recovery then discards its unfinished output.

## Checks

```powershell
npm test
python -B tests/go_hub_install_probe.py --binary <stash-executable>
python -B tests/go_hub_install_probe.py --docker linux/amd64 --user 65534:65534
```

[tests/README.md](../tests/README.md) lists each plugin's Stash fixture. For the
extractor and captions, still open on real systems: Linux arm64, and captions on
macOS.
