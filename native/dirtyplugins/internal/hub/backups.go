package hub

import (
	"archive/zip"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/rank"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/tasks"
)

const (
	databaseName  = "dirty_plugins.sqlite3"
	multiscreenID = "multiscreen"
	// undoNamespace marks the copy made before an import with the plugins that importing it puts back,
	// because one without any data yet would not show in it.
	undoNamespace = "dirtyPlugins.undo"
)

// databaseCopy matches the copies storage.Backup makes.
var databaseCopy = regexp.MustCompile(`^dirty_plugins-backup-([0-9]{8}T[0-9]{6}Z)(-[0-9a-f]{32})?\.sqlite3$`)

type backupError string

func (e backupError) Error() string { return string(e) }

type unreadableBackup struct{ error }

func (unreadableBackup) PublicMessage() string {
	return "This backup could not be read or imported. Check Stash logs."
}

type unusableFolder struct{ error }

func (unusableFolder) PublicMessage() string {
	return "The backup folder cannot be used. Check its drive, or choose another folder."
}

type backupRequest struct {
	Folder  string   `json:"folder"`
	Path    string   `json:"path"`
	Plugins []string `json:"plugins"`
}

type backupFile struct {
	Path string `json:"path"`
	Time int64  `json:"time"`
}

// backupPart is what a backup holds of one plugin.
type backupPart struct {
	ID string `json:"id"`
	// Battles counts DirtyRank's choices, and is -1 when an earlier version stored them in another way.
	Battles int `json:"battles,omitempty"`
}

func isBackupMode(mode string) bool {
	return slices.Contains([]string{"backupFolder", "setBackupFolder", "backupList", "backupContents", "backupImport"}, mode)
}

func runBackupMode(root, mode string, request protocol.Request) (any, error) {
	var args backupRequest
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	switch mode {
	case "backupFolder", "setBackupFolder":
		return storage.WithDatabase(root, func(conn *sql.Conn, path string) (any, error) {
			if mode == "setBackupFolder" {
				if err := tasks.SetBackupFolder(conn, args.Folder); err != nil {
					return nil, err
				}
			}
			folder, chosen := sharedFolder(conn, path, request.ServerConnection)
			return map[string]any{"folder": folder, "chosen": chosen, "inStash": !chosen || stashOwns(folder, request.ServerConnection)}, nil
		})
	case "backupList":
		return backupList(root, request, args.Folder)
	}
	if _, known := backupTime(filepath.Base(args.Path)); !known || !filepath.IsAbs(args.Path) {
		return nil, backupError("Choose a backup made by Dirty Plugins")
	}
	importing := mode == "backupImport"
	if importing && (len(args.Plugins) == 0 || slices.ContainsFunc(args.Plugins, func(id string) bool { return !Managed(id) })) {
		return nil, backupError("Choose the plugins to import")
	}
	result, err := withBackupCopy(root, args.Path, func(conn *sql.Conn, path string) (any, error) {
		if !importing {
			return backupContents(conn)
		}
		if err := storage.Write(conn, func() error { return prepareImport(conn, args.Plugins) }); err != nil {
			return nil, err
		}
		// Importing this copy undoes the import. The drive with the backup
		// folder may be away.
		if _, err := saveCopy(conn, path, request.ServerConnection); err != nil {
			if _, err := storage.Backup(conn, filepath.Dir(path)); err != nil {
				return nil, err
			}
		}
		return map[string]any{}, storage.Write(conn, func() error { return importBackup(conn, args.Plugins) })
	})
	var shown backupError
	if err != nil && !errors.As(err, &shown) && !errors.Is(err, storage.ErrBackupVersion) {
		return nil, unreadableBackup{err}
	}
	return result, err
}

// sharedFolder is the one folder for the backups of DirtyTasks and the copies made here, whether or not
// DirtyTasks is installed. Without a chosen folder it is Stash's own, or that of the database when Stash
// does not answer.
func sharedFolder(conn *sql.Conn, path string, connection *stash.Connection) (folder string, chosen bool) {
	folder, chosen, err := tasks.BackupFolder(conn, connection)
	if err != nil || !filepath.IsAbs(folder) {
		return filepath.Dir(path), false
	}
	return filepath.Clean(folder), chosen
}

// stashOwns tells whether a chosen folder is Stash's own backup folder. A folder that is away is another one.
func stashOwns(folder string, connection *stash.Connection) bool {
	own, err := tasks.StashFolder(connection)
	if err != nil {
		return false
	}
	first, err := os.Stat(folder)
	if err != nil {
		return false
	}
	second, err := os.Stat(own)
	return err == nil && os.SameFile(first, second)
}

// saveCopy copies the database into the shared folder.
func saveCopy(conn *sql.Conn, path string, connection *stash.Connection) (any, error) {
	folder, _ := sharedFolder(conn, path, connection)
	if err := os.MkdirAll(folder, 0700); err != nil {
		return nil, unusableFolder{err}
	}
	copied, err := storage.Backup(conn, folder)
	if err != nil {
		return nil, unusableFolder{err}
	}
	return map[string]string{"path": copied}, nil
}

