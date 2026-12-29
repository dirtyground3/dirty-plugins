// Package tasks runs DirtyTasks automation inside ordinary Stash calls: scene
// hooks during a Scan or Identify and a schedule check on every DirtyPlugins call.
// No process outlives the call that started it.
package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Plan is one automation run: the actions using its trigger and, after a Scan or
// Identify, the scenes that job changed. A Scan's also has those edited since the last one.
type Plan struct {
	Trigger   string   `json:"trigger"`
	JobID     string   `json:"jobId,omitempty"`
	StartTime string   `json:"startTime,omitempty"`
	Slot      float64  `json:"slot,omitempty"`
	Actions   []string `json:"actions"`
	Scenes    []int64  `json:"scenes"`
}

// Perform runs a plan's actions. The install probe replaces it to record plans.
var Perform = perform

func perform(conn *sql.Conn, path string, connection *stash.Connection, plan Plan, log io.Writer) (any, error) {
	results := make(map[string]any)
	var failures error
	// One failed action does not stop the others in the plan.
	record := func(key string, result any, err error) { results[key], failures = result, errors.Join(failures, err) }
	var organization []string
	for _, action := range plan.Actions {
		if action == "move" || action == "rename" {
			organization = append(organization, action)
		}
	}
	if len(organization) > 0 {
		// Moving and renaming are one organization run, as in the settings panel.
		result, err := runPlanOrganization(conn, connection, plan, organization, log)
		record("organization", result, err)
	}
	for _, action := range plan.Actions {
		switch action {
		case "backup":
			result, err := runBackup(conn, path, connection, plan.Trigger, log)
			record(action, result, err)
		case "tags", "performers":
			// Settings are read again before each action: an earlier one may have run long.
			result, err := runSource(conn, connection, action, plan.Trigger, false, plan.only(), log)
			record(action, result, err)
		}
	}
	if rules := encodingActionIDs(plan.Actions); len(rules) > 0 {
		result, err := (encodingStore{conn, connection}).encodingAutomation(plan, rules, log)
		record("encoding", result, err)
	}
	return results, failures
}

// only is the scenes a Scan or Identify recorded, even when it recorded none; a
// schedule has no list and covers the whole library.
func (p Plan) only() []int64 {
	if p.Trigger == "schedule" {
		return nil
	}
	return append([]int64{}, p.Scenes...)
}

// taskArgs are the arguments of every operation except the encoding and organization tasks.
type taskArgs struct {
	Task              string          `json:"task"`
	AutomationTrigger string          `json:"automationTrigger"`
	Force             bool            `json:"force"`
	Hook              protocol.Hook   `json:"hookContext"`
	Choices           []missedChoice  `json:"choices"`
	Source            string          `json:"source"` // a hook's recorded job
	JobID             string          `json:"jobId"`
	StartTime         string          `json:"startTime"`
	Slot              float64         `json:"slot"`
	Actions           []string        `json:"actions"`
	Section           string          `json:"section"`
	Settings          json.RawMessage `json:"settings"`
	ExpectedRevision  *int64          `json:"expectedRevision"`
}

