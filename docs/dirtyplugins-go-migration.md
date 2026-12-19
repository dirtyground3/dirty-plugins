# Migrate the DirtyPlugins backend to Go

**Status — steps 1 to 3 complete.** The installation prototype passes on
Windows x64, Linux x64/arm64 and macOS Intel and Apple silicon.
Keep the current Python package
as the default until installation, data compatibility and rollback all pass.

### Resume step 4 on `go-hub-macos-check`

The four operations are implemented alongside Python. The public manifest
still runs Python, and its package identity ignores the Go module:
`node scripts/package-metadata.mjs dirtyPlugins --native` gives the identity
of a package that ships it, never counting Go tests. Go unit tests cover
storage, backups, definition discovery and request validation. On Windows,
`npm test`, all six paired contract tests and 25 install probe checks
(reads, writes, backups, busy update and downgrade) passed. Antigravity's
review of the Go hub was checked against the Python reference before any
finding was adopted. Go keeps a few differences on purpose. It does not
follow redirects or use proxies for the `pluginsPath` request. It stores
`value_json` with sorted keys and escaped `<>&`, which decode to the same
values. Like Python, it does not recheck the schema version inside the
initialization transaction.

From the repository root in PowerShell, after `npm ci` and `npm run build`:

```powershell
$env:Path = "C:\Program Files\Go\bin;$env:Path"
$env:GOCACHE = Join-Path $PWD '.build/go-cache'
Push-Location native/dirtyplugins
go test ./...
go build -o ../../.build/hub.exe ./cmd/dirty-plugins-hub
Pop-Location
$env:DIRTY_GO_HUB = (Resolve-Path .build/hub.exe).Path
python -B tests/test_dirty_plugins_contract.py -v
Remove-Item Env:DIRTY_GO_HUB
python -B tests/go_hub_install_probe.py --binary "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\stash.exe" --versioned
```

Continue with the interoperability matrix in step 4: concurrent Go and
Python writers, an interrupted write with a live backup, and the
current plugins suite. Then rerun the Linux and macOS probes with real
operations. Keep this on the development branch. No release or local
install yet.

## What users get

Users install **DirtyPlugins** from the same Stash source and keep their
settings. On supported systems the hub loads settings, saves changes and
backs up its database without Python. Users never select an executable,
install Go or download code on first use.

| Component | After the hub migration |
| --- | --- |
| DirtyPlugins settings page and shared UI | Existing TypeScript, React components and public API |
| DirtyPlugins settings and database operations | A Go executable launched by Stash for each request |
| DirtyCaptions, DirtyFileExtractor, DirtyMultiscreen, DirtyRank, DirtyStats and DirtyTasks | Existing Python backends, still requiring Python for those operations |
| Shared data | The same `dirty_plugins.sqlite3`, accessible to both languages |

**DirtyTasks becomes Python-free only after a separate port.** Its background
listener and startup helper stay as they are during this migration. Changing
the hub language does not give Stash a startup hook or restart a listener.

## 1. Prove installation before porting the backend

