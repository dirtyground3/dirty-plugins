package storage

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"strconv"
	"time"
)

const InternalScansNamespace = "dirtyPlugins.internalScans"

// A Scan is registered right after Stash answers with its job ID.
const registrationDelay = 10 * time.Second

// RegisterInternalScan stores the time as Unix seconds with a fraction.
func RegisterInternalScan(conn *sql.Conn, jobID string, now time.Time) error {
	_, err := conn.ExecContext(context.Background(), `INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)
 ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value`, InternalScansNamespace, jobID,
		strconv.FormatFloat(float64(now.UnixNano())/1e9, 'f', -1, 64))
	return err
}

// IsInternalScan also compares when the job was added: Stash numbers jobs from 1
// again after a restart, so a user's Scan can have the ID of an earlier internal one.
func IsInternalScan(conn *sql.Conn, jobID, addTime string) (bool, error) {
	var registered string
	err := conn.QueryRowContext(context.Background(), "SELECT value FROM dirty_metadata WHERE namespace=? AND key=?", InternalScansNamespace, jobID).Scan(&registered)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	at, err1 := strconv.ParseFloat(registered, 64)
	added, err2 := time.Parse(time.RFC3339Nano, addTime)
	if err1 != nil || err2 != nil {
		return false, nil
	}
	return math.Abs(float64(added.UnixNano())/1e9-at) <= registrationDelay.Seconds(), nil
}
