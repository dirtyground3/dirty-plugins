package tasks

import (
	"cmp"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	workNamespace      = "dirtyTasks.work"
	organizationPrefix = "DirtyTasks: organization:"
	hookPrefix         = "DirtyTasks: after "
	schedulePrefix     = "DirtyTasks: scheduled "
)

var errFileTaskActive = errors.New("Another file task is active. Finish, cancel, or recover it before starting this task.")

type reservation struct {
	Kind  string `json:"kind"`
	Owner string `json:"owner"`
}

func newOwner() string {
	var raw [16]byte
	rand.Read(raw[:])
	return hex.EncodeToString(raw[:])
}

// acquire takes the durable file reservation that coordinates organization with
// encoding workers. The holder may take it again.
func acquire(conn *sql.Conn, kind, owner string) error {
	return storage.Write(conn, func() error {
		return writeReservation(conn, reservation{kind, owner})
	})
}

// writeReservation acquires file work within an existing write transaction.
func writeReservation(conn *sql.Conn, wanted reservation) error {
	var current *reservation
	if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil {
		return err
	}
	if current != nil && *current != wanted {
		return errFileTaskActive
	}
	return storage.PutMetadata(conn, workNamespace, "active", wanted)
}

func releaseReservation(conn *sql.Conn, kind, owner string) error {
	return storage.Write(conn, func() error {
		return deleteReservation(conn, reservation{kind, owner})
	})
}

// deleteReservation releases only the specified owner within a write transaction.
func deleteReservation(conn *sql.Conn, owner reservation) error {
	var current *reservation
	if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil || current == nil || *current != owner {
		return err
	}
	_, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key='active'", workNamespace)
	return err
}

var pendingKeys = []string{"pendingOrganization", "pendingOrganization:scan", "pendingOrganization:identify", "pendingOrganization:schedule"}

// organizationRun is an automatic organization run: its trigger, the actions
// due and, after a Scan or Identify, the scenes it recorded. Nil scenes plan
// the whole library. A run that waits for the reservation is stored as is.
type organizationRun struct {
	Trigger string   `json:"automationTrigger"`
	Actions []string `json:"actions,omitzero"`
	Scenes  []int64  `json:"scenes,omitzero"`
}

// A scenes field that is present, even empty or null, never selects the whole
// library: Stash can turn an empty list into null.
func (run *organizationRun) UnmarshalJSON(data []byte) error {
	type plain organizationRun
	var value struct {
		plain
		Scenes json.RawMessage `json:"scenes"`
	}
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	*run = organizationRun(value.plain)
	if len(value.Scenes) > 0 {
		if err := json.Unmarshal(value.Scenes, &run.Scenes); err != nil {
			return err
		}
		if run.Scenes == nil {
			run.Scenes = []int64{}
		}
	}
	return nil
}

// union merges two lists into sorted distinct values, never nil.
func union[T cmp.Ordered](a, b []T) []T {
	out := make([]T, 0, len(a)+len(b))
	out = append(append(out, a...), b...)
	slices.Sort(out)
	return slices.Compact(out)
}

func (run organizationRun) args() map[string]any {
	args := map[string]any{"task": "organization", "mode": "automation", "automationTrigger": run.Trigger}
	if run.Actions != nil {
		args["actions"] = run.Actions
	}
	if run.Scenes != nil {
		args["scenes"] = run.Scenes
	}
	return args
}

