package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

// ErrBackupVersion reports a database this version cannot import from.
var ErrBackupVersion = errors.New("This backup is from another version of DirtyPlugins and cannot be imported")

// WithBackup attaches the database of a backup while operation runs. path is a private copy, because
// SQLite may write beside it.
func WithBackup(conn *sql.Conn, path string, operation func() error) error {
	ctx := context.Background()
	if _, err := conn.ExecContext(ctx, "ATTACH DATABASE ? AS backup", path); err != nil {
		return err
	}
	defer conn.ExecContext(ctx, "DETACH DATABASE backup")
	version, err := BackupVersion(conn, "dirtyPlugins")
	if err == nil && version != 1 {
		err = ErrBackupVersion
	}
	if err != nil {
		return err
	}
	return operation()
}

// BackupVersion is the schema version of a plugin's tables in the attached backup, 0 without any.
func BackupVersion(conn *sql.Conn, id string) (int, error) {
	var version int
	err := conn.QueryRowContext(context.Background(), "SELECT version FROM backup.dirty_schema_versions WHERE plugin_id=?", id).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return version, err
}

// BackupSettings reads the settings of every plugin in the attached backup.
func BackupSettings(conn *sql.Conn) (map[string]map[string]json.RawMessage, error) {
	return readValues(conn, "backup.dirty_plugin_settings", "")
}

// CopyFromBackup replaces a table's rows with those of the attached backup. A table the backup
// does not have keeps its rows.
func CopyFromBackup(conn *sql.Conn, table string) error {
	columns, err := Query(conn, func(row Row, name *string) error { return row.Scan(name) },
		`SELECT here.name FROM pragma_table_info(?,'main') AS here
		JOIN pragma_table_info(?,'backup') AS there ON there.name=here.name`, table, table)
	if err != nil || len(columns) == 0 {
		return err
	}
	list := strings.Join(columns, ",")
	_, err = conn.ExecContext(context.Background(), "DELETE FROM main."+table+
		"; INSERT INTO main."+table+"("+list+") SELECT "+list+" FROM backup."+table)
	return err
}
