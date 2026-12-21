package storage

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"
)

const InternalScansNamespace = "dirtyPlugins.internalScans"

// RegisterInternalScan keeps the Python registry's raw Unix-seconds value.
func RegisterInternalScan(conn *sql.Conn, jobID string, now time.Time) error {
	_, err := conn.ExecContext(context.Background(), `INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)
 ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value`, InternalScansNamespace, jobID,
		strconv.FormatFloat(float64(now.UnixNano())/1e9, 'f', -1, 64))
	return err
}

// IsInternalScan checks the timestamp because Stash can reuse job IDs after restarting.
func IsInternalScan(conn *sql.Conn, jobID, startTime string) (bool, error) {
	var registered string
	err := conn.QueryRowContext(context.Background(), "SELECT value FROM dirty_metadata WHERE namespace=? AND key=?", InternalScansNamespace, jobID).Scan(&registered)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	at, err1 := strconv.ParseFloat(registered, 64)
	started, err2 := time.Parse(time.RFC3339Nano, startTime)
	if err1 != nil || err2 != nil {
		return false, nil
	}
	delta := float64(started.UnixNano())/1e9 - at
	return delta >= -2 && delta < 86400, nil
}
