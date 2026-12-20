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

// Plan is one automation run: the actions using its trigger and, after a Scan
// or Identify, exactly the scenes that job added or changed.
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
	var pending []string
	var err error
	var organization []string
	for _, action := range plan.Actions {
		if action == "move" || action == "rename" {
			organization = append(organization, action)
		}
	}
	if len(organization) > 0 {
		// Moving and renaming are one organization run, as in the settings panel.
		result, actionErr := runPlanOrganization(conn, connection, plan, organization, log)
		results["organization"], err = result, actionErr
	}
	for _, action := range plan.Actions {
		var actionErr error
		switch action {
		case "move", "rename":
		case "backup":
			results[action], actionErr = runBackup(conn, path, connection, plan.Trigger, log)
		case "tags", "performers":
			results[action], actionErr = runPlanSource(conn, connection, plan, action, log)
		default:
			if !strings.HasPrefix(action, "encoding:") {
				pending = append(pending, action)
			}
		}
		// One failed action does not stop the others in the plan.
		err = errors.Join(err, actionErr)
	}
	if rules := encodingActionIDs(plan.Actions); len(rules) > 0 {
		result, encodingErr := (encodingStore{conn, connection}).encodingAutomation(plan, rules, log)
		results["encoding"], err = result, errors.Join(err, encodingErr)
	}
	if len(pending) > 0 {
		return nil, errors.Join(err, fmt.Errorf("DirtyTasks cannot run %s from the Go backend yet", strings.Join(pending, ", ")))
	}
	return results, err
}

// Run serves the DirtyTasks operations the Go backend implements so far.
func Run(mode string, request protocol.Request, root string, log io.Writer) (any, error) {
	args, connection := request.Args, request.ServerConnection
	organization := args["task"] == "organization"
	if organization && mode == "" {
		mode = "execute"
	}
	switch {
	case organization && slices.Contains([]string{"updateTags", "updatePerformers", "preview", "execute", "ruleSummary", "automation"}, mode):
		mode = "organization:" + mode
	case mode == "sceneHook", mode == "automation", mode == "checkSchedules", mode == "resolveMissedSchedules",
		mode == "getTaskSettings", mode == "saveTaskSettings", mode == "backupStatus",
		mode == "organizationRecoveryStatus", mode == "recoverOrganization",
		mode == "migrationStatus", mode == "dismissMigrationNotice":
	case args["task"] == "backup":
		mode = "backup"
	case args["task"] == "encoding":
		mode = "encoding"
	default:
		return nil, fmt.Errorf("Unsupported DirtyTasks operation mode: %s", mode)
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	return storage.WithDatabase(root, func(conn *sql.Conn, path string) (any, error) {
		switch mode {
		case "sceneHook":
			return hook(conn, connection, args)
		case "automation":
			return automation(conn, path, connection, args, log)
		case "checkSchedules":
			return checkSchedules(conn)
		case "resolveMissedSchedules":
			return resolveMissed(conn, connection, args["choices"], func(message string) { protocol.Log(log, 'i', message) })
		case "migrationStatus", "dismissMigrationNotice":
			return migrationNotice(conn, mode == "dismissMigrationNotice")
		case "backupStatus":
			return backupStatus(conn)
		case "encoding":
			return runEncoding(conn, connection, args, log)
		case "backup":
			trigger, _ := args["automationTrigger"].(string)
			return runBackup(conn, path, connection, trigger, log)
		case "organization:updateTags", "organization:updatePerformers":
			return runSourceTask(conn, connection, strings.TrimPrefix(mode, "organization:"), args, log)
		case "organization:preview", "organization:execute", "organization:ruleSummary", "organization:automation":
			return runOrganization(conn, connection, strings.TrimPrefix(mode, "organization:"), args, log)
		case "organizationRecoveryStatus":
			found, err := interruptedOrganization(conn, connection)
			return map[string]any{"required": found != nil}, err
		case "recoverOrganization":
			return recoverOrganization(conn, connection)
		default:
			return taskSettings(conn, mode, args)
		}
	})
}

// automation is the job a hook or a schedule queued. A hook's job takes the
// scenes recorded for its source; actions follow the settings at run time.
func automation(conn *sql.Conn, path string, connection *stash.Connection, args map[string]any, log io.Writer) (any, error) {
	actions, err := automatic(conn)
	if err != nil {
		return nil, err
	}
	var plan Plan
	if key, _ := args["source"].(string); key != "" {
		source, scenes, found, err := take(conn, key)
		if err != nil || !found {
			return map[string]any{"skipped": "nothing recorded"}, err
		}
		plan = Plan{Trigger: source.trigger, JobID: source.id, StartTime: source.startTime, Scenes: scenes}
		for _, a := range actions {
			if a.trigger == source.trigger {
				plan.Actions = append(plan.Actions, a.key)
			}
		}
	} else if args["automationTrigger"] == "schedule" {
		plan.Trigger = "schedule"
		slot, _ := args["slot"].(json.Number)
		plan.Slot, _ = slot.Float64()
		requested, _ := args["actions"].([]any)
		for _, a := range actions {
			for _, key := range requested {
				if key == a.key && a.trigger == "schedule" {
					plan.Actions = append(plan.Actions, a.key)
				}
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
