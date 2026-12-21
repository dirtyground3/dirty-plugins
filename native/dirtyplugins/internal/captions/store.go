package captions

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const PluginID = "dirtyCaptions"

const (
	indexNamespace   = "dirtyCaptions.index"
	filesNamespace   = "dirtyCaptions.files"
	scenesNamespace  = "dirtyCaptions.scenes"
	pendingNamespace = "dirtyCaptions.pending"
	leaseSeconds     = 1200
)

type indexCounts struct {
	Checked int `json:"checked"`
	Probed  int `json:"probed"`
	Skipped int `json:"skipped"`
	Errors  int `json:"errors"`
}

type indexStatus struct {
	Status       *string  `json:"status"`
	JobID        *string  `json:"jobId"`
	Started      *float64 `json:"started"`
	Finished     *float64 `json:"finished"`
	LastFullScan *float64 `json:"lastFullScan"`
	Checked      *int     `json:"checked"`
	Probed       *int     `json:"probed"`
	Skipped      any      `json:"skipped"`
	Errors       *int     `json:"errors"`
	Total        *int     `json:"total"`
	ForceRun     *bool    `json:"forceRun"`
}

// The lease shares the legacy metadata key and field names, including the
// distinction between a pending forced scan and the current run's mode.
type indexState struct {
	Status       *string  `json:"status"`
	JobID        *string  `json:"jobId"`
	Started      *float64 `json:"started"`
	Finished     *float64 `json:"finished"`
	LastFullScan *float64 `json:"lastFullScan"`
	Checked      *int     `json:"checked"`
	Probed       *int     `json:"probed"`
	Skipped      *int     `json:"skipped"`
	Errors       *int     `json:"errors"`
	Total        *int     `json:"total"`
	ForceRun     *bool    `json:"forceRun"`
	Token        string   `json:"token,omitempty"`
	Expires      float64  `json:"expires,omitempty"`
	Queued       float64  `json:"queued,omitempty"`
	Paused       bool     `json:"paused,omitempty"`
	Cancel       bool     `json:"cancel,omitempty"`
	Full         bool     `json:"full,omitempty"`
	Force        bool     `json:"force,omitempty"`
	Scanning     bool     `json:"scanning,omitempty"`
	HandledScans []string `json:"handledScans,omitempty"`
}

func pointer[T any](value T) *T { return &value }

func (s indexState) public() indexStatus {
	result := indexStatus{Status: s.Status, JobID: s.JobID, Started: s.Started, Finished: s.Finished, LastFullScan: s.LastFullScan,
		Checked: s.Checked, Probed: s.Probed, Errors: s.Errors, Total: s.Total, ForceRun: s.ForceRun}
	if s.Skipped != nil {
		result.Skipped = *s.Skipped
	}
	return result
}

func (s *indexState) count(c indexCounts) {
	s.Checked, s.Probed, s.Skipped, s.Errors = &c.Checked, &c.Probed, &c.Skipped, &c.Errors
}

func nowSeconds() float64 { return float64(time.Now().UnixNano()) / 1e9 }

type indexStore struct{ conn *sql.Conn }

func (r indexStore) state() (indexState, error) {
	var value indexState
	err := storage.Metadata(r.conn, indexNamespace, "state", &value)
	return value, err
}

func (r indexStore) change(update func(*indexState) error) (indexState, error) {
	var value indexState
	err := storage.Write(r.conn, func() error {
		var err error
		value, err = r.state()
		if err != nil {
			return err
		}
		if err := update(&value); err != nil {
			return err
		}
		return storage.PutMetadata(r.conn, indexNamespace, "state", value)
	})
	return value, err
}

var errInactive = errors.New("This caption-index task has been cancelled or superseded.")

func (s indexState) active(token string) bool { return token != "" && s.Token == token && !s.Cancel }

func (r indexStore) touch(token string, update func(*indexState)) (indexState, error) {
	return r.change(func(s *indexState) error {
		if !s.active(token) {
			return errInactive
		}
		update(s)
		if s.Token == token {
			s.Expires = nowSeconds() + leaseSeconds
		}
		return nil
	})
}

func (r indexStore) status() (indexStatus, error) {
	s, err := r.state()
	return s.public(), err
}

type indexSettings struct{ enabled, afterScan bool }

func (r indexStore) settings() (indexSettings, error) {
	settings, err := storage.Values(r.conn, PluginID)
	if err != nil {
		return indexSettings{}, err
	}
	read := func(key string, fallback bool) bool {
		raw, ok := settings[key]
		if !ok {
			return fallback
		}
		var value any
		if json.Unmarshal(raw, &value) != nil {
			return fallback
		}
		switch value {
		case false, "false", float64(0):
			return false
		case true, "true", float64(1):
			return true
		default:
			// Legacy treats anything other than explicit false as enabled and
			// requires an explicit true for the optional Scan refresh.
			return key == "indexEnabled"
		}
	}
	return indexSettings{read("indexEnabled", defaultIndexEnabled), read("refreshAfterScan", defaultRefreshAfterScan)}, nil
}

type pendingScene struct{ id, revision string }

func (r indexStore) pending() ([]pendingScene, error) {
	rows, err := r.conn.QueryContext(context.Background(), "SELECT key,value FROM dirty_metadata WHERE namespace=? ORDER BY key LIMIT 100", pendingNamespace)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []pendingScene
	for rows.Next() {
		var row pendingScene
		if err := rows.Scan(&row.id, &row.revision); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func (r indexStore) hasPending() (bool, error) {
	var result bool
	err := r.conn.QueryRowContext(context.Background(), "SELECT EXISTS(SELECT 1 FROM dirty_metadata WHERE namespace=?)", pendingNamespace).Scan(&result)
	return result, err
}

func (r indexStore) enqueue(id string) error {
	if !digits(id) {
		return captionError("A scene ID is required.")
	}
	_, err := r.conn.ExecContext(context.Background(), `INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)
 ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value`, pendingNamespace, id, rand.Text())
	return err
}

func (r indexStore) delete(namespace, key string) error {
	_, err := r.conn.ExecContext(context.Background(), "DELETE FROM dirty_metadata WHERE namespace=? AND key=?", namespace, key)
	return err
}

func (r indexStore) acknowledge(entry pendingScene) error {
	_, err := r.conn.ExecContext(context.Background(), "DELETE FROM dirty_metadata WHERE namespace=? AND key=? AND value=?", pendingNamespace, entry.id, entry.revision)
	return err
}

// Read a page of records in one query. No transaction or cursor survives a
// GraphQL request or probe, so another process can enqueue or cancel work.
func pageRecords[T any](r indexStore, namespace string, keys []string, decode func(string) (T, error)) (map[string]T, error) {
	result := make(map[string]T, len(keys))
	if len(keys) == 0 {
		return result, nil
	}
	ids, err := json.Marshal(keys)
	if err != nil {
		return nil, err
	}
	rows, err := r.conn.QueryContext(context.Background(), "SELECT key,value FROM dirty_metadata WHERE namespace=? AND key IN (SELECT value FROM json_each(?))", namespace, string(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key, raw string
		if err := rows.Scan(&key, &raw); err != nil {
			return nil, err
		}
		value, err := decode(raw)
		if err != nil {
			return nil, fmt.Errorf("read caption index %s record %s: %w", namespace, key, err)
		}
		result[key] = value
	}
	return result, rows.Err()
}

func decodeRecord[T any](raw string) (T, error) {
	var value T
	err := json.Unmarshal([]byte(raw), &value)
	return value, err
}
