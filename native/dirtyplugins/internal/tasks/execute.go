package tasks

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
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
		var current *reservation
		if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil {
			return err
		}
		if current != nil && (current.Kind != kind || current.Owner != owner) {
			return errFileTaskActive
		}
		return storage.PutMetadata(conn, workNamespace, "active", reservation{kind, owner})
	})
}

func releaseReservation(conn *sql.Conn, kind, owner string) error {
	return storage.Write(conn, func() error {
		var current *reservation
		if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil || current == nil ||
			current.Kind != kind || current.Owner != owner {
			return err
		}
		_, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key='active'", workNamespace)
		return err
	})
}

var pendingKeys = []string{"pendingOrganization", "pendingOrganization:scan", "pendingOrganization:identify", "pendingOrganization:schedule"}

// queuePending queues the organization runs that waited for the reservation.
func queuePending(conn *sql.Conn, connection map[string]any) error {
	for _, key := range pendingKeys {
		var raw json.RawMessage
		if err := storage.Metadata(conn, workNamespace, key, &raw); err != nil {
			return err
		}
		if len(raw) == 0 {
			continue
		}
		args, err := decodeSection(raw)
		if err != nil {
			return err
		}
		if _, err := queue(connection, organizationPrefix+" deferred automatic task", args); err != nil {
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
func deferOrganization(conn *sql.Conn, args map[string]any) error {
	key := "pendingOrganization:" + pyStr(args["automationTrigger"])
	return storage.Write(conn, func() error {
		var current map[string]any
		var raw json.RawMessage
		if err := storage.Metadata(conn, workNamespace, key, &raw); err != nil {
			return err
		}
		if len(raw) > 0 {
			var err error
			current, err = decodeSection(raw)
			if err != nil {
				return err
			}
		}
		merged := map[string]any{}
		for k, v := range args {
			merged[k] = v
		}
		actions := set(append(strList(current["actions"]), strList(args["actions"])...))
		delete(merged, "actions")
		if len(actions) > 0 {
			merged["actions"] = sortedKeys(actions)
		}
		if current != nil {
			previous, incoming := sceneIDs(current), sceneIDs(args)
			if previous == nil || incoming == nil {
				delete(merged, "scenes")
			} else {
				ids := append(previous, incoming...)
				slices.Sort(ids)
				merged["scenes"] = slices.Compact(ids)
			}
		}
		return storage.PutMetadata(conn, workNamespace, key, merged)
	})
}

func strList(value any) []string {
	var result []string
	switch items := value.(type) {
	case []any:
		for _, item := range items {
			if text, ok := item.(string); ok {
				result = append(result, text)
			}
		}
	case []string:
		result = items
	}
	return result
}

// Only an omitted scenes field means the full library. An explicit null
// can come from older deferred jobs that merged two empty lists.
func sceneIDs(args map[string]any) []int64 {
	value, present := args["scenes"]
	if !present {
		return nil
	}
	ids := []int64{}
	switch items := value.(type) {
	case []int64:
		return append(ids, items...)
	case []any:
		for _, item := range items {
			if id, ok := pyInt(item); ok {
				ids = append(ids, id)
			}
		}
	}
	return ids
}

// A single hook or scheduled job can run several actions, including moves.
// Stash may prepend its own text to the description supplied at queue time.
func mayOrganize(description string) bool {
	return strings.Contains(description, organizationPrefix) ||
		strings.Contains(description, hookPrefix) || strings.Contains(description, schedulePrefix)
}

// interruptedOrganization returns the abandoned organization reservation, only
// after Stash's queue shows no organization task running.
func interruptedOrganization(conn *sql.Conn, connection map[string]any) (*reservation, error) {
	var current *reservation
	if err := storage.Metadata(conn, workNamespace, "active", &current); err != nil || current == nil || current.Kind != "organization" {
		return nil, err
	}
	var data struct {
		JobQueue []struct {
			Status      string `json:"status"`
			Description string `json:"description"`
		} `json:"jobQueue"`
	}
	var raw map[string]json.RawMessage
	if err := call(connection, "{jobQueue{id status description}}", nil, &raw); err != nil {
		return nil, err
	}
	// Stash returns null for an empty queue. A missing field is not an answer.
	queue, present := raw["jobQueue"]
	if !present || json.Unmarshal(mustJSON(map[string]json.RawMessage{"jobQueue": queue}), &data) != nil {
		return nil, settingsError("Could not check the organization task status. Try again.")
	}
	for _, job := range data.JobQueue {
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

func recoverOrganization(conn *sql.Conn, connection map[string]any) (any, error) {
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
		err = queuePending(conn, connection)
	}
	return map[string]any{"recovered": recovered}, err
}

// withOrganization runs work while holding the file reservation. An automatic
// run that finds it taken waits as a deferred run instead of failing.
func withOrganization(conn *sql.Conn, connection map[string]any, args map[string]any, automatic bool, log io.Writer, work func() (any, error)) (any, error) {
	owner, _ := args["reservation"].(string)
	if owner == "" {
		owner = newOwner()
	}
	if err := acquire(conn, "organization", owner); err != nil {
		if !errors.Is(err, errFileTaskActive) || !automatic {
			return nil, err
		}
		if err := deferOrganization(conn, args); err != nil {
			return nil, err
		}
		protocol.Log(log, 'i', "DirtyTasks organization is waiting: another file task is using the files. "+
			"It runs when that task finishes; recover an interrupted task in DirtyTasks.")
		return map[string]any{"coalesced": true}, nil
	}
	result, err := work()
	err = errors.Join(err, releaseReservation(conn, "organization", owner), queuePending(conn, connection))
	return result, err
}

// moveFile asks Stash to move a file; a move to another source checks the sources again first.
func moveFile(connection map[string]any, operation map[string]any) (bool, error) {
	if operation["cross_source"] == true {
		roots, err := videoSources(connection)
		if err != nil {
			return false, err
		}
		n := normalizer{}
		if findSourceRoot(operation["source_path"].(string), roots, n) != operation["source"] ||
			targetError(operation["destination_root"].(string), operation["destination_folder"].(string), roots, n) != "" {
			return false, settingsError("Stash sources changed after preview. Generate a new preview.")
		}
	}
	input := map[string]any{"ids": []string{operation["file_id"].(string)}, "destination_folder": operation["destination_folder"]}
	if operation["destination_basename"] != operation["source_basename"] {
		input["destination_basename"] = operation["destination_basename"]
	}
	var data struct {
		MoveFiles bool `json:"moveFiles"`
	}
	err := call(connection, "mutation DirtyTasksMove($input: MoveFilesInput!) { moveFiles(input: $input) }", map[string]any{"input": input}, &data)
	return data.MoveFiles, err
}

func videoSources(connection map[string]any) ([]string, error) {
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

func filePath(connection map[string]any, id string) (string, error) {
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

// Both fingerprints contain four json.Number integers. Compare their exact
// digits, since adjacent file IDs and nanosecond timestamps can round to
// the same float64.
func sameFingerprint(expected []any, operation map[string]any) bool {
	actual, _ := operation["source_fingerprint"].([]any)
	return len(expected) == 4 && slices.Equal(expected, actual)
}

// executePlan applies a confirmed preview, or for automation the approved strategy.
func executePlan(conn *sql.Conn, connection map[string]any, raw map[string]any, expectedHash, expectedDigest string,
	plan map[string]any, automatic bool, log io.Writer) (map[string]any, error) {
	settings, err := normalizeOrganization(raw)
	if err != nil {
		return nil, err
	}
	digest, err := strategyHash(settings)
	if err != nil {
		return nil, err
	}
	stale := settingsError("The confirmed preview is stale. Generate and confirm a new preview.")
	if expectedHash == "" || expectedHash != digest {
		return nil, stale
	}
	var reviewed map[[3]string][]any
	overrides := map[string]any{}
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
		roots, scenes, err := librarySnapshot(connection, settings, nil)
		if err != nil {
			return nil, err
		}
		if plan, err = buildPlan(roots, scenes, raw, nil, overrides); err != nil {
			return nil, err
		}
	}
	if expectedHash != plan["strategy_hash"] {
		return nil, stale
	}
	operations := plan["operations"].([]map[string]any)
	var ready []map[string]any
	for _, operation := range operations {
		if operation["status"] == "ready" {
			ready = append(ready, operation)
		}
	}
	unreviewed, reviewedMissing := 0, 0
	if automatic {
		// Automation approves the rules for future libraries, including newly scanned
		// scenes. It is not tied to a preview's file list.
		if settings["automationMode"] == "manual" || settings["approvedStrategyHash"] != plan["strategy_hash"] {
			return nil, settingsError("The current strategy has not been approved for automation.")
		}
	} else {
		// Manual execution applies only the exact operations the user confirmed. A file
		// that was a warning or blocked at preview time, or appeared later, never moves unseen.
		var confirmed []map[string]any
		for _, operation := range ready {
			if fingerprint, ok := reviewed[operationKey(operation)]; ok && sameFingerprint(fingerprint, operation) {
				confirmed = append(confirmed, operation)
			}
		}
		unreviewed, reviewedMissing = len(ready)-len(confirmed), len(reviewed)-len(confirmed)
		ready = confirmed
	}
	summary := plan["summary"].(map[string]any)
	approval := "confirmed preview"
	if automatic {
		approval = "approved strategy"
	}
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks organization will apply %d operation(s) from the %s; %d operation(s) are not part of "+
		"the confirmed preview, %v warning(s), %v blocked, and %v unchanged.", len(ready), approval, unreviewed,
		summary["warnings"], summary["blocked"], summary["unchanged"]))
	completed, failed := []map[string]any{}, []map[string]any{}
	for i, operation := range ready {
		key := operationKey(operation)
		protocol.Log(log, 'i', fmt.Sprintf("[%d/%d] %s -> %s", i+1, len(ready), operation["source_path"], operation["destination_path"]))
		entry := map[string]any{"file_id": operation["file_id"], "source_path": operation["source_path"], "destination_path": operation["destination_path"]}
		if err := applyOperation(connection, operation, key); err != nil {
			protocol.Log(log, 'e', fmt.Sprintf("Failed %s: %v", operation["source_path"], err))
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
		"strategy_hash": plan["strategy_hash"], "plan_digest": plan["plan_digest"], "confirmed_plan_digest": confirmedDigest,
		"completed": len(completed), "failed": len(failed), "unreviewed": unreviewed, "reviewed_missing": reviewedMissing,
		"warnings": summary["warnings"], "blocked": summary["blocked"], "unchanged": summary["unchanged"],
		"operations": completed, "failures": failed,
	}, nil
}

// applyOperation rechecks one operation against Stash and the filesystem right before moving:
// a long run must not rely on its first snapshot.
func applyOperation(connection map[string]any, operation map[string]any, confirmed [3]string) error {
	current, err := filePath(connection, operation["file_id"].(string))
	if err != nil {
		return err
	}
	if current == "" || normalizePath(current) != confirmed[1] || operationKey(operation) != confirmed {
		return settingsError("The source or destination path changed after the plan was checked.")
	}
	if !sameFingerprint(sourceFingerprint(operation["source_path"].(string)), operation) {
		return settingsError("The source file changed or became inaccessible after the plan was checked.")
	}
	checked := validateDestination(operation["source_path"].(string), operation["destination_root"].(string),
		operation["source_basename"].(string), operation["destination_folder"].(string), operation["destination_basename"].(string), "ready", normalizer{})
	if checked.status != "ready" {
		return settingsError("The destination is no longer safe: " + strings.Join(checked.warnings, " "))
	}
	checkCapacity([]map[string]any{operation})
	if operation["status"] != "ready" {
		warnings := operation["warnings"].([]string)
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
func organizationActions(conn *sql.Conn, settings map[string]any, trigger string, scheduled []string) ([]string, error) {
	execution, err := readSection(conn, "execution")
	if err != nil {
		return nil, err
	}
	triggers, err := executionSettings(execution, false)
	if err != nil {
		return nil, err
	}
	var actions []string
	for _, key := range []string{"move", "rename"} {
		if (trigger != "schedule" || slices.Contains(scheduled, key)) && settings[key+"Enabled"] == true && triggers[key] == trigger {
			actions = append(actions, key)
		}
	}
	return actions, nil
}

// organizationAutomation applies the approved strategy after a Scan, an Identify or
// on schedule. After a Scan or Identify it plans exactly the scenes it recorded.
func organizationAutomation(conn *sql.Conn, connection map[string]any, trigger string, scheduled []string, scenes []int64, log io.Writer) (any, error) {
	raw, err := readOrganization(conn)
	if err != nil {
		return nil, err
	}
	settings, err := normalizeOrganization(raw)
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
	actions, err := organizationActions(conn, settings, trigger, scheduled)
	if err != nil {
		return nil, err
	}
	if len(actions) == 0 {
		return skip(fmt.Sprintf("DirtyTasks organization has no enabled actions for the %s trigger.", trigger))
	}
	approved := settings["approvedStrategyHash"].(string)
	if approved == "" {
		return skip("DirtyTasks organization skipped automation because this strategy has not been approved.")
	}
	snapshot := map[string]any{}
	for key, value := range settings {
		snapshot[key] = value
	}
	for _, action := range []string{"move", "rename"} {
		snapshot[action+"Enabled"] = settings[action+"Enabled"] == true && slices.Contains(actions, action)
	}
	roots, rows, err := librarySnapshot(connection, snapshot, scenes)
	if err != nil {
		return nil, err
	}
	plan, err := buildPlan(roots, rows, settings, actions, nil)
	if err != nil {
		return nil, err
	}
	if approved != plan["strategy_hash"] {
		return skip("DirtyTasks organization skipped automation because the saved settings no longer match the approved strategy.")
	}
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks organization is applying the strategy approved for completed %s jobs.", trigger))
	return executePlan(conn, connection, settings, approved, "", plan, true, log)
}

// runOrganization serves the organization task and its operations.
func runOrganization(conn *sql.Conn, connection map[string]any, mode string, args map[string]any, log io.Writer) (any, error) {
	switch mode {
	case "ruleSummary":
		settings, _ := args["settings"].(map[string]any)
		action, _ := args["action"].(string)
		return ruleSummary(connection, settings, action, args["seed"])
	case "preview":
		settings, ok := args["settings"].(map[string]any)
		if !ok {
			var err error
			if settings, err = readOrganization(conn); err != nil {
				return nil, err
			}
		}
		return previewPlan(conn, connection, settings, args["overrides"])
	case "execute":
		return withOrganization(conn, connection, args, false, log, func() (any, error) {
			settings, err := readOrganization(conn)
			if err != nil {
				return nil, err
			}
			hash, _ := args["expectedStrategyHash"].(string)
			digest, _ := args["expectedPlanDigest"].(string)
			return executePlan(conn, connection, settings, hash, digest, nil, false, log)
		})
	case "automation":
		trigger := strings.ToLower(pyStrip(pyStr(orEmpty(args["automationTrigger"]))))
		if trigger != "scan" && trigger != "identify" && trigger != "schedule" {
			return nil, settingsError("DirtyTasks organization automation requires a Scan, Identify or schedule trigger")
		}
		return withOrganization(conn, connection, args, true, log, func() (any, error) {
			return organizationAutomation(conn, connection, trigger, strList(args["actions"]), sceneIDs(args), log)
		})
	}
	return nil, fmt.Errorf("Unsupported DirtyTasks organization operation mode: %s", mode)
}

// runPlanOrganization runs a plan's move and rename actions as one organization run.
func runPlanOrganization(conn *sql.Conn, connection map[string]any, plan Plan, actions []string, log io.Writer) (any, error) {
	args := map[string]any{"task": "organization", "mode": "automation", "automationTrigger": plan.Trigger, "actions": actions}
	if plan.Trigger == "scan" || plan.Trigger == "identify" {
		args["scenes"] = plan.Scenes
	}
	return withOrganization(conn, connection, args, true, log, func() (any, error) {
		return organizationAutomation(conn, connection, plan.Trigger, actions, sceneIDs(args), log)
	})
}
