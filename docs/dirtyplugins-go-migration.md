# Migrate all seven DirtyPlugins backends to Go

**Goal.** Users install DirtyPlugins and choose each additional plugin
individually. Release all seven packages together with one Go executable in
DirtyPlugins. Users need neither a Python nor a Go installation. Keep the
existing TypeScript UI, Stash plugin IDs, tasks, hooks, settings and database.
Media operations still use FFmpeg and ffprobe.

**Next milestone on `go-hub-macos-check`.** All seven backends run in Go.
Switch the production manifests and package staging to the Go executable
together, then run the seven-package upgrade rehearsal.
Publish only after all seven are ready. Leave the user's Stash untouched
during development.

**Development reference.** Use the old Python implementation to understand
user workflows and existing data. Write idiomatic Go. Use typed values for
domain logic and handle variable JSON at the Stash and storage boundaries.
Preserve settings, approvals and public behavior. Document intended differences
for user validation before adopting them. Test Go directly on isolated data.
Use captured fixtures where an existing data format matters. Python can run
development tooling but stays out of release builds and installed packages.
Skip mixed-runtime support, cross-language concurrency tests and a downgrade path.

| Work | Evidence as of 2026-12-21 |
| --- | --- |
| Steps 1–3, prototype and Go hub | The installation prototype ran on five targets. Go implements all four hub operations. Windows passed Go and npm tests, six paired contract tests and 25 install checks with per-build names. |
| Step 4, shared executable | Fixed-name routing, version checks, recovery notices, concurrent Go writes and interrupted-writer backup tests implemented. A separate sibling probe passed on Windows x64 and Linux x64 and arm64. The new macOS checks await CI. |
| Steps 5–7, migration and release | The hub serves DirtyStats capacity and DirtyMultiscreen persistence in both Python and Go. Go implements DirtyTasks settings, backups, organization, scene tag and performer updates, encoding and recovery. Disposable Stash v0.32.0 on Windows x64, Linux x64, macOS arm64 and macOS amd64 runs DirtyTasks encoding without Python, including Scan and Identify automation scoped to changed scenes, pause/resume and forced hub termination recovery. DirtyRank passes Python parity checks and its Python-free Stash fixture on Windows x64 and Linux x64. DirtyFileExtractor passes its Python-free fixture on Windows x64, Linux x64, macOS arm64 and macOS amd64. DirtyCaptions passes its Python-free fixture on Windows x64 and Linux x64. Production packaging remains. |

## Decisions for the shared executable

- Only **DirtyPlugins** ships native code. Its universal ZIP contains the
  Windows x64 `dirty-plugins-hub.exe`, an LF POSIX launcher
  `dirty-plugins-hub` and four binaries under `bin/` for Linux and macOS
  on amd64 and arm64. No runtime downloads, platform selection or Python
  fallback. Retain one process per Stash request. No plugin keeps a
  process running: Stash can always replace the hub's executable once its
  calls end.
- Each plugin keeps its own package, manifest and enable switch. Use
  `./dirty-plugins-hub` in the hub and `../dirtyPlugins/dirty-plugins-hub`
  in the four other manifests with Stash tasks, hooks or a dedicated handler,
  with no arguments. DirtyStats and DirtyMultiscreen call the hub directly.
  Install from one source.
  Manual installs must use sibling directories named by installed ID,
  including the exact spelling `dirtyPlugins`. Stage tests with that layout.
- Keep the shared database beside the **hub** manifest. Use
  `server_connection.PluginDir` to identify the calling plugin. Its ID
  selects a handler before mode dispatch. A request's `args.pluginId` can
  name the settings owner and must never select the handler.
- On Windows, accept that Stash can fail to replace a running executable.
  After callers exit, reinstall DirtyPlugins from the same source. The
  settings database survived this test. Make recovery visible and test it
  with the real ZIP. Per-build filenames would couple every manifest to
  each hub release. A Windows command shim failed on paths containing
  `&`, `^` or `@`. Avoid links, extra copies and stale-executable cleanup.

## 1. Prove installation on disposable Stash — prototype complete

