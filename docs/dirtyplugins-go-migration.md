# Migrate all seven DirtyPlugins backends to Go

**Goal.** Users install DirtyPlugins and choose each additional plugin
individually. Release all seven Go backends together. No package ships or
runs Python. Users need neither a Python nor a Go installation. Keep the
existing TypeScript UI, Stash plugin IDs, tasks, hooks, settings and database.
Media operations still use FFmpeg and ffprobe.

**Next milestone on `go-hub-macos-check`.** Run DirtyTasks and DirtyPlugins
through the same executable on disposable Stash without Python. Start with
the background listener and Windows updates, then prove scheduling, safe
file operations and recovery before porting the smaller plugins. Publish
only after all seven are ready. Leave the user's Stash untouched during development.

**Development reference.** Use a separate checkout of `471ed82` for the
legacy Python behavior or capture its outputs as fixtures. Python may run
test tooling on the development machine. Keep it out of release builds and
installed packages. Compare results on isolated data. Skip mixed-runtime
support, cross-language concurrency tests and a downgrade path. Existing
user data must still work in Go.

| Work | Evidence as of 2026-12-19 |
| --- | --- |
| Steps 1–3, prototype and Go hub | The installation prototype ran on five targets. Go implements all four hub operations. Windows passed Go and npm tests, six paired contract tests and 25 install checks with per-build names. |
| Step 4, shared executable | Fixed-name routing, version checks, recovery notices, concurrent Go writes and interrupted-writer backup tests implemented. A separate sibling probe passed on Windows x64 and Linux x64 and arm64. The new macOS checks await CI. |
| Steps 5–7, migration and release | DirtyTasks goes first. The Go job subscriber, startup check and detached worker run in the test harness: 46 Windows and 50 Linux install checks passed. The remaining operations, other five ports and production packaging are open. All seven public manifests still invoke Python. |

## Decisions for the shared executable

- Only **DirtyPlugins** ships native code. Its universal ZIP contains the
  Windows x64 `dirty-plugins-hub.exe`, an LF POSIX launcher
  `dirty-plugins-hub` and four binaries under `bin/` for Linux and macOS
  on amd64 and arm64. No runtime downloads, platform selection or Python
  fallback. Retain one process per Stash request and the existing optional
  background listener.
- Each plugin keeps its own package, manifest and enable switch. Use
  `./dirty-plugins-hub` in the hub and `../dirtyPlugins/dirty-plugins-hub`
  in the six other manifests, with no arguments. Install from one source.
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
out of logs. Cover malformed requests, unknown modes and IDs, revision
coercion, nulls, empty objects and arrays, Unicode and integers above 2⁵³.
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

The production command now accepts the seven installed caller IDs. Only
`dirtyPlugins` has a registered handler so far. Add each port to `backends`
in [main.go](../native/dirtyplugins/cmd/dirty-plugins-hub/main.go) with its
contract version, default mode and handler. The handler receives the hub
root. The request keeps the original caller directory. Go includes
`backendVersions` in `getAllSettings`. A browser operation can specify a
minimum `args.backendVersion` to check before calling. The executable also
checks it before opening storage.

The disposable installer test uses a separate manifest with ID `dirtyStats`
and a probe-only operation. It verifies routing and replacement without
claiming to implement Stats. The five-target probe measured 22.2 MiB zipped
and 52.0 MiB installed. On Windows, reinstalling after a busy update kept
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

**Before porting the six plugins**, run these checks and record the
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
| 1. DirtyTasks (`dirtyTasks`) | Preserve explicit organization preview and approval, recovery journals, reservations, encoding, backups, tag updates, scheduling and automation. Verify child containment, interruption and recovery on disposable files. Port the listener and container startup helper together. |
| 2. DirtyStats (`dirtyStats`) | Match `capacity` validation, source ordering, partial errors and total bytes. Count each volume once across aliases, mounts and Windows shares. Check the dashboard and Growth page. |
| 3. DirtyMultiscreen (`multiscreen`) | Round-trip grid sizes, saved grids, recent autosaves and layouts. Preserve the exact JSON text, UTF-8 byte limits, retention, rename and delete behavior, quiet autosaves and private errors. Reopen legacy and new saves. |
| 4. DirtyRank (`dirtyRank`) | Compare deterministic rating and battle-fit fixtures, verdicts, pool updates, revisions and conflict handling. Check consistency with TypeScript calculations and large libraries. |
| 5. DirtyFileExtractor (`extractScenes`) | Verify marker selection, clip boundaries, filenames, collisions, progress and errors. Stop a real Stash job and check that FFmpeg exits and partial output is handled safely. |
| 6. DirtyCaptions (`dirtyCaptions`) | Keep subtitle data in memory. Preserve timeouts, file-ID fingerprints, unchanged-file skips, forced reprobes, leases, unknown results, hook-loop protection, Scan deduplication and partial writes to owned fields. Check playback and filters. |

**First milestone acceptance.** Install the hub, then add DirtyTasks independently.
Exercise Browser and background modes with Python unavailable. Update
each package separately, disable DirtyTasks and restart Stash. Check that
the hub still works, then enable DirtyTasks and verify one eligible worker
and a single execution per scheduled slot or qualifying completion.
Add the remaining plugins to the Go test installation as each port is ready.

**Media process checks.** For Extractor, Captions and Tasks, test both a
normal stop and forced termination of the Go parent during FFmpeg or
ffprobe work. Check for surviving children and incomplete files on each
OS. Retain Windows kill-on-close job containment. Verify Unix behavior
directly because killing the parent alone can leave a child running.

### DirtyTasks and Windows package updates

