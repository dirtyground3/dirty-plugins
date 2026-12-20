package tasks

import (
	"database/sql"
	"io"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// sourceUpdate is one of the two source-driven organization actions.
type sourceUpdate struct {
	action   string // tags or performers
	enabled  bool
	endpoint string
	mode     string
}

func readSourceUpdate(conn *sql.Conn, action string) (sourceUpdate, string, error) {
	settings, err := readOrganization(conn)
	if err != nil {
		return sourceUpdate{}, "", err
	}
	execution, err := readExecution(conn)
	if err != nil {
		return sourceUpdate{}, "", err
	}
	update := sourceUpdate{action: action, enabled: settings.TagUpdateEnabled, endpoint: settings.TaggerEndpoint, mode: settings.TagUpdateMode}
	if action == "performers" {
		update.enabled, update.endpoint, update.mode = settings.PerformerUpdateEnabled, settings.PerformerEndpoint, settings.PerformerUpdateMode
	}
	return update, execution.Triggers[action], nil
}

func (u sourceUpdate) run(conn *sql.Conn, connection *stash.Connection, force bool, only []int64, log io.Writer) (map[string]any, error) {
	if u.action == "performers" {
		return updatePerformers(conn, connection, u.endpoint, u.mode, force, log)
	}
	return updateSceneTags(conn, connection, u.endpoint, u.mode, force, only, log)
}

// ExitCode reports a task whose updates all failed as a failed Stash job: a
// result, or any action of a plan, with failures and nothing completed.
func ExitCode(output any) int {
	result, _ := output.(map[string]any)
	failed := func(value map[string]any) bool {
		failures, _ := value["failed"].(int)
		completed, _ := value["completed"].(int)
		return failures > 0 && completed == 0
	}
	if failed(result) {
		return 1
	}
	for _, value := range result {
		if action, ok := value.(map[string]any); ok && failed(action) {
			return 1
		}
	}
	return 0
}

// runSourceTask is the updateTags or updatePerformers task: queued by the settings
// panel to refresh now, or by the Python backend's automation.
func runSourceTask(conn *sql.Conn, connection *stash.Connection, mode string, args map[string]any, log io.Writer) (any, error) {
	action := map[string]string{"updateTags": "tags", "updatePerformers": "performers"}[mode]
	update, scheduled, err := readSourceUpdate(conn, action)
	if err != nil {
		return nil, err
	}
	if trigger, _ := args["automationTrigger"].(string); trigger != "" && trigger != scheduled {
		return map[string]any{"skipped": true, "reason": "Running strategy changed before the task started."}, nil
	}
	if !update.enabled || update.endpoint == "" {
		reason := "Tag updates are disabled or no source is selected."
		if action == "performers" {
			reason = "Performer updates are disabled or no source is selected."
		}
		return map[string]any{"skipped": true, "reason": reason}, nil
	}
	force, _ := args["force"].(bool)
	return update.run(conn, connection, force, nil, log)
}

// runPlanSource runs the tags or performers action of an automation plan. A
// Scan or Identify updates the tags of exactly the scenes it recorded.
func runPlanSource(conn *sql.Conn, connection *stash.Connection, plan Plan, action string, log io.Writer) (any, error) {
	// Settings are read again before each action: an earlier one may have run long.
	update, scheduled, err := readSourceUpdate(conn, action)
	if err != nil {
		return nil, err
	}
	if scheduled != plan.Trigger {
		return map[string]any{"skipped": true, "reason": "Running strategy changed before the task started."}, nil
	}
	if !update.enabled || update.endpoint == "" {
		return map[string]any{"skipped": true, "reason": "disabled"}, nil
	}
	var only []int64
	if plan.Trigger == "scan" || plan.Trigger == "identify" {
		only = plan.Scenes
	}
	return update.run(conn, connection, false, only, log)
}
