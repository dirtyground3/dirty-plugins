package tasks

import (
	"database/sql"
	"io"
	"strings"
)

// asBool is the Python backend's as_bool: booleans, common words, and other values by truth.
func asBool(value any, fallback bool) bool {
	switch v := value.(type) {
	case bool:
		return v
	case nil:
		return fallback
	case string:
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "true", "1", "yes", "on":
			return true
		case "false", "0", "no", "off":
			return false
		}
	}
	return truthy(value)
}

// sourceUpdate is one of the two source-driven organization actions.
type sourceUpdate struct {
	action   string // tags or performers
	enabled  bool
	endpoint string
	mode     string
}

func readSourceUpdate(conn *sql.Conn, action string) (sourceUpdate, string, error) {
	organization, err := readSection(conn, "organization")
	if err != nil {
		return sourceUpdate{}, "", err
	}
	execution, err := readSection(conn, "execution")
	if err != nil {
		return sourceUpdate{}, "", err
	}
	triggers, err := executionSettings(execution, false)
	if err != nil {
		return sourceUpdate{}, "", err
	}
	prefix := map[string]string{"tags": "tag", "performers": "performer"}[action]
	endpointKey := map[string]string{"tags": "taggerEndpoint", "performers": "performerEndpoint"}[action]
	update := sourceUpdate{action: action, enabled: asBool(organization[prefix+"UpdateEnabled"], false), mode: "merge"}
	if endpoint, ok := organization[endpointKey].(string); ok {
		update.endpoint = pyStrip(endpoint)
	}
	if mode := organization[prefix+"UpdateMode"]; mode == "merge" || mode == "replace" {
		update.mode = mode.(string)
	}
	return update, triggers[action].(string), nil
}

func (u sourceUpdate) run(conn *sql.Conn, connection map[string]any, force bool, only []int64, log io.Writer) (map[string]any, error) {
	if u.action == "performers" {
		return updatePerformers(conn, connection, u.endpoint, u.mode, force, log)
	}
	return updateSceneTags(conn, connection, u.endpoint, u.mode, force, only, log)
}

// ExitCode reports a task whose updates all failed as a failed Stash job, like the
// Python backend: a result, or any action of a plan, with failures and nothing completed.
func ExitCode(output any) int {
	result, _ := output.(map[string]any)
	failed := func(value map[string]any) bool { return truthy(value["failed"]) && !truthy(value["completed"]) }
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
func runSourceTask(conn *sql.Conn, connection map[string]any, mode string, args map[string]any, log io.Writer) (any, error) {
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
	return update.run(conn, connection, asBool(args["force"], false), nil, log)
}

// runPlanSource runs the tags or performers action of an automation plan. A
// Scan or Identify updates the tags of exactly the scenes it recorded.
func runPlanSource(conn *sql.Conn, connection map[string]any, plan Plan, action string, log io.Writer) (any, error) {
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
