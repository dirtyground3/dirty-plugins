package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// encodingArgs are the arguments the panel and queued steps send.
type encodingArgs struct {
	ID             string          `json:"id"`
	Page           int             `json:"page"`
	ExcludedScenes []string        `json:"excludedScenes"`
	CheckOnly      bool            `json:"checkOnly"`
	Expected       *int            `json:"expected"`
	ActionID       string          `json:"actionId"`
	Confirmed      bool            `json:"confirmed"`
	Retry          bool            `json:"retry"`
	Profile        json.RawMessage `json:"profile"`
}

// runEncoding serves encoding previews, status views and run controls.
func runEncoding(conn *sql.Conn, connection *stash.Connection, request protocol.Request, log io.Writer) (any, error) {
	var args encodingArgs
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	s := encodingStore{conn, connection}
	switch request.Mode {
	case "capabilities":
		return s.capabilities()
	case "checkProfile":
		return s.inspectProfile(args.Profile)
	case "preview":
		return s.queuePreview()
	case "plan":
		return s.planPreview(args.ID, log)
	case "startRun":
		return s.startRun(args.ID, args.ExcludedScenes, args.CheckOnly)
	case "startRepair":
		return s.startRepair(args.ID, args.ExcludedScenes, args.Expected)
	case "worker":
		return s.worker(args.ID, log)
	case "finalize":
		return s.finalize(args.ID, log)
	case "makePrimary", "deleteOriginals", "replaceOriginals":
		return s.queueFileAction(args.ID, request.Mode, args.Confirmed, args.Retry)
	case "runFileAction":
		return s.runFileAction(args.ID, args.ActionID, log)
	case "listRuns":
		return listRuns(conn)
	case "latestPreview":
		return s.latestPreview()
	case "getPreview":
		preview, err := s.preview(args.ID)
		if errors.Is(err, errNoPreview) {
			return nil, nil // the page closes it
		}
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
				if cancelled, err := requested(conn, recordCancel, preview.ID); err != nil || cancelled {
					return nil, errors.Join(err, s.deletePreview(preview.ID))
				}
				preview.Status, preview.Error = runFailed, "The preview task stopped before finishing. Press Run… again."
				if err := s.savePreview(preview); err != nil {
					return nil, err
				}
			}
		}
		return previewView(conn, preview, args.Page)
	case "discardPreview":
		return map[string]string{"id": args.ID}, s.deletePreview(args.ID)
	case "cancelPreview":
		return map[string]bool{"requested": true}, s.request(recordCancel, args.ID)
	case "getRun":
		return s.runStatus(args.ID, args.Page)
	case "cancelRun":
		return s.cancelRun(args.ID)
	case "pauseRun":
		return s.pauseRun(args.ID)
	case "resumeRun":
		return s.resumeRun(args.ID)
	case "retryRecovery":
		run, err := s.run(args.ID)
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": args.ID}, s.recover(run)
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
	if action := run.FileAction; action != nil && action.deletes() && action.Status == "running" {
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
