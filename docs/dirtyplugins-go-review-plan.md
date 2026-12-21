# DirtyPlugins Go migration review plan

Start with the Go hub and the migrated DirtyTasks workflows. Look first for
simpler ownership, fewer conversions and shorter
paths from a Stash request to its effect. Use findings that apply to DirtyRank,
DirtyFileExtractor and DirtyCaptions when reviewing those ports.

Use Python as a reference for user workflows and existing data. The contracts to
preserve are the ones Stash, the UI and existing installations rely on. These
include task IDs, settings, SQLite records, revision checks, approvals, and
failure and recovery behavior. Record proposed changes to those contracts for
user validation. Use the [migration plan](dirtyplugins-go-migration.md) for
installation steps and the decisions already made about triggers and packaging.

## Status

Updated 2026-12-20. Organization and file safety is reviewed, and so are
the tag and performer updates. These parts now
use typed Go, and their remaining differences are listed in the migration plan:

- organization settings, rules and the strategy hash
- execution triggers
- the scene snapshot and template variables
- deferred organization runs
- the Stash connection

The Python strategy hashes in `testdata/strategy.json` and the approval
saved in the live database still match. Fixtures that only checked Python's
loose conversions were removed.

The tag and performer updates followed. Stash-box answers and local
performers now decode into structs; the field types come from the Stash
schema. Malformed answers still fail their scene or performer. A missing tag
list or a null alias fails rather than counting as checked.

Request arguments, encoding settings and backup settings followed, so
`pyvalues.go` is gone. Encoding rules keep their stored JSON beside the typed
fields because saved hashes cover every field.

## 1. Establish the baseline

- Record the commit and working-tree diff under review. The current starting
  point is `eaae9e2` plus the uncommitted refactor that introduces typed
  operations, fingerprints and rule matching. Include the new
  `file_operation.go` when reviewing the working tree.
- Trace one settings save, one organization preview and Execute, one automatic
  run, and one interrupted run from their normal entry points. For each, identify
  who validates input, owns the transaction or reservation, and reports failure.
- Run the existing Go tests and relevant integration tests on staged plugins
  and disposable files. Save the commands and results with the review. Reuse
  earlier findings and reopen them when the relevant code or assumptions changed.

## 2. Review in risk order

Directories and paths in this table are relative to `native/dirtyplugins/internal/`.

| Area | Start with | What to look for |
| --- | --- | --- |
| Organization and file safety | In `tasks/`, start with `plan.go`, `file_operation.go`, `rules.go`, `execute.go` and `fileid_*.go`. | Follow the file ID, source identity and canonical destination from preview to the actual move. Look for repeated validation and path resolution, especially where a later read could replace the approved value. Keep collision checks, exact identity comparisons, source boundaries and space checks. |
| Shared storage and recovery | `storage/` and the callers in `tasks/sections.go`, `tasks/execute.go` and `tasks/backup.go`. | Make transaction and reservation ownership easy to see. Review stale saves, partial failures, interrupted jobs and simultaneous calls. Look for duplicate reads and verify that external calls do not hold write transactions open. |
| Settings, templates and source updates | In `tasks/`, start with `orgsettings.go`, `templates.go`, `encoding_settings.go`, `tags.go`, `performers.go` and `source.go`. Also check `protocol/protocol.go`. | Trace each Python-style conversion to a caller or stored format. Decode known shapes into Go types at the boundary. Keep variable Stash filters and genuinely open-ended metadata flexible. Check which serialization details existing approvals require and whether that code can live beside the compatibility check. |
| Dispatch, hooks and scheduling | `tasks/tasks.go`, `tasks/hooks.go`, `tasks/schedule.go`, `hub/hub.go` and `stash/connection.go`. | Check routing, context and error propagation. Follow a Scan, an Identify and a due slot through job deduplication and failure. Check the no-work path for avoidable GraphQL calls and keep ownership of automation settings clear. |
| Hub operations and packaging | In `hub/`, start with `grids.go`, `layouts.go` and `capacity*.go`. Check the repository's manifests and package tests. | Verify persisted grids and settings, partial disk-capacity results and independent plugin updates. Review package contents and launch behavior without a Python runtime, including paths and file permissions on each supported OS. |

Review the encoding design before adding worker code. Sketch how the Stash job
owns cancellation, how FFmpeg and ffprobe children exit, and when progress,
partial output and journal state are written. Walk through pause, resume,
cancel and unexpected termination. Check that the shared reservation works
with organization and that completed output and originals are handled safely.
Share process containment with the other media plugins where it has the same
contract. Keep each workflow's approvals and recovery logic with that workflow.

## 3. Decide what to simplify

- **Prefer types where the data shape is known.** Start with settings consumed
  by workers and GraphQL objects the plugin requests itself. Keep decoding,
  defaults and legacy migrations close to input. Use Go structs, standard
  library functions and ordinary errors in the feature code.
- **Remove duplicate work where it is safe.** Look for settings normalized more
  than once, repeated rule preparation and unnecessary database or GraphQL
  calls. Preserve fresh reads that check for changes between preview and
  execution. Measure any claimed improvement using a representative fixture
  and a query count, benchmark or profile.
- **Reuse code with the same guarantees.** Consolidate when callers agree on
  inputs, ownership, cancellation and errors. Keep platform-specific code small
  and focused. Check how errors reach the job status, logs and UI, especially
  when a task partly succeeds.
- **Drop incidental parity.** Keep tests for user workflows, safety invariants
  and stored data the Go version must read. Where a paired test only checks
  wording, example order or Python coercion, decide whether any caller actually
  relies on it. Replace it with a Go behavior check when that gives better
  coverage. Track any observable difference.

Prioritize data loss, incorrect moves, stranded jobs and broken upgrades first.
Next, fix duplication or coupling that makes the remaining ports harder. Defer
style-only changes that add churn. Each finding should name the file and symbol,
show evidence, explain the impact, and propose the smallest useful change with
its verification. Keep behavior changes in separate patches from mechanical
refactors so each can be validated on its own.

## 4. Verify and record decisions

| Check | Evidence to keep |
| --- | --- |
| Go code | `gofmt -l .`, `go vet ./...`, `go test ./...` and `go test -tags hubprobe ./...` from the Go module. Run race checks where the toolchain supports them when changing worker concurrency. |
| Existing data | Open an isolated SQLite snapshot with saved settings and approvals. Check reads, revision conflicts and the affected writes using the Go hub. Confirm saved output from earlier versions can still be reopened or record the user-visible fallback. |
| File work | Use disposable media to confirm approved moves, changed-file rejection, collisions, and interrupted-run recovery. For encoding and extraction, stop a real Stash job and terminate the Go parent separately. Check child processes, journal state and partial files after each. |
| Stash and packages | Run the staged integration suite against the rebuilt hub. Exercise actual install and upgrade on disposable Stash without Python for package and entry-point changes. Label cross-platform builds and vet checks separately from runtime checks. |

Use the [behavior notes in the migration plan](dirtyplugins-go-migration.md#dirtytasks-behavior-to-validate)
to track differences. For each new difference, record the scenario, old and new
outcomes, reason, and how the user can reproduce it. Mark it pending until the
user validates it. Start with the existing cases for rule examples, shortened
Windows volume IDs, directory permissions and redirected destinations.

The review is complete for a component when findings have evidence and a
disposition, safety and upgrade regressions have verified fixes, and any
remaining behavior changes are listed for user validation. Keep deferred
cleanup visible with a reason so the next port can proceed without reopening
the whole migration.
