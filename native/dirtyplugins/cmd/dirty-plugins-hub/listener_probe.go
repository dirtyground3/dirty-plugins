//go:build hubprobe

package main

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/tasks"
)

// Keep the development worker bounded if the disposable Stash terminates.
func auxiliary() bool {
	if len(os.Args) != 2 || os.Args[1] != tasks.WorkerArgument {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	req, err := protocol.ReadRequest(os.Stdin)
	if err != nil {
		return true
	}
	exe, err := os.Executable()
	if err != nil {
		return true
	}
	dir, _ := req.ServerConnection["PluginDir"].(string)
	from, err := locate(dir, exe)
	token, _ := req.Args["token"].(string)
	if err != nil || from.id != "dirtyTasks" || token == "" {
		return true
	}
	storage.WithDatabase(from.root, func(db *sql.Conn, path string) (any, error) {
		// Count real processes so the test can tell one launch from several.
		// An uncounted worker must not run, or the count could pass wrongly.
		err := storage.Write(db, func() error {
			var seen observations
			if err := storage.Metadata(db, "dirtyTasks.probe", "seen", &seen); err != nil {
				return err
			}
			seen.Launches++
			return storage.PutMetadata(db, "dirtyTasks.probe", "seen", seen)
		})
		if err != nil {
			return nil, err
		}
		return nil, tasks.Listen(ctx, db, path, token, req.ServerConnection)
	})
	return true
}

type observations struct {
	Actions  []tasks.Automation `json:"actions"`
	Checks   int                `json:"checks"`
	Launches int                `json:"launches"`
}

// Drive the real worker through Stash. Collect accepted requests instead
// of executing any media operations on the test machine.
func probeListener(mode string, req protocol.Request, from caller) (any, error) {
	return storage.WithDatabase(from.root, func(db *sql.Conn, path string) (any, error) {
		switch mode {
		case "startListener", "restartListener":
			return tasks.Ensure(context.Background(), db, path, req.ServerConnection, mode == "restartListener")
		case "listenerStatus":
			return tasks.Status(db, path)
		case "listenerLock":
			return map[string]bool{"held": tasks.Held(path)}, nil
		}
		var seen observations
		var revoked bool
		err := storage.Write(db, func() error {
			if err := storage.Metadata(db, "dirtyTasks.probe", "seen", &seen); err != nil || mode == "listenerProbe" {
				return err
			}
			// Without a token this is the browser's request, as in production.
			var token *string
			if value, ok := req.Args["listenerToken"].(string); ok {
				token = &value
			}
			accepted, err := tasks.Accept(db, path, token)
			if err != nil {
				return err
			}
			if !accepted {
				revoked = true
				return nil
			}
			switch mode {
			case "queueAutomation":
				seen.Actions = append(seen.Actions, tasks.Automation{Mode: mode, Trigger: protocol.Text(req.Args["automationTrigger"]), JobID: protocol.Text(req.Args["sourceJobId"]), StartTime: protocol.Text(req.Args["sourceStartTime"])})
			case "checkSchedules":
				seen.Checks++
			default:
				return errors.New("unknown listener probe")
			}
			return storage.PutMetadata(db, "dirtyTasks.probe", "seen", seen)
		})
		if revoked {
			return map[string]bool{"revoked": true}, nil
		}
		return seen, err
	})
}
