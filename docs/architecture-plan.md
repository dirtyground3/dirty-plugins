# Architecture plan: settings, version checks and Scan handling

Three server simplifications agreed on 2026-12-22. None has started. Delete this
file when they are done.

Every plugin backend now runs in one Go program, so one call can use another
plugin's code. These three mechanisms still come from separate Python backends.

| Step | Result | Before 1.2.0 |
| --- | --- | --- |
| 1. One way to save settings | The hub's save applies the owning plugin's rules | Yes |
| 2. No version checks between packages | One error message replaces version numbers | Yes |
| 3. One finished-Scan handler | Captions and DirtyTasks share detection | After the DirtyCaptions decision |

Steps 1 and 2 are independent. Commit each separately.

## 1. One way to save settings

### Today

| Operation | Used by | What it does |
| --- | --- | --- |
| hub `setSettings` | Hub, Stats, Multiscreen, Extractor, Captions | Replaces all values of any plugin, checking only the revision |
| Rank `saveSettings` | Rank panel | Requires a revision and queues a refit when a rating parameter changes |
| DirtyTasks `saveTaskSettings` | DirtyTasks panel | Validates one section and keeps a revision per section |

`setSettings` also accepts `dirtyRank` and `dirtyTasks`. That would skip Rank's
refit, or replace every DirtyTasks section unchecked. No screen does it today.

### Change

1. In `cmd/dirty-plugins-hub/main.go`, give `backend` an optional `save` function
   next to `run`. Rank and DirtyTasks set it to their existing save code. The
   `hub` package keeps importing neither.
2. `setSettings` for a plugin with a `save` function calls it. Other plugins keep
   the plain replace in `internal/storage`.
3. `setSettings` accepts an optional `section`. DirtyTasks requires it; every
   other plugin refuses it.
4. Remove Rank's `saveSettings` and DirtyTasks' `saveTaskSettings`.
5. In the browser, `configurePlugin` takes the section as an option and must not
   apply the cached plugin revision to it: a section has its own revision.
   `plugins/DirtyRank/src/settingsPanel.tsx` and `plugins/DirtyTasks/src/settings.ts`
   call `configurePlugin`.

Reading stays as it is. `getTaskSettings` returns defaults and a section
revision, which the shared settings copy does not have.

### Keep

- Rank saves first, then refits one pool per transaction. The refit queue is
  written in the same transaction as the settings, and a failed refit still
  returns the new revision.
- Section revisions, stored values and error texts do not change. No migration.
- The debounce and conflict rules of each panel stay local. This is not a new
  save framework.

### Done when

- `setSettings` for `dirtyRank` queues a refit, and for `dirtyTasks` without a
  section fails and changes nothing. Both have a Go test.
- The existing Rank refit and DirtyTasks validation and conflict tests pass
  through `setSettings`.
- The Rank and DirtyTasks Stash fixtures pass.

## 2. No version checks between packages

### Today

Multiscreen grids and the Stats capacity call send `backendVersion: 2`. The
server compares it with a number per backend and returns all numbers as
`backendVersions`, which no plugin reads.

### Change

1. Remove `backend.version`, the check in `dispatch` and `backendVersions` in
   `cmd/dirty-plugins-hub/main.go`, and `BackendVersion` in `internal/protocol`.
   An unknown argument is ignored, so tabs opened before the update keep working.
2. Delete `plugins/DirtyPlugins/src/shared/hubOperations.ts`. Its callers,
   `plugins/DirtyMultiscreen/src/savedGrids.ts` and
   `plugins/DirtyStats/src/domain/data.ts`, use `hub.runPluginOperation`.
3. In `plugins/DirtyPlugins/src/transport.ts`, turn "Unsupported … operation mode"
   from any backend into "Update DirtyPlugins and refresh this page."
4. Keep the server's "Update DirtyPlugins to run the … backend" for a plugin the
   program does not know.
5. Update "Calls and compatibility between packages" in
   `docs/dirtyplugins-server.md`, and the tests and `tests/go_hub_install_probe.py`
   checks that send or read the numbers.

`savedGrids.ts` may still be in use by the session that drags scenes between
Multiscreen tabs. Start after that work is committed.

### Done when

- `backendVersion` appears nowhere outside this file and the changelogs.
- A new browser bundle against a hub without the operation shows the update
  message. One transport test covers it for the hub and for another plugin.

## 3. One finished-Scan handler

### Decide first

If DirtyCaptions becomes a DirtyTasks action that writes caption files, its
Scan handling goes away and this step is not needed. Do it only if DirtyCaptions
stays.

### Today

Captions (`IndexMonitor.tsx`, `captions/schedule.go`) and DirtyTasks
(`ScanMonitor.tsx`, `tasks/hooks.go`) each subscribe to Stash's jobs in the
browser and report finished Scans. On the server, each looks up when the job was
added, skips Scans a Dirty plugin started, and records the Scans it handled.

### Change

1. Browser: replace `createJobHook(React)` with one hub hook that owns the job
   subscription and reports finished Scans. Remove the unused Generate case in
   `plugins/DirtyPlugins/src/jobs.ts`.
2. Server: move the add-time lookup and the internal-Scan check into one shared
   function that `afterScan` in both packages calls.

### Keep separate

- **Handled Scans.** Each plugin records them in the same transaction as its own
  work: Captions in its index state, DirtyTasks in `dirty_tasks_automation`. A
  shared record would let one plugin's failure hide the Scan from the other.
- **Scene hooks.** Stash runs a manifest's hooks only while that plugin is
  enabled. One hub hook would run for users who have neither plugin.
- Job ID plus start time stays the key, because Stash numbers jobs from 1 again
  after a restart.

### Done when

- One Scan with both plugins enabled queues one caption job and one DirtyTasks
  job, and an internal Scan queues neither.
- The Captions and DirtyTasks Stash fixtures pass.
