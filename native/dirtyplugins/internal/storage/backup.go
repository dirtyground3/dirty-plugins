package storage

import (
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
	var id [16]byte
	rand.Read(id[:])
	name := fmt.Sprintf("dirty_plugins-backup-%s-%x.sqlite3", time.Now().UTC().Format("20060102T150405Z"), id)
	target := filepath.Join(filepath.Dir(path), name)
	if err := backupTo(conn, target); err != nil {
		return nil, err
	}
	return map[string]string{"path": target}, nil
}

func backupTo(conn *sql.Conn, target string) (err error) {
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
		_, err = copy.Step(-1)
		return errors.Join(err, copy.Finish())
	})
}
