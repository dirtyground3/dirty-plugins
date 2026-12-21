package rank

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const PluginID = "dirtyRank"

type rankRequest struct {
	VerdictID        string         `json:"verdictId"`
	LeftID           string         `json:"leftId"`
	RightID          string         `json:"rightId"`
	Score            *int64         `json:"score"`
	LeftLevel        *int64         `json:"leftLevel"`
	RightLevel       *int64         `json:"rightLevel"`
	CategoryID       string         `json:"categoryId"`
	Cohort           string         `json:"cohort"`
	Confirm          string         `json:"confirm"`
	Settings         map[string]any `json:"settings"`
	ExpectedRevision *int64         `json:"expectedRevision"`
}

func Run(mode string, request protocol.Request, root string, log io.Writer) (any, error) {
	switch mode {
	case "getSettings", "saveSettings", "record", "undo", "loadAll", "loadVerdicts", "resetPool":
	default:
		return nil, fmt.Errorf("Unsupported DirtyRank operation mode: %s", mode)
	}
	var args rankRequest
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	result, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		r := repository{context.Background(), conn}
		if err := r.ensureSchema(); err != nil {
			return nil, err
		}
		result, err := r.run(mode, args)
		if err == nil && mode == "saveSettings" {
			// The settings and the retry queue have committed. Return the new
			// settings revision even if the separate refit fails.
			if err := r.drainRefits(); err != nil {
				protocol.Log(log, 'w', fmt.Sprintf("DirtyRank saved settings; some ratings still need to be refitted: %v", err))
			}
		}
		return result, err
	})
	if err == nil && mode == "resetPool" {
		protocol.Log(log, 'p', "1.0")
	}
	return result, err
}

func (r repository) run(mode string, args rankRequest) (any, error) {
	switch mode {
	case "getSettings":
		result, err := storage.Snapshot(r.conn, PluginID)
		delete(result, "pluginId")
		return result, err
	case "saveSettings":
		return r.saveSettings(args)
	case "resetPool":
		return r.reset(args)
	}

	return r.withCurrentRatings(mode == "record" || mode == "undo", func() (any, error) {
		if mode == "loadAll" {
			return r.allStates()
		}
		raw, err := r.readSettings()
		if err != nil {
			return nil, err
		}
		settings := normalizeSettings(raw)
		switch mode {
		case "record":
			return r.record(args, settings)
		case "undo":
			return r.undo(args, settings)
		case "loadVerdicts":
			pool, err := settings.pool(args, false, false)
			if err != nil {
				return nil, err
			}
			return r.loadVerdicts(pool)
		default:
			return nil, fmt.Errorf("Unsupported DirtyRank operation mode: %s", mode)
		}
	})
}

func (r repository) reset(args rankRequest) (any, error) {
	if args.Confirm != "RESET" {
		return nil, errors.New("Reset requires explicit RESET confirmation")
	}
	var result any
	err := storage.Write(r.conn, func() error {
		raw, err := r.readSettings()
		if err != nil {
			return err
		}
		pool, err := normalizeSettings(raw).pool(args, false, false)
		if err != nil {
			return err
		}
		result, err = r.resetPool(pool)
		return err
	})
	return result, err
}

func (r repository) withCurrentRatings(write bool, operation func() (any, error)) (any, error) {
	transaction := storage.Read
	if write {
		transaction = storage.Write
	}
	for {
		var result any
		var pending bool
		err := transaction(r.conn, func() error {
			// Use the same SQLite snapshot for the queue check and the
			// ratings. A settings save cannot slip between those reads.
			queue, err := r.pendingPools()
			pending = len(queue) != 0
			if err != nil || pending {
				return err
			}
			result, err = operation()
			return err
		})
		if err != nil || !pending {
			return result, err
		}
		// Each fit gets a separate write transaction. Recheck the queue
		// inside the operation's next transaction after draining it.
		if err := r.drainRefits(); err != nil {
			return nil, err
		}
	}
}