// Run serves the DirtyTasks operations. An unsupported one never opens the database.
func Run(mode string, request protocol.Request, root string, log io.Writer) (any, error) {
	var args taskArgs
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	run := operation(mode, args, request, log)
	if run == nil {
		return nil, fmt.Errorf("Unsupported DirtyTasks operation mode: %s", mode)
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	return storage.WithDatabase(root, run)
}

// operation finds what a mode or, without one, a task runs. It returns nil for an unsupported call.
func operation(mode string, args taskArgs, request protocol.Request, log io.Writer) func(conn *sql.Conn, path string) (any, error) {
	connection := request.ServerConnection
	if args.Task == "organization" {
		switch mode {
		case "updateTags", "updatePerformers":
			action := map[string]string{"updateTags": "tags", "updatePerformers": "performers"}[mode]
			return func(conn *sql.Conn, _ string) (any, error) {
				return runSource(conn, connection, action, args.AutomationTrigger, args.Force, nil, log)
			}
		case "", "execute", "preview", "ruleSummary", "automation":
			return func(conn *sql.Conn, _ string) (any, error) {
				return runOrganization(conn, connection, mode, request, log)
			}
		}
	}
	switch mode {
	case "sceneHook":
		return func(conn *sql.Conn, _ string) (any, error) { return hook(conn, connection, args.Hook) }
	case "afterScan":
		return func(conn *sql.Conn, _ string) (any, error) {
			return afterScan(conn, connection, job{id: args.JobID, startTime: args.StartTime})
		}
	case "automation":
		return func(conn *sql.Conn, path string) (any, error) { return automation(conn, path, connection, args, log) }
	case "checkSchedules":
		return func(conn *sql.Conn, _ string) (any, error) { return checkSchedules(conn) }
	case "resolveMissedSchedules":
		return func(conn *sql.Conn, _ string) (any, error) {
			return resolveMissed(conn, connection, args.Choices, func(message string) { protocol.Log(log, 'i', message) })
		}
	case "migrationStatus":
		return func(conn *sql.Conn, _ string) (any, error) {
			status, err := migrationNotice(conn, false)
			if err != nil {
				return nil, err
			}
			if first, err := firstVisit(conn); err != nil || !first {
				return status, err
			}
			status["guide"] = true
			return status, nil
		}
	case "dismissMigrationNotice":
		return func(conn *sql.Conn, _ string) (any, error) { return migrationNotice(conn, true) }
	case "closeGuide":
		return func(conn *sql.Conn, _ string) (any, error) {
			return true, storage.PutMetadata(conn, settingsNamespace, guideClosed, true)
		}
	case "backupStatus":
		return func(conn *sql.Conn, _ string) (any, error) { return backupStatus(conn) }
	case "organizationRecoveryStatus":
		return func(conn *sql.Conn, _ string) (any, error) {
			found, err := interruptedOrganization(conn, connection)
			return map[string]any{"required": found != nil}, err
		}
	case "recoverOrganization":
		return func(conn *sql.Conn, _ string) (any, error) { return recoverOrganization(conn, connection) }
	case "getTaskSettings", "saveTaskSettings":
		return func(conn *sql.Conn, _ string) (any, error) { return taskSettings(conn, mode, args) }
	}
	switch args.Task {
	case "backup":
		return func(conn *sql.Conn, path string) (any, error) {
			return runBackup(conn, path, connection, args.AutomationTrigger, log)
		}
	case "encoding":
		return func(conn *sql.Conn, _ string) (any, error) { return runEncoding(conn, connection, request, log) }
	}
	return nil
}

// automation is the job a hook or a schedule queued. A hook's job takes the
// scenes recorded for its source; actions follow the settings at run time.
func automation(conn *sql.Conn, path string, connection *stash.Connection, args taskArgs, log io.Writer) (any, error) {
	actions, err := automatic(conn)
	if err != nil {
		return nil, err
	}
	var plan Plan
	if key := args.Source; key != "" {
		source, scenes, found, err := take(conn, key)
		if err != nil || !found {
			return map[string]any{"skipped": "nothing recorded"}, err
		}
		if scenes, err = existingScenes(connection, scenes); err != nil {
			return nil, err
		}
		plan = Plan{Trigger: source.trigger, JobID: source.id, StartTime: source.startTime, Scenes: scenes}
		for _, a := range actions {
			if a.trigger == source.trigger {
				plan.Actions = append(plan.Actions, a.key)
			}
		}
	} else if args.AutomationTrigger == "schedule" {
		plan.Trigger, plan.Slot = "schedule", args.Slot
		for _, a := range actions {
			if a.trigger == "schedule" && slices.Contains(args.Actions, a.key) {
				plan.Actions = append(plan.Actions, a.key)
			}
		}
	} else {
		return nil, fmt.Errorf("DirtyTasks automation needs a source job or a schedule")
	}
	if len(plan.Actions) == 0 {
		protocol.Log(log, 'i', "DirtyTasks has nothing to run: the actions no longer use this trigger.")
		return map[string]any{"skipped": "no actions"}, nil
	}
	detail := ""
	if plan.Scenes == nil {
		plan.Scenes = []int64{}
	} else {
		detail = fmt.Sprintf(" for %d scene(s) from %s #%s", len(plan.Scenes), title(plan.Trigger), plan.JobID)
	}
	protocol.Log(log, 'i', "DirtyTasks runs "+strings.Join(plan.Actions, ", ")+detail+".")
	return Perform(conn, path, connection, plan, log)
}
