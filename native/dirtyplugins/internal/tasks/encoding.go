package tasks

import (
	"database/sql"
	"io"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// encodingArgs are the arguments the panel and queued steps send.
type encodingArgs struct {
	Mode              string   `json:"mode"`
	ID                string   `json:"id"`
	Page              int      `json:"page"`
	Automatic         bool     `json:"automatic"`
	ExcludedScenes    []any    `json:"excludedScenes"`
	ActionID          string   `json:"actionId"`
	Confirmed         bool     `json:"confirmed"`
	Retry             bool     `json:"retry"`
	Trigger           string   `json:"trigger"`
	AutomationTrigger string   `json:"automationTrigger"`
	RuleIDs           []string `json:"ruleIds"`
	Scenes            []int64  `json:"scenes"`
}

// runEncoding serves encoding previews, status views and run controls.
func runEncoding(conn *sql.Conn, connection *stash.Connection, args map[string]any, log io.Writer) (any, error) {
	var request encodingArgs
	if err := decodeArgument(args, &request); err != nil {
		return nil, encodingError("Invalid encoding arguments.")
	}
	s := encodingStore{conn, connection}
	switch request.Mode {
	case "capabilities":
		return s.capabilities()
	case "preview":
		return s.queuePreview(request.Automatic)
	case "plan":
		return s.planPreview(request.ID, log)
	case "startRun":
		excluded := make([]string, len(request.ExcludedScenes))
		for i, id := range request.ExcludedScenes {
			excluded[i] = pyStr(id)
		}
		return s.startRun(request.ID, excluded, "")
	case "worker":
		return s.worker(request.ID, log)
	case "finalize":
		return s.finalize(request.ID, log)
	case "makePrimary", "deleteOriginals":
		return s.queueFileAction(request.ID, request.Mode, request.Confirmed, request.Retry)
	case "runFileAction":
		return s.runFileAction(request.ID, request.ActionID, log)
	case "pendingAutomatic":
		return s.evaluateEncoding(request.Trigger, request.AutomationTrigger, request.RuleIDs, request.Scenes, log)
	case "listRuns":
		return listRuns(conn)
	case "latestPreview":
		rules, err := readEncodingRules(conn)
		if err != nil {
			return nil, err
		}
		return latestPreview(conn, rules)
	case "getPreview":
		preview, err := s.preview(request.ID)
		if err != nil {
			return nil, err
		}
		if preview.Status == "queued" || preview.Status == "planning" {
			// Stash restarted or the task was stopped from its queue.
			active, err := s.tasksActive()
			if err != nil {
				return nil, err
			}
			if !active {
				preview.Status, preview.Error = runFailed, "The preview task stopped before finishing. Run Preview again."
				if err := s.savePreview(preview); err != nil {
					return nil, err
				}
			}
		}
		return previewView(conn, preview, request.Page)
	case "discardPreview":
		preview, err := s.preview(request.ID)
		if err != nil {
			return nil, err
		}
		if preview.Status == "queued" || preview.Status == "planning" {
			return nil, encodingError("Cancel the preview before discarding it")
		}
		preview.Status = "discarded"
		return map[string]string{"id": preview.ID}, s.savePreview(preview)
	case "cancelPreview":
		return map[string]bool{"requested": true}, s.request(recordCancel, request.ID, true)
	case "getRun":
		return s.runStatus(request.ID, request.Page)
	case "cancelRun":
		return s.cancelRun(request.ID)
	case "pauseRun":
		return s.pauseRun(request.ID)
	case "resumeRun":
		return s.resumeRun(request.ID)
	case "retryRecovery":
		run, err := s.run(request.ID)
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": request.ID}, s.recover(run)
	}
	return nil, encodingError("Unknown encoding operation")
}

// runStatus is a run with its file action's progress and the actions it can still take.
func (s encodingStore) runStatus(id string, page int) (*recordView, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	view, err := runView(s.conn, run, page)
	if err != nil {
		return nil, err
	}
	if action := run.FileAction; action != nil && action.Mode == "deleteOriginals" && action.Status == "running" {
		var progress struct {
			ActionID string `json:"actionId"`
			Detail   any    `json:"detail"`
		}
		if _, err := getRecord(s.conn, recordFileActionProgress, run.ID, &progress); err != nil {
			return nil, err
		}
		if progress.ActionID == action.ID {
			view.FileAction.Progress = progress.Detail
		}
	}
	available, err := s.availableActions(run)
	if err != nil {
		available = availableActions{Error: "Could not check available files. Retrying…"}
	}
	view.FileActions = &available
	return view, nil
}