**First development check.** The [Go subscriber](../native/dirtyplugins/internal/tasks/subscription.go)
and [startup check](../native/dirtyplugins/internal/tasks/start.go) ran in a
foreground DirtyTasks probe on disposable Windows x64 and Linux x64 Stash.
With Python unavailable, a disabled hub blocked startup. Installing DirtyStats
left the subscription alive. Scan and Generate each produced one automation
request with the correct job ID and start time.
The subscriber then saw `Updating dirtyPlugins`, exited and let Stash replace
the executable without a reinstall. The probe collects requests without
queueing work.

**Detached worker.** The [Go worker](../native/dirtyplugins/internal/tasks/worker.go)
now starts through the hub executable and receives its token and connection
over stdin. Five simultaneous starts launched one process. The worker saw
Scan and Generate once, released its lock on the hub update, restart and a
switch to Browser, and a stale token could not queue work. Like the Python
listener, it adopts the session cookie Stash renews and checks again before
half its lifetime. It tolerates a briefly busy database and keeps running
after sleep until another claim replaces its token, renewing its heartbeat
by wall time before it dispatches. A failed completion is retried twice,
which the receiver's job-ID deduplication makes safe, and an overdue
schedule goes between retries. More than 64 queued completions still end
the worker. Ports still to do:

- `saveTaskSettings` must revoke the worker in the same transaction as a
  switch to Browser, as [the Python handler](../plugins/DirtyTasks/dirty_tasks_settings.py)
  does. The probe saves through the hub's generic `setSettings` instead.
- The worker runs only in the `hubprobe` build with a two-minute limit. Repeat
  these tests with actual tasks and a password-protected Stash.

**Next steps.** Preserve Browser mode and the
existing saved background selection (`python`). Interpret it as background
mode in Go and remove the Python label from the UI. Revoke the old worker
before starting the new one. Replace the Python Docker startup command with
a Go entry point and document the one-time change. Keep bootstrap separate
from manifest dispatch. Preserve the local address check before sending
credentials, TLS verification, and the ban on proxies and redirects. Send
worker credentials over a private pipe and keep them out of logs and storage.

1. Keep the subscriber's `subTasks` check before the completion filter.
   Include both `RUNNING` and `STOPPING` while a package step is active.
   [Stash v0.32.0](https://github.com/stashapp/stash/blob/v0.32.0/internal/manager/task/packages.go)
   labels the current package step `Installing dirtyPlugins`,
   `Updating dirtyPlugins` or `Uninstalling dirtyPlugins`. Match the exact
   step, including during Update all. Leave unrelated packages alone.
2. Stash does not wait for the listener. Stop accepting work, release the
   worker lock and exit promptly. Record the job ID and start time only
   if it can be done without waiting on a busy database. Guard all restart
   paths, including focus, timers, manual restart, settings saves, startup
   helper and multiple tabs. Use the active package job to suppress calls
   during replacement even if the worker could not save a pause. Recover
   from a missed completion or Stash restart without leaving a stale pause.
3. On completion, cancellation or failure, verify that the hub is present,
   enabled and usable. Stash logs individual failures and can still mark
   the job finished. If available, trigger the existing
   [schedule check](../plugins/DirtyTasks/src/schedules.tsx) and let
   the Go equivalent of `listener.ensure` claim one worker only when
   background mode is selected. After removal or a
   failed replacement leave it stopped. Test recovery on reinstall and
   on the next page load if no tab stayed open.
4. Verify the event timing on real Stash. Job serialization protects
   queued tasks during the update itself. Fast installs, uninstall,
   disconnected subscriptions, direct operations and the gap before
   reconnect can still cause a locked file or missed completion. Stash
   [throttles job updates](https://github.com/stashapp/stash/blob/v0.32.0/pkg/job/manager.go)
   at 100 ms. Sending a subscription does not acknowledge server-side
   registration. Recheck the active queue after reconnecting. Test
   an immediately queued Scan or Generate and document any gap. Audit
   long direct calls, including caption extraction and organization
   previews. Force a late listener exit on Windows during a locked database
   write. Verify that reinstalling after exit preserves settings, clears
   any stale pause and starts exactly one eligible worker.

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
   Verify that the old listener exits, stale tabs cannot duplicate work,
   and the Go worker starts only once. This is a one-time development
   test of the transition. No legacy worker ships in Go packages.
3. Release seven separate packages together. For the first Go upgrade,
   update DirtyPlugins and **every installed Dirty plugin** before resuming
   use. Users can still choose any subset. An old plugin can lose its
   Python imports when only the hub changes. Explain this in all seven
   release notes and the update guide. Refresh open tabs and verify
   installed versions, settings, one new write and listener health before
   resuming automation. Later Go releases can update independently.
4. When ready, follow [the release process](../README.md#releases).
   Version every changed runtime package once, update its changelog and
   the README table, then run `node scripts/release.mjs check prerelease`.
   Test on `prerelease` before user approval. Workflow-file changes require
   manual release as described in the README. Never push directly to `main`.

## Reproduce the shared executable checks

The four operations are implemented alongside Python. The public manifest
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
deliberately long call and the DirtyTasks listener probe. Normal builds
omit those operations. Each probe run prints PASS, FAIL or INFO per check
and ends with the totals; on 2026-12-19 Windows passed 46 and Linux 50.
`go test ./internal/tasks` covers the worker's ownership, status, dispatch
choice and session renewal rules, but no unit test runs the `Listen` loop
itself; only the two probes exercise it.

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
  include MIT and BSD code. SQLite is public domain. DirtyTasks uses
  [coder/websocket v1.8.17](https://pkg.go.dev/github.com/coder/websocket@v1.8.17)
  because Go's standard library has no WebSocket client. The module is
  linked into the probe at build time and requires no runtime download.
  Its [ISC notice](../native/dirtyplugins/licenses/coder-websocket.txt)
  ships in the hub probe ZIP.
