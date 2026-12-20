package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Encoding records live in DirtyTasks' own table of the shared database. Each
// record is a JSON value of one kind with a revision: a write that expects a
// revision fails when another session changed the record first.
const (
	recordPreview            = "preview"
	recordRun                = "run"
	recordProgress           = "progress"
	recordCancel             = "cancel"
	recordPause              = "pause"
	recordControl            = "control"
	recordTrigger            = "trigger"
	recordCompleted          = "completed"
	recordGenerated          = "generated"
	recordQualitySearch      = "qualitySearch"
	recordFileActionProgress = "fileActionProgress"
)

var errChangedElsewhere = errors.New("This operation changed in another session. Refresh and retry.")

// anyRevision writes a record whatever its current revision is.
const anyRevision = -2

// recordTable creates the table on first use only: established reads must not
// run DDL or take the shared database's writer lock.
func recordTable(conn *sql.Conn) error {
	var found int
	err := conn.QueryRowContext(context.Background(),
		"SELECT 1 FROM sqlite_master WHERE type='table' AND name='dirty_tasks_encoding_records'").Scan(&found)
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	_, err = conn.ExecContext(context.Background(), `CREATE TABLE IF NOT EXISTS dirty_tasks_encoding_records (
        kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
        value_json TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY(kind, id))`)
	return err
}

// getRecord reads one record into target and returns its revision, or -1 when it does not exist.
func getRecord(conn *sql.Conn, kind, id string, target any) (int64, error) {
	if err := recordTable(conn); err != nil {
		return 0, err
	}
	var raw string
	var revision int64
	err := conn.QueryRowContext(context.Background(),
		"SELECT value_json, revision FROM dirty_tasks_encoding_records WHERE kind=? AND id=?", kind, id).Scan(&raw, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return -1, nil
	}
	if err != nil {
		return 0, err
	}
	return revision, decodeJSON([]byte(raw), target)
}

// putRecord stores value and returns its new revision. expected is the
// revision the caller read, -1 for a record it expects not to exist, or anyRevision.
func putRecord(conn *sql.Conn, kind, id string, value any, expected int64) (int64, error) {
	var revision int64
	err := storage.Write(conn, func() error {
		var err error
		revision, err = writeRecord(conn, kind, id, value, expected)
		return err
	})
	return revision, err
}

// writeRecord changes a record within an existing write transaction.
func writeRecord(conn *sql.Conn, kind, id string, value any, expected int64) (int64, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return 0, err
	}
	if err := recordTable(conn); err != nil {
		return 0, err
	}
	revision := int64(-1)
	err = conn.QueryRowContext(context.Background(),
		"SELECT revision FROM dirty_tasks_encoding_records WHERE kind=? AND id=?", kind, id).Scan(&revision)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if expected != anyRevision && revision != expected {
		return 0, errChangedElsewhere
	}
	revision++
	_, err = conn.ExecContext(context.Background(), `INSERT INTO dirty_tasks_encoding_records VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,
            value_json=excluded.value_json, updated_at=excluded.updated_at`,
		kind, id, revision, string(encoded), recordTimestamp())
	return revision, err
}

// recordTimestamp orders records by their last write, as the Python backend stored it.
func recordTimestamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000000Z") }

// listRecords returns the newest records of a kind first, with their revisions.
func listRecords[T any](conn *sql.Conn, kind string, limit int) ([]T, []int64, error) {
	if err := recordTable(conn); err != nil {
		return nil, nil, err
	}
	rows, err := conn.QueryContext(context.Background(),
		"SELECT value_json, revision FROM dirty_tasks_encoding_records WHERE kind=? ORDER BY updated_at DESC LIMIT ?",
		kind, max(1, min(limit, 1000)))
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var values []T
	var revisions []int64
	for rows.Next() {
		var raw string
		var revision int64
		if err := rows.Scan(&raw, &revision); err != nil {
			return nil, nil, err
		}
		var value T
		if err := decodeJSON([]byte(raw), &value); err != nil {
			return nil, nil, err
		}
		values, revisions = append(values, value), append(revisions, revision)
	}
	return values, revisions, rows.Err()
}
