// Package tasks runs DirtyTasks automation inside ordinary Stash calls: scene
// hooks during a Scan or Identify and a schedule check on every DirtyPlugins call.
// No process outlives the call that started it.
package tasks

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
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

// Perform runs a plan's actions. Organization, tagging, encoding and backups
// are still Python; the install probe replaces this to record each plan.
var Perform = func(conn *sql.Conn, connection map[string]any, plan Plan) (any, error) {
	return nil, fmt.Errorf("DirtyTasks cannot run %s from the Go backend yet", strings.Join(plan.Actions, ", "))
}

// Run serves the DirtyTasks operations the Go backend implements so far.
func Run(mode string, request protocol.Request, root string, log io.Writer) (any, error) {
	switch mode {
	case "sceneHook", "automation", "checkSchedules", "resolveMissedSchedules":
	default:
		return nil, fmt.Errorf("Unsupported DirtyTasks operation mode: %s", mode)
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	args, connection := request.Args, request.ServerConnection
	return storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		switch mode {
		case "sceneHook":
			return hook(conn, connection, args)
		case "automation":
			return automation(conn, connection, args, log)
		case "checkSchedules":
			return checkSchedules(conn)
		default:
			return resolveMissed(conn, connection, args["choices"], func(message string) { protocol.Log(log, 'i', message) })
		}
	})
}

// automation is the job a hook or a schedule queued. A hook's job takes the
// scenes recorded for its source; actions follow the settings at run time.
func automation(conn *sql.Conn, connection map[string]any, args map[string]any, log io.Writer) (any, error) {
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
	return Perform(conn, connection, plan)
}