// queuePending queues the organization runs that waited for the reservation.
func queuePending(conn *sql.Conn, connection *stash.Connection) error {
	for _, key := range pendingKeys {
		var raw json.RawMessage
		if err := storage.Metadata(conn, workNamespace, key, &raw); err != nil {
			return err
		}
		if len(raw) == 0 {
			continue
		}
		var run organizationRun
		if err := decodeJSON(raw, &run); err != nil {
			return err
		}
		if _, err := queue(connection, organizationPrefix+" deferred automatic task", run.args()); err != nil {
			return err
		}
		if err := storage.Write(conn, func() error {
			var again json.RawMessage
			if err := storage.Metadata(conn, workNamespace, key, &again); err != nil || string(again) != string(raw) {
				return err
			}
			_, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key=?", workNamespace, key)
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

// deferOrganization keeps an automatic run that found the files in use. Waiting
// runs of one trigger add up to one run: their actions, and their scenes unless
// one of them covers every scene.
func deferOrganization(conn *sql.Conn, run organizationRun) error {
	key := "pendingOrganization:" + run.Trigger
	return storage.Write(conn, func() error {
		var raw json.RawMessage
		if err := storage.Metadata(conn, workNamespace, key, &raw); err != nil {
			return err
		}
		if len(raw) > 0 {
			var waiting organizationRun
			if err := decodeJSON(raw, &waiting); err != nil {
				return err
			}
			if run.Actions != nil || waiting.Actions != nil {
				run.Actions = union(waiting.Actions, run.Actions)
			}
			if waiting.Scenes == nil || run.Scenes == nil {
				run.Scenes = nil
			} else {
				run.Scenes = union(waiting.Scenes, run.Scenes)
			}
		}
		return storage.PutMetadata(conn, workNamespace, key, run)
	})
}

// A single hook or scheduled job can run several actions, including moves.
// Stash may prepend its own text to the description supplied at queue time.
func mayOrganize(description string) bool {
	return strings.Contains(description, organizationPrefix) ||
		strings.Contains(description, hookPrefix) || strings.Contains(description, schedulePrefix)
}

// interruptedOrganization returns the abandoned organization reservation, only
// after Stash's queue shows no organization task running.
func interruptedOrganization(conn *sql.Conn, connection *stash.Connection) (*reservation, error) {
	var current *reservation
	if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil || current == nil || current.Kind != "organization" {
		return nil, err
	}
	var jobs []struct {
		Status      string `json:"status"`
		Description string `json:"description"`
	}
	var raw map[string]json.RawMessage
	if err := call(connection, "{jobQueue{id status description}}", nil, &raw); err != nil {
		return nil, err
	}
	// Stash returns null for an empty queue. A missing field is not an answer.
	queue, present := raw["jobQueue"]
	if !present || json.Unmarshal(queue, &jobs) != nil {
		return nil, settingsError("Could not check the organization task status. Try again.")
	}
	for _, job := range jobs {
		if !slices.Contains([]string{"FINISHED", "FAILED", "CANCELLED"}, job.Status) && mayOrganize(job.Description) {
			return nil, nil
		}
	}
	var again *reservation
	if err := storage.Metadata(conn, workNamespace, "active", &again); err != nil || again == nil || *again != *current {
		return nil, err
	}
	return current, nil
}

func recoverOrganization(conn *sql.Conn, connection *stash.Connection) (any, error) {
	expected, err := interruptedOrganization(conn, connection)
	if err != nil || expected == nil {
		return map[string]any{"recovered": false}, err
	}
	recovered := false
	err = storage.Write(conn, func() error {
		var current *reservation
		if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil || current == nil || *current != *expected {
			return err
		}
		_, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key='active'", workNamespace)
		recovered = err == nil
		return err
	})
	if err == nil && recovered {
		err = errors.Join(queuePending(conn, connection), encodingStore{conn, connection}.queueWaitingAutomatic())
	}
	return map[string]any{"recovered": recovered}, err
}

// withOrganization runs work while holding the file reservation. An automatic
// run that finds it taken waits as a deferred run instead of failing.
func withOrganization(conn *sql.Conn, connection *stash.Connection, automatic *organizationRun, log io.Writer, work func() (any, error)) (any, error) {
	owner := newOwner()
	if err := acquireOrganization(conn, connection, owner, log); err != nil {
		if !errors.Is(err, errFileTaskActive) || automatic == nil {
			return nil, err
		}
		if err := deferOrganization(conn, *automatic); err != nil {
			return nil, err
		}
		protocol.Log(log, 'i', "DirtyTasks organization is waiting: another file task is using the files. "+
			"It runs when that task finishes; recover an interrupted task in DirtyTasks.")
		return map[string]any{"coalesced": true}, nil
	}
	result, err := work()
	err = errors.Join(err, releaseReservation(conn, "organization", owner), queuePending(conn, connection),
		encodingStore{conn, connection}.queueWaitingAutomatic())
	return result, err
}

// acquireOrganization takes the file reservation. An encoding run that no Stash
// task runs is paused rather than blocking organization.
func acquireOrganization(conn *sql.Conn, connection *stash.Connection, owner string, log io.Writer) error {
	err := acquire(conn, "organization", owner)
	if !errors.Is(err, errFileTaskActive) {
		return err
	}
	parked, parkErr := encodingStore{conn, connection}.releaseStranded()
	if parkErr != nil || parked == nil {
		// Without a reliable answer from Stash, or if the run changed meanwhile, it keeps the files.
		return err
	}
	started := time.Unix(int64(parked.Created), 0).Format("2006-01-02 15:04")
	switch parked.Status {
	case runRecovery:
		protocol.Log(log, 'i', "DirtyTasks stopped the encoding run started "+started+". Retry temporary file cleanup under Encoding.")
	case runCancelled:
		protocol.Log(log, 'i', "DirtyTasks cancelled the interrupted encoding run started "+started+".")
	default:
		protocol.Log(log, 'i', "DirtyTasks paused the encoding run started "+started+", which no Stash task was running, "+
			"so organization can use the files. Resume or cancel it under Encoding.")
	}
	return acquire(conn, "organization", owner)
}

// moveFile asks Stash to move a file; a move to another source checks the sources again first.
func moveFile(connection *stash.Connection, operation *fileOperation) (bool, error) {
	if operation.crossesSources() {
		roots, err := videoSources(connection)
		if err != nil {
			return false, err
		}
		n := normalizer{}
		if findSourceRoot(operation.SourcePath, roots, n) != operation.Source ||
			targetError(operation.DestinationRoot, operation.DestinationFolder, roots, n) != "" {
			return false, settingsError("Stash sources changed after preview. Generate a new preview.")
		}
	}
	input := map[string]any{"ids": []string{operation.FileID}, "destination_folder": operation.DestinationFolder}
	if operation.DestinationBasename != operation.SourceBasename {
		input["destination_basename"] = operation.DestinationBasename
	}
	var data struct {
		MoveFiles bool `json:"moveFiles"`
	}
	err := call(connection, "mutation DirtyTasksMove($input: MoveFilesInput!) { moveFiles(input: $input) }", map[string]any{"input": input}, &data)
	return data.MoveFiles, err
}

func videoSources(connection *stash.Connection) ([]string, error) {
	var config struct {
		Configuration struct {
			General struct {
				Stashes []struct {
					Path         string `json:"path"`
					ExcludeVideo bool   `json:"excludeVideo"`
				} `json:"stashes"`
			} `json:"general"`
		} `json:"configuration"`
	}
	if err := call(connection, "query DirtyTasksSources { configuration { general { stashes { path excludeVideo } } } }", nil, &config); err != nil {
		return nil, err
	}
	roots := []string{}
	for _, stash := range config.Configuration.General.Stashes {
		if stash.Path != "" && !stash.ExcludeVideo {
			roots = append(roots, stash.Path)
		}
	}
	return roots, nil
}

func filePath(connection *stash.Connection, id string) (string, error) {
	var data struct {
		FindFiles struct {
			Files []struct {
				ID   string `json:"id"`
				Path string `json:"path"`
			} `json:"files"`
		} `json:"findFiles"`
	}
	err := call(connection, "query DirtyTasksFile($ids:[ID!]) { findFiles(ids:$ids) { files { id path } } }",
		map[string]any{"ids": []string{id}}, &data)
	for _, file := range data.FindFiles.Files {
		if file.ID == id {
			return file.Path, err
		}
	}
	return "", err
}

// Keep the checked paths for the whole run. Resolving a link again after
// another move must not grant approval to a different destination.
type confirmedMove struct {
	operation *fileOperation
	key       operationKey
}

// executePlan applies a confirmed preview, or for automation the approved strategy.
func executePlan(conn *sql.Conn, connection *stash.Connection, settings organizationSettings, expectedHash, expectedDigest string,
	plan *organizationPlan, automatic bool, log io.Writer) (map[string]any, error) {
	digest, err := strategyHash(settings)
	if err != nil {
		return nil, err
	}
	stale := settingsError("The confirmed preview is stale. Generate and confirm a new preview.")
	if expectedHash == "" || expectedHash != digest {
		return nil, stale
	}
	var reviewed map[operationKey]fileFingerprint
	var overrides map[string]string
	if !automatic {
		reviewed, overrides, err = loadReviewedPlan(conn, expectedDigest, expectedHash)
		if err != nil {
			return nil, err
		}
		if reviewed == nil {
			return nil, settingsError("The confirmed preview could not be found. Generate and confirm a new preview before running.")
		}
	}
	if plan == nil {
		plan, err = buildPlan(connection, settings, nil, nil, overrides)
		if err != nil {
			return nil, err
		}
	}
	if expectedHash != plan.StrategyHash {
		return nil, stale
	}
	if automatic && settings.ApprovedStrategyHash != plan.StrategyHash {
		return nil, settingsError("The current strategy has not been approved for automation.")
	}
	ready := make([]confirmedMove, 0, plan.Summary.Ready)
	unreviewed, reviewedMissing := 0, 0
	for _, op := range plan.Operations {
		if op.Status != "ready" {
			continue
		}
		key := op.key()
		if !automatic {
			if fingerprint, ok := reviewed[key]; !ok || fingerprint != op.Fingerprint {
				unreviewed++
				continue
			}
		}
		ready = append(ready, confirmedMove{op, key})
	}
	if !automatic {
		reviewedMissing = len(reviewed) - len(ready)
	}
	summary := plan.Summary
	approval := "confirmed preview"
	if automatic {
		approval = "approved strategy"
	}
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks organization will apply %d operation(s) from the %s; %d operation(s) are not part of "+
		"the confirmed preview, %v warning(s), %v blocked, and %v unchanged.", len(ready), approval, unreviewed,
		summary.Warnings, summary.Blocked, summary.Unchanged))
	completed, failed := []map[string]any{}, []map[string]any{}
	for i, move := range ready {
		operation := move.operation
		protocol.Log(log, 'i', fmt.Sprintf("[%d/%d] %s -> %s", i+1, len(ready), operation.SourcePath, operation.DestinationPath))
		entry := map[string]any{"file_id": operation.FileID, "source_path": operation.SourcePath, "destination_path": operation.DestinationPath}
		if err := applyOperation(connection, move); err != nil {
			protocol.Log(log, 'e', fmt.Sprintf("Failed %s: %v", operation.SourcePath, err))
			entry["error"] = err.Error()
			failed = append(failed, entry)
		} else {
			completed = append(completed, entry)
		}
		reportProgress(log, float64(i+1)/float64(max(len(ready), 1)))
	}
	reportProgress(log, 1)
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks organization finished: %d completed, %d failed.", len(completed), len(failed)))
	confirmedDigest := expectedDigest
	if automatic {
		confirmedDigest = ""
	}
	return map[string]any{
		"strategy_hash": plan.StrategyHash, "plan_digest": plan.PlanDigest, "confirmed_plan_digest": confirmedDigest,
		"completed": len(completed), "failed": len(failed), "unreviewed": unreviewed, "reviewed_missing": reviewedMissing,
		"warnings": summary.Warnings, "blocked": summary.Blocked, "unchanged": summary.Unchanged,
		"operations": completed, "failures": failed,
	}, nil
}

// applyOperation rechecks one operation against Stash and the filesystem right before moving:
// a long run must not rely on its first snapshot.
func applyOperation(connection *stash.Connection, move confirmedMove) error {
	operation, confirmed := move.operation, move.key
	current, err := filePath(connection, operation.FileID)
	if err != nil {
		return err
	}
	if current == "" || normalizePath(current) != confirmed.source || operation.key() != confirmed {
		return settingsError("The source or destination path changed after the plan was checked.")
	}
	if currentFile, err := sourceFingerprint(operation.SourcePath); err != nil || currentFile != operation.Fingerprint {
		return settingsError("The source file changed or became inaccessible after the plan was checked.")
	}
	checked := validateDestination(operation.SourcePath, operation.DestinationRoot,
		operation.SourceBasename, operation.DestinationFolder, operation.DestinationBasename, "ready", normalizer{})
	if checked.status != "ready" {
		return settingsError("The destination is no longer safe: " + strings.Join(checked.warnings, " "))
	}
	checkCapacity([]*fileOperation{operation})
	if operation.Status != "ready" {
		warnings := operation.Warnings
		return settingsError(warnings[len(warnings)-1])
	}
	moved, err := moveFile(connection, operation)
	if err != nil {
		return err
	}
	if !moved {
		return settingsError("Stash did not confirm the move.")
	}
	return nil
}

// organizationActions are the enabled move and rename actions using trigger; a
// schedule names the actions whose slot is due.
func organizationActions(conn *sql.Conn, settings organizationSettings, trigger string, scheduled []string) ([]string, error) {
	execution, err := readExecution(conn)
	if err != nil {
		return nil, err
	}
	var actions []string
	for key, enabled := range map[string]bool{"move": settings.MoveEnabled, "rename": settings.RenameEnabled} {
		if enabled && execution.Triggers[key] == trigger && (trigger != "schedule" || slices.Contains(scheduled, key)) {
			actions = append(actions, key)
		}
	}
	slices.Sort(actions)
	return actions, nil
}

// organizationAutomation applies the approved strategy after a Scan, an Identify or
// on schedule. After a Scan or Identify it plans exactly the scenes it recorded.
func organizationAutomation(conn *sql.Conn, connection *stash.Connection, run organizationRun, log io.Writer) (any, error) {
	trigger, scenes := run.Trigger, run.Scenes
	settings, err := readOrganization(conn)
	if err != nil {
		return nil, err
	}
	skip := func(message string) (any, error) {
		protocol.Log(log, 'i', message)
		return map[string]any{"skipped": true, "reason": message}, nil
	}
	if scenes != nil && len(scenes) == 0 {
		return skip("DirtyTasks organization has no recorded scenes to process.")
	}
	actions, err := organizationActions(conn, settings, trigger, run.Actions)
	if err != nil {
		return nil, err
	}
	if len(actions) == 0 {
		return skip(fmt.Sprintf("DirtyTasks organization has no enabled actions for the %s trigger.", trigger))
	}
	approved := settings.ApprovedStrategyHash
	if approved == "" {
		return skip("DirtyTasks organization skipped automation because this strategy has not been approved.")
	}
	plan, err := buildPlan(connection, settings, scenes, actions, nil)
	if err != nil {
		return nil, err
	}
	if approved != plan.StrategyHash {
		return skip("DirtyTasks organization skipped automation because the saved settings no longer match the approved strategy.")
	}
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks organization is applying the strategy approved for completed %s jobs.", trigger))
	return executePlan(conn, connection, settings, approved, "", plan, true, log)
}

// runOrganization serves the organization task and its operations.
func runOrganization(conn *sql.Conn, connection *stash.Connection, mode string, args map[string]any, log io.Writer) (any, error) {
	switch mode {
	case "ruleSummary", "preview":
		// The panel plans its unsaved draft; a preview without one plans the saved settings.
		var settings organizationSettings
		var err error
		if draft, ok := args["settings"].(map[string]any); ok {
			settings, err = parseOrganization(mustJSON(draft))
		} else if mode == "preview" {
			settings, err = readOrganization(conn)
		} else {
			settings, err = parseOrganization(nil)
		}
		if err != nil {
			return nil, err
		}
		if mode == "preview" {
			return previewPlan(conn, connection, settings, args["overrides"])
		}
		action, _ := args["action"].(string)
		return ruleSummary(connection, settings, action, args["seed"])
	case "execute":
		return withOrganization(conn, connection, nil, log, func() (any, error) {
			settings, err := readOrganization(conn)
			if err != nil {
				return nil, err
			}
			hash, _ := args["expectedStrategyHash"].(string)
			digest, _ := args["expectedPlanDigest"].(string)
			return executePlan(conn, connection, settings, hash, digest, nil, false, log)
		})
	case "automation":
		var run organizationRun
		if err := decodeArgument(args, &run); err != nil {
			return nil, settingsError("Invalid DirtyTasks organization automation arguments.")
		}
		run.Trigger = strings.ToLower(strings.TrimSpace(run.Trigger))
		if run.Trigger != "scan" && run.Trigger != "identify" && run.Trigger != "schedule" {
			return nil, settingsError("DirtyTasks organization automation requires a Scan, Identify or schedule trigger")
		}
		return withOrganization(conn, connection, &run, log, func() (any, error) {
			return organizationAutomation(conn, connection, run, log)
		})
	}
	return nil, fmt.Errorf("Unsupported DirtyTasks organization operation mode: %s", mode)
}

// runPlanOrganization runs a plan's move and rename actions as one organization run.
func runPlanOrganization(conn *sql.Conn, connection *stash.Connection, plan Plan, actions []string, log io.Writer) (any, error) {
	run := organizationRun{Trigger: plan.Trigger, Actions: actions}
	if plan.Trigger == "scan" || plan.Trigger == "identify" {
		run.Scenes = slices.Clone(plan.Scenes)
		if run.Scenes == nil {
			run.Scenes = []int64{}
		}
	}
	return withOrganization(conn, connection, &run, log, func() (any, error) {
		return organizationAutomation(conn, connection, run, log)
	})
}
