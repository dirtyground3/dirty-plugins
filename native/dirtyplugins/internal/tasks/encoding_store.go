package tasks

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Encoding records live in DirtyTasks' own table of the shared database. Each
// record is a JSON value of one kind with a revision: a write that expects a
// revision fails when another session changed the record first. Longer values are compressed.
const (
	recordPreview            = "currentPreview"
	recordRun                = "run"
	recordRunFiles           = "runFiles"
	recordProgress           = "progress"
	recordCancel             = "cancel"
	recordPause              = "pause"
	recordControl            = "control"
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
	var raw []byte
	var revision int64
	err := conn.QueryRowContext(context.Background(),
		"SELECT value_json, revision FROM dirty_tasks_encoding_records WHERE kind=? AND id=?", kind, id).Scan(&raw, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return -1, nil
	}
	if err != nil {
		return 0, err
	}
	return revision, decodeRecord(raw, target)
}

// compressFrom is the length from which a value is worth compressing.
const compressFrom = 512

// compressors are reused: a new one takes more time than most values.
var compressors = sync.Pool{New: func() any { return gzip.NewWriter(nil) }}

// encodeRecord returns a value as it is stored: JSON text, or compressed bytes when it is longer.
func encodeRecord(value any) (any, error) {
	encoded, err := json.Marshal(value)
	if err != nil || len(encoded) < compressFrom {
		return string(encoded), err
	}
	var compressed bytes.Buffer
	writer := compressors.Get().(*gzip.Writer)
	defer compressors.Put(writer)
	writer.Reset(&compressed)
	if _, err := writer.Write(encoded); err != nil {
		return nil, err
	}
	err = writer.Close()
	return compressed.Bytes(), err
}

func decodeRecord(raw []byte, target any) error {
	if !bytes.HasPrefix(raw, []byte{0x1f, 0x8b}) { // JSON never starts like this
		return decodeJSON(raw, target)
	}
	reader, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return err
	}
	raw, err = io.ReadAll(reader)
	if err != nil {
		return err
	}
	return decodeJSON(raw, target)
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
	encoded, err := encodeRecord(value)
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
		kind, id, revision, encoded, recordTimestamp())
	return revision, err
}

// recordTimestamp orders records by their last write.
func recordTimestamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000000Z") }

// deleteRecords removes what these kinds keep under id.
func deleteRecords(conn *sql.Conn, id string, kinds ...string) error {
	if err := recordTable(conn); err != nil {
		return err
	}
	for _, kind := range kinds {
		if _, err := conn.ExecContext(context.Background(), "DELETE FROM dirty_tasks_encoding_records WHERE kind=? AND id=?", kind, id); err != nil {
			return err
		}
	}
	return nil
}

// A run keeps its files apart from its state, a few in each record, so a finished file rewrites only
// its own few. The results of a finished run hardly change; more of them together compress better.
const filesPerRecord, resultsPerRecord = 5, 200

// loadRun reads a run with its files, or returns nil when it does not exist.
func loadRun(conn *sql.Conn, id string) (*encodingRun, error) {
	if err := recordTable(conn); err != nil {
		return nil, err
	}
	var run *encodingRun
	err := storage.Each(conn, func(row storage.Row) error {
		var kind string
		var revision int64
		var raw []byte
		if err := row.Scan(&kind, &revision, &raw); err != nil {
			return err
		}
		if kind == recordRun {
			run = &encodingRun{revision: revision}
			return decodeRecord(raw, run)
		}
		var files []*encodingOperation
		if err := decodeRecord(raw, &files); err != nil || run == nil {
			return err
		}
		run.Operations = append(run.Operations, files...)
		return nil
	}, `SELECT kind, revision, value_json FROM dirty_tasks_encoding_records
 WHERE kind=?1 AND id=?3 OR kind=?2 AND id>?3||':' AND id<?3||';' ORDER BY kind, id`, recordRun, recordRunFiles, id)
	if err != nil || run == nil {
		return nil, err
	}
	run.stored = make([]encodingOperation, len(run.Operations))
	for i, op := range run.Operations {
		run.stored[i] = *op
	}
	return run, nil
}

// writeRun changes a run within an existing write transaction: its state, and of its files only the
// records that changed. A finished run keeps only the results. Call stored once the transaction is committed.
func writeRun(conn *sql.Conn, run *encodingRun) (stored func(), err error) {
	files, perRecord := slices.Clone(run.Operations), filesPerRecord
	if terminal(run.Status) {
		perRecord = resultsPerRecord
		for i, op := range files {
			files[i] = op.result()
		}
	}
	state := *run
	state.Operations, state.PerRecord = nil, perRecord
	summary := run.summary()
	state.Summary = &summary
	revision, err := writeRecord(conn, recordRun, run.ID, state, run.revision)
	if err != nil {
		return nil, err
	}
	before := run.stored
	type part struct{ start, end int }
	var changed []part
	if run.PerRecord != perRecord || len(before) != len(files) {
		before = nil
		if _, err := conn.ExecContext(context.Background(), "DELETE FROM dirty_tasks_encoding_records WHERE kind=?1 AND id>?2||':' AND id<?2||';'",
			recordRunFiles, run.ID); err != nil {
			return nil, err
		}
	}
	for start := 0; start < len(files); start += perRecord {
		end := min(start+perRecord, len(files))
		same := before != nil
		for i := start; i < end && same; i++ {
			same = reflect.DeepEqual(&before[i], files[i])
		}
		if same {
			continue
		}
		if _, err := writeRecord(conn, recordRunFiles, fmt.Sprintf("%s:%06d", run.ID, start/perRecord), files[start:end], anyRevision); err != nil {
			return nil, err
		}
		changed = append(changed, part{start, end})
	}
	return func() {
		run.revision, run.PerRecord = revision, perRecord
		if before == nil {
			run.stored = make([]encodingOperation, len(files))
		}
		for _, part := range changed {
			for i := part.start; i < part.end; i++ {
				run.stored[i], *run.Operations[i] = *files[i], *files[i]
			}
		}
	}, nil
}