// backupTime tells from its name whether a file is a backup, and when it was made.
func backupTime(name string) (time.Time, bool) {
	if found := databaseCopy.FindStringSubmatch(name); found != nil {
		made, err := time.Parse("20060102T150405Z", found[1])
		return made, err == nil
	}
	return tasks.BackupTime(name)
}

// backupList finds the backups in a folder, or in the shared one.
func backupList(root string, request protocol.Request, folder string) (any, error) {
	if folder == "" {
		_, err := storage.WithDatabase(root, func(conn *sql.Conn, path string) (any, error) {
			folder, _ = sharedFolder(conn, path, request.ServerConnection)
			return nil, nil
		})
		if err != nil {
			return nil, err
		}
	}
	backups := []backupFile{}
	entries, _ := os.ReadDir(folder)
	for _, entry := range entries {
		if made, known := backupTime(entry.Name()); known && entry.Type().IsRegular() {
			backups = append(backups, backupFile{filepath.Join(folder, entry.Name()), made.Unix()})
		}
	}
	slices.SortFunc(backups, func(a, b backupFile) int { return cmp.Compare(b.Time, a.Time) })
	return map[string]any{"backups": backups}, nil
}

// withBackupCopy attaches a private copy of the backup's database, so the backup itself is only read.
func withBackupCopy(root, path string, operation func(*sql.Conn, string) (any, error)) (any, error) {
	folder, err := os.MkdirTemp("", "dirty-plugins-import-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(folder)
	copied := filepath.Join(folder, databaseName)
	if err := copyDatabase(path, copied); err != nil {
		return nil, err
	}
	return storage.WithDatabase(root, func(conn *sql.Conn, path string) (result any, err error) {
		err = storage.WithBackup(conn, copied, func() error {
			result, err = operation(conn, path)
			return err
		})
		return result, err
	})
}

func copyDatabase(path, target string) error {
	open := func() (io.ReadCloser, error) { return os.Open(path) }
	if filepath.Ext(path) == ".zip" {
		archive, err := zip.OpenReader(path)
		if err != nil {
			return err
		}
		defer archive.Close()
		index := slices.IndexFunc(archive.File, func(file *zip.File) bool { return file.Name == databaseName })
		if index < 0 {
			return backupError("This backup was made without the DirtyPlugins database")
		}
		open = archive.File[index].Open
	}
	source, err := open()
	if err != nil {
		return err
	}
	defer source.Close()
	file, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, source)
	return errors.Join(err, file.Close())
}

func backupContents(conn *sql.Conn) (any, error) {
	settings, err := storage.BackupSettings(conn)
	if err != nil {
		return nil, err
	}
	battles, err := rank.BackupBattles(conn)
	if err != nil {
		return nil, err
	}
	var grids bool
	if err := conn.QueryRowContext(context.Background(),
		"SELECT EXISTS(SELECT 1 FROM backup.sqlite_master WHERE name='dirty_multiscreen_grids')").Scan(&grids); err != nil {
		return nil, err
	}
	undone := []string{}
	if err := storage.BackupMetadata(conn, undoNamespace, "plugins", &undone); err != nil {
		return nil, err
	}
	parts := []backupPart{}
	for _, id := range managedIDs {
		part := backupPart{ID: id}
		if id == rank.PluginID {
			part.Battles = battles
		}
		if len(settings[id]) > 0 || part.Battles != 0 || grids && id == multiscreenID || slices.Contains(undone, id) {
			parts = append(parts, part)
		}
	}
	return map[string]any{"plugins": parts}, nil
}

// prepareImport makes the copy that follows complete: it gets even the empty tables of these plugins,
// so importing it removes what the import brings.
func prepareImport(conn *sql.Conn, plugins []string) error {
	for _, id := range plugins {
		var err error
		switch id {
		case rank.PluginID:
			err = rank.PrepareImport(conn)
		case multiscreenID:
			_, err = conn.ExecContext(context.Background(), gridsTable+";"+layoutsTable)
		}
		if err != nil {
			return err
		}
	}
	return storage.PutMetadata(conn, undoNamespace, "plugins", plugins)
}

// importBackup puts each plugin back to how it is in the attached backup.
func importBackup(conn *sql.Conn, plugins []string) error {
	settings, err := storage.BackupSettings(conn)
	if err != nil {
		return err
	}
	for _, id := range plugins {
		if err := importPlugin(conn, id, settings[id]); err != nil {
			return err
		}
	}
	_, err = conn.ExecContext(context.Background(), "DELETE FROM main.dirty_metadata WHERE namespace=?", undoNamespace)
	return err
}

func importPlugin(conn *sql.Conn, id string, settings map[string]json.RawMessage) error {
	values := make(map[string]any, len(settings))
	for key, value := range settings {
		values[key] = value
	}
	switch id {
	case rank.PluginID:
		return rank.Import(conn, values)
	case tasks.PluginID:
		return tasks.ImportSettings(conn, values)
	case multiscreenID:
		for _, table := range []string{"dirty_multiscreen_grids", "dirty_multiscreen_layouts"} {
			if err := storage.CopyFromBackup(conn, table); err != nil {
				return err
			}
		}
	}
	_, err := storage.ReplaceInWrite(conn, id, values, nil)
	return err
}