Build a minimal Go executable that returns a known result through Stash's
[raw plugin interface](https://docs.stashapp.cc/in-app-manual/plugins/externalplugins/).
Use a temporary package source and disposable Stash installations. Exercise
the actual ZIP installer, including an upgrade from today's Python hub.

Stash v0.32.0 has [one ZIP path per package entry](https://github.com/stashapp/stash/blob/v0.32.0/pkg/pkg/pkg.go#L70-L95).
Its [command resolution](https://github.com/stashapp/stash/blob/v0.32.0/pkg/plugin/config.go#L280-L306)
tries executable lookup before falling back to the plugin directory and
expands `{pluginDir}` only in arguments. Recheck this on each supported Stash
version. A successful direct launch from a terminal proves too little.

Prototype a single manifest with a package-relative command such as
`./dirty-plugins-hub`. Test whether Windows resolves the adjacent
`dirty-plugins-hub.exe` and Unix runs a bundled POSIX shell script of the
same stem. The script selects a bundled binary by OS and CPU and uses
`exec` to preserve stdin, stdout and exit status. Pass the plugin root as
a separate `{pluginDir}` argument. Treat this layout as an experiment.

| Initial target | Required checks |
| --- | --- |
| Windows x64 | Extension lookup, paths with spaces and Unicode, replacement of an active executable |
| Linux x64 and arm64 | Standard distributions, Alpine-based Stash Docker, persistent plugin volumes and a NAS-style restricted account |
| macOS Intel and Apple silicon | Native launch, signing and quarantine behavior after a real install |

On each target, test install, reload, restart, update and downgrade with
Python unavailable for the Go calls. Check ZIP execute permissions after
both install and update. Put harmless lookalikes on `PATH` and in Stash's
working directory and verify only the packaged executable runs. Exercise
missing shell, unsupported CPU, missing binary and denied execution. Record
archive size, download time and cold-start latency against the Python build.

**Decision gate.** Proceed with one package only if every advertised target
launches the intended binary automatically and upgrades safely. If it fails,
keep the Python hub on the public source. Users never choose a platform:
one package carries every binary, with no per-platform packages or sources
(decided 2026-12-18). Avoid a hidden Python fallback and runtime binary
downloads.

### Results on Stash v0.32.0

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

- **Launch works without Python.** Windows resolves `./dirty-plugins-hub`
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
  are MIT or BSD licensed; SQLite is public domain.

### Selected layout

Ship one universal archive in the DirtyPlugins package. Every plugin stays a
separate package that users install one by one. All manifests run the hub
program by a fixed name: `./dirty-plugins-hub` in DirtyPlugins and
`../dirtyPlugins/dirty-plugins-hub` in the others, with no arguments. The
program learns its caller from `server_connection.PluginDir`. Windows
resolves `dirty-plugins-hub.exe`. Unix runs the POSIX launcher, which execs
`bin/dirty-plugins-hub-<os>-<arch>`. Manifests never change when the hub
changes. The other packages hold no program, so their updates never fail.

On Windows, an update that arrives while the hub program runs fails. Stash
deletes the package record and files, cannot write the open `.exe`, and
fails the job. DirtyPlugins then disappears from the installed list; its
database and settings remain. On 2026-12-19 the probe without `--versioned`
showed that installing DirtyPlugins again recovers it. We accept this.
Calls take about 15 ms, so only a long task or the listener makes it
likely. When the hub is missing, each other plugin's browser code shows a
single notice: wait for running tasks, then install DirtyPlugins again.
Stash's `requires` only orders loading, so that code still runs.

Stash runs one job at a time (`pkg/job/manager.go`), so a task started from
Stash's task list never overlaps a package update. The DirtyTasks listener
is the only detached process running our program. It already follows
`jobsSubscribe`. Add `subTasks` to its query. A package job names its
current step "Installing dirtyPlugins", "Updating dirtyPlugins" or
"Uninstalling dirtyPlugins" before it downloads the package
(`internal/manager/task/packages.go`). Stash sends at most one update per
100 ms and always sends the latest state. When a step names
`dirtyPlugins`, the listener records that it paused for an update and
exits. Updates of other packages leave it running. Because jobs run one at
a time, no Scan or Generate can finish during the pause. The update is
started from an open Stash tab. When that tab sees the package job finish,
it checks schedules at once, and the schedule check restarts the listener
through `listener.ensure`. Per-build names and the shim
alternatives are rejected. Per-build names would put the hub build in every
manifest. A `.cmd` shim breaks on plugin paths containing `&`, `^` or `@`.
A hub-maintained link is too complex.

Use `./` and keep the location checks. We accept the remaining risk that
Stash can start an unrelated program placed under the exact name in its
working directory. If Stash reports a launch failure, show the filename,
suggest checking permissions and antivirus quarantine, and keep private
server paths out of the message.

The release build
must also set Unix modes in the ZIP and keep the launcher LF; the probe's
`zipfile` packaging does both, `build_site.sh`'s `zip -qr` relies on the
checkout.
A candidate that adds, edits or removes `go-hub-install.yml` must be released
by hand (README, Releases): the workflow token cannot push workflow changes.

## 2. Capture the existing contract

[`tests/test_dirty_plugins_contract.py`](../tests/test_dirty_plugins_contract.py)
passes against the staged Python entry point. Empty or false-valued `args`
behave like an empty object. Other non-objects fail. A false-valued `mode`
selects the default, and other values become strings. Only the boolean
`false` skips definition discovery. Revision checks accept integer strings,
booleans and numbers truncated toward zero. The test compares decoded JSON,
table structure and rows, accounting for generated timestamps, backup names
and parser-specific syntax diagnostics. Set `DIRTY_GO_HUB` to run both backends.

Use [the Python entry point](../plugins/DirtyPlugins/dirty_plugins.py) as
the reference. Build a test harness that runs the same JSON requests against
each backend on independent copies of a synthetic database. Compare decoded
responses, exit codes and database effects. Normalize only generated paths,
timestamps and other deliberately variable values.

| Operation | Behavior to preserve |
| --- | --- |
| `getAllSettings` | Default operation. Return one snapshot of `settings`, `pluginRevisions` and the maximum `revision`. Unless `definitions` is exactly false, include `settingsDefinitions`. When false, skip discovery entirely. |
| `getSettings` | Validate the managed plugin ID. Read settings and revision in one transaction, including empty settings at revision zero for a new plugin. |
| `setSettings` | Validate the settings object and optional `expectedRevision`. Replace the complete settings object atomically, increment once and return the plugin ID, revision and settings. Preserve conflict messages and leave stale writes unapplied. |
| `backupDatabase` | Return the path of a new, consistent SQLite backup. Never overwrite an existing file or leave a partial backup on failure. |

Follow [the current protocol](../plugins/DirtyPlugins/dirty_plugins_protocol.py).
Read one request from stdin. Write one JSON envelope to stdout with a JSON
string in `output` on success or an `error` string on failure. Preserve exit
codes 0 and 1 and send diagnostics to stderr. Keep credentials and settings
out of logs. Cover malformed requests, unknown modes and IDs, revision
coercion, nulls, empty objects and arrays, Unicode and large integers.

## 3. Implement the Go hub alongside Python

- Add a Go module under `native/dirtyplugins/` with a thin command and
  separate protocol, settings, definition discovery and SQLite code. Keep
  one process per request. No service, open port or Python bridge is needed.
- Generate managed IDs from [the existing schema](../schemas/dirtyPlugins.settings.json)
  through the settings generator. Preserve the existing TypeScript and Python
  outputs. Keep the plugin ID, manifest name, UI dependencies and browser API.
- Match [definition discovery](../plugins/DirtyPlugins/dirty_plugins_definitions.py).
  Use the supplied Stash connection and authentication to request
  `pluginsPath` with the existing five-second timeout and parent-directory
  fallback. Handle nested installs. Ignore duplicate manifests, malformed
  definitions, ID mismatches and paths escaping the package. Keep the UI's
  legacy definition fallback for independently updated plugins.
- Update hub launch errors so a missing executable or denied permission
  gives actionable guidance. Keep Python installation guidance for plugins
  that still require it.

### One database and two compatible clients

Ship `dirty_plugins_storage.py`, `dirty_plugins_protocol.py`,
`dirty_plugins_client.py` and the generated Python metadata in DirtyPlugins.
The other plugins import these files directly. Some perform settings writes
inside larger SQLite transactions. Preserve those imports and transactions.

Use [the shared storage code](../plugins/DirtyPlugins/dirty_plugins_storage.py)
as the schema reference. Resolve the database beside the installed hub
manifest, even when the binary lives under `bin/`. Honor
`DIRTY_PLUGINS_DATABASE_PATH`. Keep schema version 1 and its initialization
rules, reject newer schemas and preserve all plugin-owned tables and metadata.
There is no data import, schema conversion or second settings store.

Evaluate [modernc.org/sqlite](https://pkg.go.dev/modernc.org/sqlite) first.
Before selecting it, verify target builds, licensing, binary size, mixed
Python/Go locking and [online backup](https://www.sqlite.org/backup.html).
Pin the chosen toolchain and dependencies and inventory their licenses.

Match WAL initialization, foreign keys, the five-second busy timeout and
`synchronous=NORMAL`. Apply connection settings on every connection. Keep
each snapshot or write on one connection. Use `BEGIN IMMEDIATE` for the
revision check, full replacement and revision increment together. Retain
the `dirtyPlugins.settings` namespace and `plugin-revision:<id>` keys.
Use SQLite's backup API so committed WAL changes are included.

## 4. Verify interoperability and package the release

| Test | Pass condition |
| --- | --- |
| Paired contract tests | Both backends give equivalent results on fresh, populated, locked and newer-schema databases. |
| Concurrent writers | Race Go and Python with the same expected revision. Exactly one succeeds, the other reports a conflict and readers always see matching settings and revisions. |
| Interrupted write and live backup | Kill a writer mid-transaction. Reopen from both languages. Verify backup integrity, committed data and plugin-owned tables while WAL is active. |
| Current plugins suite | Install the Go hub with the current staged plugins. Exercise all six backends, including Rank writes, saved grids, Tasks approvals and listener activity. Older released plugins are out of scope. |
| Python-free hub | With Python absent, load the settings page and run all four operations through real Stash. Verify a missing Python dependency in a child plugin is reported separately. |
| Downgrade | Save with Go, reinstall the previous Python hub with Python available, read the latest values and successfully save again. |

Extend the [Stash fixture](../tests/test_dirty_plugins_stash_integration.py),
storage and protocol tests, and [staged backend checks](../tests/test_staged_backends.py).
Use disposable data throughout. Run `go test ./...` in the Go module,
`npm ci` and `npm test` at the repository root, and the platform installation
matrix against the actual release archives.

Update the plugin registry, build scripts, `build_site.sh`, package checks
and CI together. Stage generated binaries only in build output. Verify the
expected binaries, licenses, permissions, ZIP checksums and exclusion of
runtime data. Include Go sources and dependency changes in the hub's package
update identity. Document the Go exception in the repository conventions.

## 5. Roll out and rehearse rollback

1. Retain the previous Python package and take a verified online backup
   outside the plugin directory. Check that the installer preserves the
   live database and its sidecars on upgrade and downgrade.
2. Switch only the DirtyPlugins manifest after all gates pass. Follow the
   repository's prerelease process, update the hub version and release
   notes, and run `node scripts/release.mjs check prerelease`. Publish to
   `prerelease` for testing and leave promotion to the user's approval.
3. Stop rollout for a launch failure, broken Python import, revision mismatch,
   missing data or invalid backup. Pause automation and wait for writers to
   exit. Restore the previous package files with Python available, preserve
   the live database, reload Stash and verify the latest settings and a write.
   Restore a backup only for confirmed corruption after preserving the current
   files and accounting for changes since the backup.
4. Once the hub is stable, plan DirtyTasks separately. Reuse the proven
   packaging and storage approach. Include its listener, startup helper,
   scheduling, file operations and FFmpeg integration in that decision.
   The remaining plugins can stay on Python indefinitely.
