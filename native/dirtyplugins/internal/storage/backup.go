package storage

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"modernc.org/sqlite"
)

// Backup copies a consistent snapshot including committed WAL pages.
func Backup(conn *sql.Conn, path string) (any, error) {
	target := backupPath(path)
	if err := BackupTo(conn, target); err != nil {
		return nil, err
	}
	return map[string]string{"path": target}, nil
}

// BackupBeforeMigration uses a separate reader while the schema writer holds
// the lock. The snapshot contains the committed state before the migration.
func BackupBeforeMigration(path string) error {
	return SnapshotFile(path, backupPath(path))
}

func backupPath(path string) string {
	var id [16]byte
	rand.Read(id[:])
	name := fmt.Sprintf("dirty_plugins-backup-%s-%x.sqlite3", time.Now().UTC().Format("20060102T150405Z"), id)
	return filepath.Join(filepath.Dir(path), name)
}

// SnapshotFile copies a live SQLite database without opening it for writing.
func SnapshotFile(source, target string) error {
	path, err := filepath.Abs(source)
	if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", fileURI(resolve(path))+"?mode=ro&_pragma=busy_timeout(30000)")
	if err != nil {
		return err
	}
	defer db.Close()
	conn, err := db.Conn(context.Background())
	if err != nil {
		return err
	}
	defer conn.Close()
	return BackupTo(conn, target)
}

// ScrubBackupMetadata erases a namespace from a private backup copy and
// checkpoints it into a standalone file before it is archived.
func ScrubBackupMetadata(copy, namespace string) error {
	db, err := sql.Open("sqlite", fileURI(copy)+"?mode=rw")
	if err != nil {
		return err
	}
	defer db.Close()
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "PRAGMA secure_delete=ON"); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "DELETE FROM dirty_metadata WHERE namespace=?", namespace); err != nil {
		return err
	}
	var mode string
	if err := conn.QueryRowContext(ctx, "PRAGMA journal_mode=DELETE").Scan(&mode); err != nil {
		return err
	}
	if mode != "delete" {
		return errors.New("Could not checkpoint the DirtyPlugins backup")
	}
	return nil
}

// BackupTo makes an online backup at a new path.
func BackupTo(conn *sql.Conn, target string) (err error) {
	file, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			os.Remove(target)
		}
	}()
	if err = file.Close(); err != nil {
		return err
	}
	return conn.Raw(func(driver any) error {
		source, ok := driver.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		})
		if !ok {
			return errors.New("SQLite backup is unavailable")
		}
		copy, err := source.NewBackup(fileURI(target))
		if err != nil {
			return err
		}
		// Like Python's Connection.backup, wait out another connection's lock.
		deadline := time.Now().Add(busyWait)
		for {
			more, stepErr := copy.Step(-1)
			var sqliteErr *sqlite.Error
			if errors.As(stepErr, &sqliteErr) && (sqliteErr.Code()&255 == 5 || sqliteErr.Code()&255 == 6) && time.Now().Before(deadline) {
				time.Sleep(250 * time.Millisecond)
				continue
			}
			if stepErr == nil && more {
				continue
			}
			return errors.Join(stepErr, copy.Finish())
		}
	})
}
