// Package storage owns the shared database's schema and transaction boundaries.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"modernc.org/sqlite"
)

const schema = `
CREATE TABLE IF NOT EXISTS dirty_schema_versions (
 plugin_id TEXT PRIMARY KEY, version INTEGER NOT NULL, applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dirty_metadata (
 namespace TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
 PRIMARY KEY (namespace, key)
);
CREATE TABLE IF NOT EXISTS dirty_plugin_settings (
 plugin_id TEXT NOT NULL, setting_key TEXT NOT NULL, value_json TEXT NOT NULL,
 updated_at TEXT NOT NULL, PRIMARY KEY (plugin_id, setting_key)
);`

func timestamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000000Z") }

// A file URI keeps literal question marks, hashes and percent escapes out of the driver's DSN options.
func fileURI(path string) string {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return (&url.URL{Scheme: "file", Path: path}).String()
}

// WithDatabase pins one configured connection until the operation completes.
func WithDatabase(root string, operation func(*sql.Conn, string) (any, error)) (any, error) {
	return withDatabase(root, true, operation)
}

// WithExistingDatabase skips the operation when there is no database yet, or only
// an empty file, so a call that stores nothing never creates or sets one up.
func WithExistingDatabase(root string, operation func(*sql.Conn, string) (any, error)) (any, error) {
	return withDatabase(root, false, operation)
}

func withDatabase(root string, create bool, operation func(*sql.Conn, string) (any, error)) (any, error) {
	path := os.Getenv("DIRTY_PLUGINS_DATABASE_PATH")
	if path == "" {
		path = filepath.Join(root, "dirty_plugins.sqlite3")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if !create {
		if _, err := os.Stat(path); err != nil {
			return nil, nil
		}
	} else if err = os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return nil, err
	}
	path = resolve(path)
	db, err := sql.Open("sqlite", fileURI(path))
	if err != nil {
		return nil, err
	}
	defer db.Close()
	conn, err := db.Conn(context.Background())
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	var result any
	ready, err := initialize(conn, create)
	// Several first calls may set up the database at once, and SQLite does not
	// wait for the lock that changing the journal mode needs.
	for deadline := time.Now().Add(busyWait); isBusy(err) && time.Now().Before(deadline); {
		time.Sleep(20 * time.Millisecond)
		ready, err = initialize(conn, create)
	}
	if err == nil && ready {
		result, err = operation(conn, path)
	}
	if isBusy(err) {
		return nil, errors.New("database is locked")
	}
	return result, err
}

func isBusy(err error) bool {
	var sqliteErr *sqlite.Error
	return errors.As(err, &sqliteErr) && sqliteErr.Code()&255 == 5
}

// busyWait matches the five-second busy timeout every connection sets.
const busyWait = 5 * time.Second

// resolve follows links, for a file that may not exist yet.
func resolve(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	if dir, err := filepath.EvalSymlinks(filepath.Dir(path)); err == nil {
		return filepath.Join(dir, filepath.Base(path))
	}
	return path
}

// initialize reports whether the database is set up, setting it up when create is true.
func initialize(conn *sql.Conn, create bool) (bool, error) {
	ctx := context.Background()
	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL"); err != nil {
		return false, err
	}
	var installed int
	err := conn.QueryRowContext(ctx, "SELECT version FROM dirty_schema_versions WHERE plugin_id='dirtyPlugins'").Scan(&installed)
	if err != nil && !errors.Is(err, sql.ErrNoRows) && !strings.Contains(err.Error(), "no such table: dirty_schema_versions") {
		return false, err
	}
	if installed > 1 {
		return false, fmt.Errorf("DirtyPlugins database schema %d is newer than this runtime supports", installed)
	}
	if installed == 1 || !create {
		return installed == 1, nil
	}
	if _, err = conn.ExecContext(ctx, "PRAGMA journal_mode=WAL"); err != nil {
		return false, err
	}
	return true, transaction(conn, true, func() error {
		if _, err := conn.ExecContext(ctx, schema); err != nil {
			return err
		}
		_, err := conn.ExecContext(ctx, `INSERT INTO dirty_schema_versions(plugin_id,version,applied_at)
   VALUES ('dirtyPlugins',1,?) ON CONFLICT(plugin_id) DO UPDATE SET
   version=excluded.version,applied_at=excluded.applied_at WHERE dirty_schema_versions.version<1`, timestamp())
		return err
	})
}

func transaction(conn *sql.Conn, write bool, fn func() error) error {
	ctx := context.Background()
	begin := "BEGIN"
	if write {
		begin = "BEGIN IMMEDIATE"
	}
	if _, err := conn.ExecContext(ctx, begin); err != nil {
		return err
	}
	err := fn()
	if err == nil {
		_, err = conn.ExecContext(ctx, "COMMIT")
	}
	if err != nil {
		conn.ExecContext(ctx, "ROLLBACK")
	}
	return err
}