[Installation results](#installation-results-on-stash-v0320) record what
ran on each platform and the limits of the prototype. The final archives
must repeat these checks with the fixed name, sibling callers and real
operations. Stash's [raw plugin interface](https://docs.stashapp.cc/in-app-manual/plugins/externalplugins/)
uses one [ZIP per entry](https://github.com/stashapp/stash/blob/v0.32.0/pkg/pkg/pkg.go#L70-L95).
Recheck [command resolution](https://github.com/stashapp/stash/blob/v0.32.0/pkg/plugin/config.go#L280-L306)
when changing supported Stash versions.

## 2. Keep the hub contract — baseline captured

[`tests/test_dirty_plugins_contract.py`](../tests/test_dirty_plugins_contract.py)
passes against the staged Python entry point. Empty or false-valued `args`
behave like an empty object. Other non-objects fail. A false-valued `mode`
selects the default, and other values become strings. Only the boolean
`false` skips definition discovery. Revision checks accept integer strings,
booleans and numbers truncated toward zero. The test compares decoded JSON,
table structure and rows, accounting for generated timestamps, backup names
and parser-specific syntax diagnostics. Set `DIRTY_GO_HUB` to run both backends.

Use the legacy checkout as the reference for JSON requests and expected
results. The current test harness gives each backend an independent copy
of a synthetic database. Compare decoded responses, exit codes and
database effects. Normalize only generated paths,
timestamps and other deliberately variable values.

| Operation | Behavior to preserve |
| --- | --- |
| `getAllSettings` | Default operation. Return one snapshot of `settings`, `pluginRevisions` and the maximum `revision`. Unless `definitions` is exactly false, include `settingsDefinitions`. When false, skip discovery entirely. |
| `getSettings` | Validate the managed plugin ID. Read settings and revision in one transaction, including empty settings at revision zero for a new plugin. |
| `setSettings` | Validate the settings object and optional `expectedRevision`. Replace the complete settings object atomically, increment once and return the plugin ID, revision and settings. Preserve conflict messages and leave stale writes unapplied. |
| `backupDatabase` | Return the path of a new, consistent SQLite backup. Never overwrite an existing file or leave a partial backup on failure. |

Preserve the raw protocol from `dirty_plugins_protocol.py` in the legacy checkout.
Read one request from stdin. Write one JSON envelope to stdout with a JSON
string in `output` on success or an `error` string on failure. Preserve exit
codes 0 and 1 and send diagnostics to stderr. Keep credentials and settings
out of logs. Cover malformed requests, unknown modes and IDs, nulls, empty
objects and arrays, Unicode and integers above 2⁵³. Each backend decodes its
arguments into one Go type before it opens the database. A value of another type
fails with "Invalid plugin arguments: … has the wrong type". Python converted
some of them, such as the revision `"1"`; the browser always sends typed values.
Check empty lists against `[]` and preserve literal `&<>`, paths and regexes
in decoded strings. Compare embedded JSON text byte for byte where the
plugin stores it verbatim.

## 3. Preserve the hub's behavior and stored data — four operations implemented

- Keep the command in `native/dirtyplugins/` thin. The module separates
  protocol, settings, definition discovery and SQLite access.
- Generate IDs and shared constants from the authored schemas for Go and
  TypeScript. Preserve the browser API and UI dependencies.
- Match the legacy `dirty_plugins_definitions.py` discovery rules.
  Use the supplied Stash connection and authentication to request
  `pluginsPath` with the existing five-second timeout and parent-directory
  fallback. Handle nested installs. Ignore duplicate manifests, malformed
  definitions, ID mismatches and paths escaping the package. Keep the UI's
  legacy definition fallback for independently updated plugins.

### Read existing data in place

Port settings writes that participate in larger plugin transactions on the
same connection. A failed operation must leave no partial writes.

Use the legacy `dirty_plugins_storage.py` as the schema reference. Resolve
the database beside the installed hub manifest, even when the binary lives
under `bin/`. Honor
`DIRTY_PLUGINS_DATABASE_PATH`. Keep schema version 1 and its initialization
rules, reject newer schemas and preserve all plugin-owned tables and metadata.
There is no data import, schema conversion or second settings store.

The prototype uses [modernc.org/sqlite](https://pkg.go.dev/modernc.org/sqlite).
Before release, verify target builds, licensing, binary size, Go writer
locking and [online backup](https://www.sqlite.org/backup.html).
Pin the chosen toolchain and dependencies and inventory their licenses.

Match WAL initialization, foreign keys, the five-second busy timeout and
`synchronous=NORMAL`. Apply connection settings on every connection. Keep
each snapshot or write on one connection. Use `BEGIN IMMEDIATE` for the
revision check, full replacement and revision increment together. Retain
the `dirtyPlugins.settings` namespace and `plugin-revision:<id>` keys.
Use SQLite's backup API so committed WAL changes are included.

## 4. Shared executable and data safety

The production command now accepts the seven installed caller IDs.
`dirtyPlugins` and the in-progress `dirtyTasks` port have registered handlers. Add each port to `backends`
in [main.go](../native/dirtyplugins/cmd/dirty-plugins-hub/main.go) with its
contract version, default mode and handler. The handler receives the hub
root. The request keeps the original caller directory. Go includes
`backendVersions` in `getAllSettings`. A browser operation can specify a
minimum `args.backendVersion` to check before calling. The executable also
checks it before opening storage.

The disposable installer test uses a probe-only `dirtyRank` manifest to
verify routing and replacement. It also installs the staged DirtyStats and
DirtyMultiscreen manifests and tests their real hub operations. An earlier
five-target probe measured 22.2 MiB zipped and 52.0 MiB installed. On Windows,
reinstalling after a busy update kept
the latest setting, revision and sibling package. Disabling the hub hides
its UI and blocks its own calls. Stash still lets an independently enabled
sibling launch the installed file. The recovery notice concerns the UI.

### Route calls and report failures

1. Change the [Go command](../native/dirtyplugins/cmd/dirty-plugins-hub/main.go),
   [launcher](../native/dirtyplugins/launcher/dirty-plugins-hub), contract
   fixtures and install probe together. The shell locates its own directory
   and uses `exec` without consuming stdin. In Go, derive the expected hub
   from the caller directory and validate the actual executable's directory
   against it (`bin/` on Unix) before opening storage. Reject absent, unknown
   or misplaced callers. Preserve directory identity checks across symlinks,
   relative paths and case-insensitive volumes. Test nested source roots,
   spaces, Unicode, wrong working directories and lookalikes. Stash can
   still run an unrelated program with the same relative name before our
   checks run. Document that host limitation.
2. Use the installed IDs `dirtyPlugins`, `dirtyStats`, `multiscreen`,
   `dirtyRank`, `extractScenes`, `dirtyCaptions` and `dirtyTasks`. Keep
   plugin-specific defaults, validation, quiet modes, progress, exit policy
   and public errors. Exercise actual task and hook payloads as well as
   browser calls. Preserve the existing shared GraphQL client in the UI.
3. Handle independent updates in both directions. Have the hub advertise
   supported backend operations or contract versions through its existing
   settings response. A newer client that needs unavailable support should
   say “Update DirtyPlugins” before submitting work. Test an older Go hub,
   a newer hub with older Go clients and a stale browser tab. Keep existing
   modes working for released Go clients.
   Validate unsupported requests in the executable too, since server tasks
   and hooks bypass the browser. Ship hub support before activating a
   dependent manifest. A missing executable prevents even a server-side
   check, so document the hub-first update order.
4. If the hub UI is absent, use a small shared entry check that works
   without it. Show one notice across the page, including how to enable
   or reinstall DirtyPlugins after tasks finish. Test disabled, missing
   and failed-update states. If the UI is present but launch fails, name
   the expected file and suggest permissions or antivirus checks. Move
   [launch error handling](../plugins/DirtyPlugins/src/transport.ts) to the
   shared operation path so it covers sibling calls and fixed names. Keep
   private paths out of messages. Check an already-open tab as well as a
   fresh page.

### Check the existing database and concurrent Go calls

Adapt the [contract](../tests/test_dirty_plugins_contract.py),
[storage](../tests/test_dirty_plugins_storage.py) and
[Stash](../tests/test_dirty_plugins_stash_integration.py) tests to Go.
Replace [staged Python import checks](../tests/test_staged_backends.py)
with tests that execute the packaged commands. Use disposable data.

| Exercise | Required result |
| --- | --- |
| First Go launch against a populated legacy database | Verify revisions, settings, grids, Rank verdicts, caption fingerprints, Tasks schedules and journals. Save and reopen in Go. No schema reset or data import. |
| Concurrent Go processes with one expected revision | Exactly one succeeds. The other reports a conflict. Readers always see settings and revision from the same commit. |
| Kill a writer inside a transaction, reopen in Go and take a live backup during WAL activity | Integrity checks pass. Only committed changes survive. Verify plugin-owned tables, metadata and backup contents, including committed WAL data. |
| Python absent from Stash's environment | Load the settings page, run all four operations and verify discovery and writes through real Stash. |

Before switching the remaining server packages, run these checks and record the
compressed and installed sizes of the five-target hub. Reuse the Go
[write transactions](../native/dirtyplugins/internal/storage/database.go)
and [online backup](../native/dirtyplugins/internal/storage/backup.go).
On both macOS architectures, run a sibling test manifest through the
launcher from a real Stash install, including a symlinked root such as
`/var` resolving to `/private/var`. Report quarantine behavior separately.

## 5. Port each plugin using the legacy test fixtures

For each row, capture requests and expected effects before changing its
manifest. Run Go against a fresh copy of the input fixtures.
Compare decoded results, errors, database and filesystem changes, GraphQL
writes and cancellation behavior. Use the existing `tests/test_*_stash_integration.py`
fixtures with synthetic media. Keep each switch in test staging until its
checks pass. Generate shared constants from the authored schemas and keep
browser previews consistent with server validation.

| Order and installed ID | What must pass before moving on |
| --- | --- |
| 1. DirtyTasks (`dirtyTasks`) | Preserve explicit organization preview and approval, recovery journals, reservations, encoding, backups, tag updates and scheduling. Replace the listener with hook triggers and the per-call schedule check. Verify child containment, interruption and recovery on disposable files. |
| 2. DirtyStats (`dirtyStats`) | Calls `capacity` on DirtyPlugins. Verify source ordering, partial errors and total bytes, including aliases, mounts and Windows shares. Check the dashboard and Growth page. |
| 3. DirtyMultiscreen (`multiscreen`) | Calls DirtyPlugins for grid sizes, saved grids, autosaves and layouts. Reopen the existing SQLite rows and retain exact JSON text, byte limits, retention, quiet autosaves and private errors. |
| 4. DirtyRank (`dirtyRank`) | Compare deterministic rating and battle-fit fixtures, verdicts, pool updates, revisions and conflict handling. Check consistency with TypeScript calculations and large libraries. |
| 5. DirtyFileExtractor (`extractScenes`) | Verify marker selection, clip boundaries, filenames, collisions, progress and errors. Stop a real Stash job and check that FFmpeg exits and partial output is handled safely. |
| 6. DirtyCaptions (`dirtyCaptions`) | Keep subtitle data in memory. Preserve timeouts, file-ID fingerprints, unchanged-file skips, forced reprobes, leases, unknown results, hook-loop protection, Scan deduplication and partial writes to owned fields. Check playback and filters. |

**First milestone acceptance.** Install the hub, then add DirtyTasks independently.
With Python unavailable and no browser open, run a Scan and an Identify and
check that each queues one DirtyTasks job that processes exactly the changed
scenes. Update each package separately, disable DirtyTasks and restart
Stash. Check that the hub still works, then enable DirtyTasks and verify a
single execution per scheduled slot.
Add the remaining plugins to the Go test installation as each port is ready.

**Media process checks.** For Extractor, Captions and Tasks, test both a
normal stop and forced termination of the Go parent during FFmpeg or
ffprobe work. Check for surviving children and incomplete files on each
OS. Retain Windows kill-on-close job containment. Verify Unix behavior
directly because killing the parent alone can leave a child running.

### DirtyTasks automation without a background process

**Decided 2026-12-19.** DirtyTasks runs no background process and has no
Browser mode or listener setting. Stash v0.32.0 offers no way to start
plugin code at server startup: its hooks are entity events only
([hooks.go](https://github.com/stashapp/stash/blob/v0.32.0/pkg/plugin/hook/hooks.go)),
and tasks and operations run only when called. A resident process would
need an operating-system autostart after every reboot or container restart
and would keep the hub's executable locked during Windows updates. Instead,
every trigger runs on the server inside a normal Stash call:

| Trigger | How it runs |
| --- | --- |
| Manual | Unchanged. |
| After Scan | Scene hooks during a Scan queue one DirtyTasks job for the changed scenes. |
| After Identify | Replaces After Generate. Scene hooks during an Identify queue one DirtyTasks job for the scenes it changed. |
| Schedule | Best effort: checked on every DirtyPlugins call. A slot more than the grace period late is offered as missed, as today. |

**Hook triggers.** Register `Scene.Create.Post` and `Scene.Update.Post`
in the DirtyTasks manifest. A Scan fires them for each new or changed
scene ([scan.go](https://github.com/stashapp/stash/blob/v0.32.0/pkg/scene/scan.go#L123)),
and an Identify fires `Scene.Update.Post` for each scene whose metadata
changed ([identify.go](https://github.com/stashapp/stash/blob/v0.32.0/internal/identify/identify.go#L330-L334)).
An Identify covers the whole library, chosen paths or selected scenes, but
only scenes; performers fire no hooks. Generate and Auto Tag fire none,
so After Generate is removed.

1. A hook finds its source from the running job in `jobQueue`:
   `Scanning…` or `Identifying…`. Ignore hooks with no such job (manual
   edits) and hooks fired by DirtyTasks' own jobs (loop protection).
2. Record the scene ID for that source job, keyed by job ID and start
   time. The first hook of a job also queues one DirtyTasks task with
   `runPluginTask`. Stash runs one job at a time
   ([manager.go](https://github.com/stashapp/stash/blob/v0.32.0/pkg/job/manager.go#L130-L160)),
   so the task starts after the Scan or Identify finishes. It processes
   exactly the recorded scenes, then clears them.
3. Keep each hook call cheap. A large Scan runs the hub once per changed
   scene: one `jobQueue` query and one insert, nothing else after the
   first. A Scan or Identify that changes nothing fires no hook and queues
   nothing.

**Schedules, best effort.** Every DirtyPlugins call, from any plugin's
operations or hooks, compares the current time with a stored next-due
time and stops there in the common case: one database read, no Stash
query. Only a due slot claims it atomically, with the existing per-slot
claims, and queues the DirtyTasks task. A slot runs on time when Stash is
in use around it. Otherwise it runs within the grace period at the next
activity, or later appears as missed for the user to run or skip. Pages
start no timers of their own. Requires DirtyTasks installed and enabled.

**Saved settings (done).** Python, TypeScript and Go ignore
`execution.listener` and read a saved `generate` trigger as `manual`,
after a read-only check of a copy of real data. The DirtyTasks 1.0.17
release note says so. The listener status, Restart listener, the Settings
tab, the Python label, the Docker startup helper and their README sections
are gone, and the browser no longer listens for job completions.

**Code removed (done).** The detached worker and job subscription from
commit `8ff6c4e`, the `hubprobe` listener probe, the listener checks and
their `tests/README.md` paragraph, the `coder/websocket` dependency and
its license file, and the Python listener, subscription and startup
helper. `internal/stash/connection.go` (local endpoint, no proxies or
redirects) and `internal/storage/metadata.go` remain for the hook and
schedule calls. The public DirtyTasks manifest still runs Python and
declares no hooks, so until it switches to Go this branch has no
automatic Scan or Identify triggers outside the test build.

**Windows updates.** With no resident process, a hub update can only meet
a call in progress, which the existing busy-update recovery covers.
Stash serializes jobs, so no hook from a Scan or Identify runs during a
package job. A manual edit or page load during an update can still meet
it; test that case and keep the reinstall recovery.

### DirtyTasks settings and file tasks

DirtyTasks owns organization, encoding, tags, performer updates and backup.
The browser registers one panel and sends every job to `dirtyTasks`. Go
uses the same section revisions and transactions for organization, encoding,
execution and backup. The execution section owns each rule's trigger.
The existing import notice, reviewed plans, tag checks and encoding journals
keep their storage keys. Names of retired plugins remain in upgrade handling.

The paired tests cover rule validation, trigger projection, independent
section saves, stale writes and the import notice on an already migrated
database. They also compare organization previews, approvals, moves and
recovery on disposable files. An upgrade test executes a saved preview from a
database snapshot, including a destination override and the original file
identities.

#### DirtyTasks behavior to validate

These are observable differences in the Go development build. The trigger
changes were decided earlier and are documented above. The user accepted
every other case in this table on 2026-12-20. Add new cases as pending until the
user validates them.

| Case | What to expect |
| --- | --- |
| A rule matches several scenes | The example scene can differ because Go shuffles candidates differently. The same rules still select the files and determine the counts. |
| A Windows preview contains an older, shortened volume ID | If the full ID differs, the file counts as unreviewed and stays in place. Generate a fresh preview to confirm it. |
| A destination folder is redirected while an earlier file moves | Go rejects the affected move even if the new folder is inside the same source. Other independent moves can finish. |
| A Windows folder has the read-only attribute | Go checks permission to add a file or create a subfolder as needed. The attribute alone does not block the preview. |
| Organization settings hold a value of the wrong type, such as `"yes"` for a switch or `"120"` for the filename length | Saving, previewing or reading them fails with "Check the organization setting …". Python converted such values or used the default. The panel always sends typed values. Missing and null values still take their defaults, and a decimal length is truncated as the panel does. An invalid section disables only the organization actions; backups and encoding keep their schedules. |
| A rule is `null`, or a folder rule has no `hierarchyLevels` | Saving fails, as in Python. An empty list still moves files into the source folder. |
| An organization section saved by DirtyTasks 1.0.16 (`hierarchyLevels`, `renamePattern`, `moveRequireStashId`, `renameRequireStashId` without rules) | Go reads it as one folder rule and one filename rule. The folder levels, pattern, Stash ID requirement and approved strategy stay. If only empty approvals were saved, the panel starts from the fresh installation defaults, as in Python. |
| A scene title, studio or tag has only U+001C to U+001F around it | Go trims Unicode spaces only, so those characters stay until folder and file sanitizing removes them. |
| The panel reads a fresh installation's organization settings | Go returns every setting with its default. Python returned only the default rules and the trigger. |
| A preview returns the normalized draft | It omits `automationMode`. The panel already keeps its own trigger. |
| A stash-box performer has an alias or URL that is not a string | The performer fails with "The source returned an invalid performer." Python's message named the alias or URL. Nothing is written either way. |
| Two tag names differ only by a rare letter that folds to several, such as `ŉ` or a Greek vowel with a subscript iota | Pending your validation. Go treats `ᾳ` and `αι` as different names; Python matched them. Upper and lower case still match, as do `ß` and `ss`, the Turkish `İ`, and joined letters such as `ﬁ`. |
| Encoding or backup settings hold a value of the wrong type, such as `1` for a switch or `"3"` for the number of backups | Pending your validation. Saving them fails and changes nothing. Python converted some of these values. The panel always sends typed values, and rule bitrates and dimensions may still be numeric text. A stored encoding section that cannot be read reports an error. A stored backup value of the wrong type uses its default. |

The redirected-folder and read-only cases are safety checks. The redirected-folder check also
applies to automatic runs. The tests use temporary directories and files.

### DirtyTasks encoding design

Encoding keeps the Python backend's task sequence. Preview planning runs as `plan`. A run runs
as `worker`: it prepares a batch of files, publishes one validated output and
queues a Stash Scan of it. The following `finalize` task attaches that output
to its scene and queues the next `worker`. File actions run as `runFileAction`.
The panel's operations and the fields of their results stay as they are.

**Stored data.** Go reads and writes the existing
`dirty_tasks_encoding_records` table with the same record kinds, field names
and revision checks: previews, runs, progress, cancel and pause requests, the
active-run claim, triggers, and the completed, generated and quality-search
records. The completed and quality-search keys are SHA-256 hashes of sorted
ASCII JSON. Generated outputs keep their Stash file IDs as keys. Go reads all
three in place. On 2026-12-20 the live database
held 5 finished runs, 13 previews, 55 completed and 55 generated outputs, and
20 quality measurements. Runs, previews and operations become Go structs.
Rules keep their stored JSON as well, because their hashes cover every field,
including fields Go does not use.

**Concurrency and cancellation.** One coordinator goroutine owns the run
journal and is the only writer of Stash progress lines and the progress
record. Each file in a batch is prepared in its own goroutine on a private
copy of its operation, as in Python. A shared budget limits concurrent
processes, CPU threads, hardware encoders, probes, hashes and validations; a
process takes all its slots at once and never waits while holding one. The
stop monitor checks the cancel and pause records every quarter second and
cancels a `context.Context` that every file goroutine and child process
uses.

**Child processes.** FFmpeg and ffprobe start through one helper. On
cancellation Windows terminates the child. Linux and macOS send SIGTERM and
give the child five seconds to exit. Children run at the configured priority.
On Windows they launch without a console window and join a job object that
kills them when the hub exits, including forced termination. Linux uses a
parent-death signal. On macOS a forced parent termination can leave a child
running until the encode finishes. Recovery discards unfinished outputs.

**Journal and recovery.** Temporary output names are journaled before any
child starts. Publication uses an exclusive rename on Windows and a hard link
on Unix, and the published name is journaled first. A run whose Stash task
disappeared stays `queued` or `running`. Pause and Cancel check the Stash queue
before cleaning it up. Organization also checks the queue and can park a
stranded run when it needs the file reservation. An output awaiting attachment
keeps the reservation until recovery rescans and reattaches it. The shared file reservation keeps encoding and
organization apart, and waiting automatic runs of either kind start when the
other finishes.

**Verification.** Go tests cover Python-compatible keys, planning, stream and
container checks, batch selection, pause and recovery, a synthetic resize
through attachment, and VMAF sampling when local FFmpeg provides libvmaf.
Child-process tests check cancellation and forced parent termination on Windows
and Linux, and cancellation on macOS. On Stash v0.32.0 across Windows x64,
Linux x64 (Ubuntu WSL), macOS arm64 (`macos-26`) and macOS amd64
(`macos-26-intel`), the Python-free disposable Stash fixture passed the actual
protocol, same-scene attachment, repeat-work skips, Identify and Scan
automation, primary selection, original-file deletion, retention after an
original changes, two-file batches and WMA-to-AAC audio conversion. Pause and
forced hub termination checks also passed on all four targets: pause stops
FFmpeg and removes the temporary file everywhere; forced parent termination
stops FFmpeg immediately on Windows and Linux and leaves FFmpeg running until
exit on macOS, after which `retryRecovery` discards the journaled temporary
output, keeps the original bytes and completes the run. The Windows install
probe passed 49 checks, including independent package installs, a single
execution per scheduled slot and settings recovery after a busy update.

Run the encoding fixture after a release build with the Go executable
compiled for the local machine. This stages a private copy of both plugin
manifests, installs the Go executable in the hub directory, removes the
Python backend from the fixture, and restricts Stash's PATH.

```powershell
npm run build
go -C native/dirtyplugins build -trimpath -o ../../.build/dirty-plugins-hub.exe ./cmd/dirty-plugins-hub
python -B tests/test_dirty_tasks_stash_integration.py --binary <stash-executable> --go-hub .build/dirty-plugins-hub.exe
```

### DirtyTasks backup

The Go backup task reads the existing backup and execution sections and
preserves per-section revisions. It creates a ZIP from online SQLite snapshots
of Stash and DirtyPlugins, plus the selected configuration, scraper and blob
files. It removes the legacy credentials namespace from the DirtyPlugins copy,
writes the existing restore manifest and status record, and applies retention
after the archive is closed and published. Manual jobs and automation plans
use the same backup code. A queued backup rechecks its trigger when it starts.

The Go fixture keeps a database open in WAL mode with both committed and
uncommitted data. It opens the archived databases, checks retention and secret
removal, and exercises failed-copy cleanup and stale settings revisions. The
disposable Stash probe runs the manual backup task and executes the backup
actions in the Scan and schedule checks without Python. On 2026-12-19, the
probe passed 44 checks on Windows x64 and 48 on Linux x64 as uid 65534.

### DirtyRank

The Go hub serves verdicts, confirmations, undo, pool reset and settings at
backend version 1. It reads schema 4 and refuses older schemas without
changing them. A category keeps its stored ID when it is renamed, so its
ratings, scale thresholds and verdict history stay where they are.

The ordinal fit retains deterministic performer order, level priors and the
existing rating and deviation scales. It calculates threshold derivatives in
a form that stays finite at extreme log-odds. Changing fit settings commits
the settings first and refits one pool per transaction. Go stores the
remaining pool IDs in shared metadata. Settings reads and resets work
during a refit failure, and resetting a pool removes it from the queue.
A refit error after a save is logged separately from the settings result.
Rating operations check the queue in their own transaction and resume
interrupted refits before returning ratings.

The paired tests cover category renames, validation, undo history and a
connected pool of 1,201 performers. Disposable
Stash v0.32.0 fixtures on Windows x64 and Linux x64 (Ubuntu WSL) exercised the
Rank package with a native hub, synthetic performers and media, and no Python
backend files. Under WSL, the fixture's TypeScript step needs a Linux esbuild
through `ESBUILD_BINARY_PATH`, because `node_modules` holds the Windows binary. The install probe also
records a verdict and undoes it after a hub update. The hub cross-compiles for
Linux and macOS on amd64 and arm64. The install workflow runs the paired tests
and the probe on Linux and macOS.

```powershell
npm run build
go -C native/dirtyplugins build -trimpath -o ../../.build/dirty-plugins-hub.exe ./cmd/dirty-plugins-hub
$env:DIRTY_GO_HUB = (Resolve-Path .build/dirty-plugins-hub.exe).Path
python -B -m unittest discover -s tests -p test_dirty_rank_go.py -v
python -B tests/test_dirty_rank_stash_integration.py --binary <stash-executable> --go-hub $env:DIRTY_GO_HUB
```

### DirtyFileExtractor

The hub serves `extractScenes` through the shared settings database and
Stash connection. It resolves scenes in batches of 25 ID criteria and
markers and images in batches of 100 IDs. Deleted markers and images are
reported individually even when Stash rejects their original batch. The hub
preserves selection order, the primary scene file for clips, bounded marker
intervals, and the rename, skip and overwrite policies. Copies retain file
permissions and modification time. Overwrite skips a path that would replace
another selected original.

Stash v0.32.0 kills the raw plugin process on Stop. The hub starts a worker
for the duration of extraction. The worker watches a liveness pipe and stops
when the hub dies. It cancels and waits for FFmpeg through the shared media
runner before removing the affected partial file, name reservation and any
empty folders the run created. Output already published and existing overwrite
targets survive cancellation.

The Python-free disposable Stash fixture passed on Windows x64, Linux x64
(Ubuntu WSL), macOS arm64 (`macos-26`) and macOS amd64 (`macos-26-intel`). It checks mixed selections with 1,000 scene IDs, a dry run,
byte-for-byte copies, the first frame and duration of an explicit clip, default
clip length and end-of-file clamping, title folders, collision policies,
progress and Stop during both a throttled copy and FFmpeg. It verifies source
hashes, scene/file identity and metadata after extraction and cancellation.
Antigravity's read-only review led to checking file identity across alternate
paths before overwrite and normalizing failures when a worker dies by signal.
Linux arm64 cross-compiles; its runtime coverage remains open. Production
manifests and package staging switch together in the cutover.

```powershell
npm run build
go -C native/dirtyplugins build -trimpath -o ../../.build/dirty-plugins-hub.exe ./cmd/dirty-plugins-hub
python -B tests/test_dirty_file_extractor_stash_integration.py --binary <stash-executable> --go-hub .build/dirty-plugins-hub.exe
```

### DirtyCaptions

The hub serves `dirtyCaptions` playback and index operations with the legacy
storage keys, so existing file maps, scene records, leases and pending hooks
are read in place. Playback reads Stash's saved size, modification time and
content hashes first. An unchanged file without subtitle streams returns no
tracks without touching the media, and a probe that matches the saved result
queues no index work. FFprobe and FFmpeg output stays in memory with the
Python limits: 1 MiB of probe metadata, 8 MiB of WebVTT, 16 tracks, 30 seconds
per probe and 120 seconds per playback request. A file that changes during
extraction is rejected.

The index worker pages scenes, skips unchanged files before statting them,
keeps forced errors unverified and writes only the three owned custom fields
with partial updates. Hooks queue scenes; acknowledgement keeps a hook that
arrived during processing. After a completed Scan, the browser-reported job
ID and start time deduplicate the refresh in shared storage, and scans the
plugins start themselves are excluded through the shared internal-scan
registry, which DirtyTasks now uses from `internal/storage`. Playback and the
index worker run in the shared media worker, formerly the extraction worker,
so Stop kills the hub while the worker stops FFprobe or FFmpeg.

Go tests cover output limits and deadlines, legacy file metadata, owned-field
merging, hook acknowledgement, a cancelled lease reusing a completed probe,
the internal-scan time window and the Python text of handled-scan keys.
Antigravity's review, which ran `go vet` and `go test` itself, led to retrying
the FFprobe lookup after a transient Stash error instead of failing every
remaining file, queueing a Refresh that arrived after Cancel but before the
cancelled job started, and ending a cancelled playback request without a
track warning. Each has a test.
The Python-free disposable Stash fixture passed on Windows x64 and Linux x64
(Ubuntu WSL). It checks real FFmpeg WebVTT output, the native caption filter
criterion alongside unrelated custom fields, saves that must not start caption
work, file-map playback, partial field writes, forced reprobes, Scan
deduplication and internal-scan exclusion, preserved media and metadata and
hook-loop protection. With the compiled test binary standing in for FFprobe,
it also pauses the index during a probe and stops the job through Stash. The
child stops, fields and media stay unchanged and a later refresh completes.
The same fixture still passes with the Python backend. Both macOS
architectures and Linux arm64 cross-compile; their captions runtime coverage
remains open.

```powershell
npm run build
go -C native/dirtyplugins build -trimpath -o ../../.build/dirty-plugins-hub.exe ./cmd/dirty-plugins-hub
go -C native/dirtyplugins test -c -o ../../.build/captions-probe-helper.exe ./internal/captions
python -B tests/test_dirty_captions_stash_integration.py --binary <stash-executable> --go-hub .build/dirty-plugins-hub.exe --probe-helper .build/captions-probe-helper.exe
```

## 6. Build and verify the actual packages

- Update the registry, settings generator, build, `build_site.sh`, package
  checks, CI and repository conventions together. Stage native binaries
  only in build output. Set up Go in the deploy workflow as well as the
  install check. Pin Go and dependencies and ship the license
  inventory. Include native source, generated inputs and dependency
  changes in the hub's package identity, excluding Go tests. Check that
  a hub-only change leaves other package identities stable. Track every
  schema used by compiled Go handlers in both the hub's content hash and
  its package date. Make native metadata the default for the released hub.
- Run the existing fixed-name checks on release archives. The Windows
  busy-update test requires either a successful
  replacement or verified recovery after reinstall, including the latest
  settings and revision. Require replacement during a running call on Unix.
- Remove Python entry points, helpers and generated `.py` metadata from
  staging. Remove automatic inclusion of top-level Python modules from
  [the install list](../scripts/build-lib.cjs) and Python metadata entries
  from [the registry](../scripts/plugin-registry.json). Reject Python
  files or commands in packages. Keep test references outside installable
  directories. Adapt the install probe to a clean Go install, a one-way
  upgrade using legacy fixtures and subsequent Go updates.
- Run `npm ci` and `npm test` at the repository root and `go test ./...` in
  the Go module. Inspect the release ZIPs for checksums, license files,
  Unix modes, LF launcher and absence of runtime data. Test the actual
  archives without Python on the Stash server on Windows x64, Linux x64 and
  arm64 including Alpine, persistent volumes and a restricted account, and
  both macOS architectures. Repeat install, reload, restart, failure,
  upgrade and uninstall with individual packages and Update all. Record size
  and latency again.

## 7. Release all seven packages together

1. Rehearse a one-way upgrade on disposable Stash. Pause automation, stop
   the legacy listener and let active tasks finish. Verify one online
   backup outside the plugin directory before updating. Keep the live
   database and sidecars in place.
2. Also test Windows **Update all** with the legacy listener still running
   and a tab open. Simulate an interrupted batch, then finish the updates.
   Verify that the old listener exits, stale tabs cannot duplicate work
   and the hook triggers take over. This is a one-time development test
   of the transition. No listener ships in Go packages.
3. Release seven separate packages together. For the first Go upgrade,
   update DirtyPlugins and **every installed Dirty plugin** before resuming
   use. Users can still choose any subset. An old plugin can lose its
   Python imports when only the hub changes. Explain this in all seven
   release notes and the update guide. Refresh open tabs and verify
   installed versions, settings and one new write before resuming
   automation. Later Go releases can update independently.
4. When ready, follow [the release process](../README.md#releases).
   Version every changed runtime package once, update its changelog and
   the README table, then run `node scripts/release.mjs check prerelease`.
   Test on `prerelease` before user approval. Workflow-file changes require
   manual release as described in the README. Never push directly to `main`.

## Reproduce the shared executable checks

The hub operations are implemented alongside Python. The public hub manifest
still runs Python, and its package identity ignores the Go module:
`node scripts/package-metadata.mjs dirtyPlugins --native` gives the identity
of a package that ships it, never counting Go tests.

Go keeps a few differences on purpose. It does not follow redirects or
use proxies for the `pluginsPath` request. When Stash supplies no port or
port zero, Go searches sibling folders directly instead of guessing port
9999. A test supplying only `PluginDir` must stay isolated. Go stores
`value_json` with sorted keys and escaped `<>&`, which decode to the same
values. Like Python, it does not recheck the schema version inside the
initialization transaction.

From the repository root in PowerShell, after `npm ci` and `npm run build`:

```powershell
$env:Path = "C:\Program Files\Go\bin;$env:Path"
$env:GOCACHE = Join-Path $PWD '.build/go-cache'
$env:CGO_ENABLED = '0'
Push-Location native/dirtyplugins
gofmt -l .
go vet ./...
go vet -tags hubprobe ./...
go test -count=3 ./...
go test -tags hubprobe ./...
go build -trimpath -o ../../.build/dirty-plugins-hub.exe ./cmd/dirty-plugins-hub
Pop-Location
# The full suite, with the contract tests repeated against the Go hub.
$env:DIRTY_GO_HUB = (Resolve-Path .build/dirty-plugins-hub.exe).Path
npm test
Remove-Item Env:DIRTY_GO_HUB
# Disposable Stash: Windows, then Linux in Docker as an unprivileged user.
python -B tests/go_hub_install_probe.py --binary "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\stash.exe"
python -B tests/go_hub_install_probe.py --docker linux/amd64 --user 65534:65534
```

The installer test builds with `-tags hubprobe` for identification, a
deliberately long call and recording DirtyTasks automation plans. The probe
executes backup actions and records the remaining actions without running media
work. Normal builds omit the probe operations. Each probe run prints PASS,
FAIL or INFO per check and ends with the totals. The checks include a Scan and
an Identify with no browser open, each queuing one job for exactly the scenes
it changed, a Scan that changes nothing, a manual edit, and a due schedule
claimed once across simultaneous calls from different plugins.

## Installation results on Stash v0.32.0

These are historical prototype results. The earlier downgrade and per-build
experiments are outside the release checks.

`native/dirtyplugins` holds the probe hub (`cmd/dirty-plugins-hub`, the
`internal/protocol` envelope and the POSIX `launcher`).
`tests/go_hub_install_probe.py` installs the staged Python hub from a local
package source into a disposable Stash, saves a setting, removes Python and
updates the same package to probe builds for all five targets. It then checks
update, reload, restart, lookalikes, failure modes, an update during a call and
a downgrade. The checks ran on 2026-12-18 on Windows x64 (plugin path with a
space and `ü`), Stash's Alpine image on linux/amd64 and on emulated
linux/arm64 as `nobody`, with a named volume. The `Go hub install check`
workflow (`.github/workflows/go-hub-install.yml`) runs the same test with Stash's own release binaries on `macos-26` (Apple
silicon), `macos-26-intel` and `ubuntu-24.04`, for pushes to `prerelease`
and `main` or by hand. Approved releases reach `main` through the workflow
token, which triggers no push workflows, so `main` runs it only for a
release pushed by hand or when started by hand. On native Unix, Stash's PATH
holds only the tools the launcher uses, since macOS keeps `python3` in
`/usr/bin`. Keep development on `go-hub-macos-check`. GitHub enables
[manual runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
once the workflow is on the default branch.

- **Launch worked without Python.** Windows resolves `./dirty-plugins-hub`
  to the adjacent `.exe` and never runs the extensionless launcher. Unix runs
  the launcher, which execs `bin/dirty-plugins-hub-<os>-<arch>`. ZIP entries
  need Unix modes (`create_system` 3): Stash keeps them on install and
  update. The launcher's messages for a missing or non-executable binary and
  an unsupported CPU reach the caller. A missing `/bin/sh` or a launcher
  without its execute bit gives only Stash's `fork/exec` error.
- **Stash prefers lookalikes.** It resolves `./dirty-plugins-hub` in its
  working directory and a bare `dirty-plugins-hub` on its PATH before the
  plugin folder. The Go binary therefore refuses to answer unless it runs
  from `{pluginDir}` (`bin/` on Unix), and so does the launcher. A stray hub
  copy can never shadow updates. An unrelated program with the same name
  still runs; only Stash can fix that, by preferring the plugin folder or
  expanding `{pluginDir}` in the command.
- **Windows cannot update a running executable.** Stash deletes the
  package's files and record first, ignores the failed delete of the open
  `.exe`, then fails to overwrite it. The hub disappears and
  `runPluginOperation` panics until it is reinstalled. Naming the launcher
  and `.exe` per build (`--versioned`) avoids the overwrite. The new hub
  deletes older `dirty-plugins-hub-*.exe` files on its next call, but only
  files older than itself, so an old build running mid-update keeps the
  new one. The cost is a manifest command that changes every release, which
  also invalidates path-based antivirus exclusions, and a stale `.exe` left
  if Python replaces the hub first. Linux replaces the running binary
  without trouble.
- **macOS.** Stash's universal `stash-macos` runs its native slice, and
  every check passed on both architectures, including paths under
  `/var -> /private/var`. Stash's installer downloads with its own HTTP
  client, which sets no quarantine attribute; the test did not inspect the
  installed files for one. A launcher and hub marked with
  `com.apple.quarantine`, as a browser download would be, were rejected by
  `spctl` ("no usable signature") yet still ran from a non-GUI process. A
  manual install from a desktop browser, which also adds provenance, and a
  browser-downloaded `stash-macos` are still unchecked.
- **Restricted accounts.** Stash itself calls `user.Current()` and crashes
  for a uid without a passwd entry, before any plugin runs. As `nobody`, the
  Go hub behaved like it did as root.
- **Data and downgrade.** The update keeps `dirty_plugins.sqlite3`. The
  downgrade removes the Go files, and Python then reads the setting saved
  before the switch and saves again.
- **Cost.** The ZIP grows from 52 KB to 15.1 MB, 36 MB unpacked: about 7 MB
  per binary, most of it modernc.org/sqlite (SQLite 3.54.1). That is about
  13 s at 10 Mbit/s. Warm median calls through Stash: Python `getSettings`
  100–170 ms and the Go probe (in-memory SQLite) 15–30 ms on Windows;
  60–70 ms against 10–12 ms on linux/amd64; 55–90 ms against 25–60 ms on
  the macOS runners.
- **Other plugins can run the hub's program.** When the command is not
  found from Stash's working directory or PATH, Stash joins it to the
  calling plugin's folder with `filepath.Join`, which removes `..`
  (`pkg/plugin/config.go`). It expands `{pluginDir}` only in arguments.
  On 2026-12-19, a manifest command `../dirtyPlugins/dirty-plugins-hub` ran
  the program in the hub folder on Windows and in Stash's Linux image as
  root and as `nobody`. So did `./../dirtyPlugins/…`, and
  `../../dirtyPlugins/…` from one folder deeper. Every call also receives the
  caller's folder as `server_connection.PluginDir`. Packages from one source
  install side by side under `<plugins path>/<source local path>/<id>`
  (`pkg/pkg/store.go`), so `../dirtyPlugins` holds for package installs.
  Manual installs in other layouts are not covered. macOS uses the same
  code path and is still unchecked.
- **Toolchain.** Go 1.27.5 cross-builds all five targets with
  `CGO_ENABLED=0`. The linker ad-hoc signs darwin/arm64. Linked modules
  include MIT and BSD code. SQLite is public domain. With the listener
  removed, DirtyTasks needs no WebSocket client, and the module depends
  only on the SQLite driver and its dependencies.
