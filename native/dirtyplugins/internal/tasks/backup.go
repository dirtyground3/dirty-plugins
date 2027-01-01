package tasks

import (
	"archive/zip"
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/disk"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	backupNamespace = "dirtyTasks.backup"
	backupPrefix    = ".dirty-backup-"
	backupFormat    = "dirty-backup-20060102_150405.zip"
	backupQuery     = "{configuration{general{databasePath backupDirectoryPath blobsPath blobsStorage configFilePath scrapersPath}} version{version}}"
)

var backupName = regexp.MustCompile(`^dirty-backup-[0-9]{8}_[0-9]{6}\.zip$`)
var backupFileError = errors.New("Could not read or write a backup file. Check Stash logs.")

type backupResult struct {
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	Files   int    `json:"files"`
	Removed int    `json:"removed"`
	missing []string
}

func backupStatus(conn *sql.Conn) (map[string]any, error) {
	result := map[string]any{}
	err := storage.Metadata(conn, backupNamespace, "status", &result)
	return result, err
}

// backupView adds what the backup folder holds, because the record of the last backup is lost
// with the plugin's database. Without an answer from the folder, the record is all there is.
func backupView(conn *sql.Conn, connection *stash.Connection) (map[string]any, error) {
	status, err := backupStatus(conn)
	if err != nil {
		return nil, err
	}
	folder, _, err := BackupFolder(conn, connection)
	if err != nil {
		return status, nil
	}
	status["path"] = folder
	backups, err := backupsIn(folder)
	if err != nil {
		return status, nil
	}
	found := map[string]any{"count": len(backups)}
	if len(backups) > 0 {
		info, err := os.Stat(filepath.Join(folder, backups[0]))
		made, known := BackupTime(backups[0])
		if err != nil || !known {
			return status, nil
		}
		found["time"], found["size"] = seconds(made), info.Size()
	}
	status["folder"] = found
	return status, nil
}

// BackupFolder is where backups are saved: the chosen folder, or Stash's own.
func BackupFolder(conn *sql.Conn, connection *stash.Connection) (folder string, chosen bool, err error) {
	options, _, err := readBackup(conn)
	if err != nil || options.Folder != "" {
		return options.Folder, true, err
	}
	folder, err = StashFolder(connection)
	return folder, false, err
}

// StashFolder is Stash's own backup folder.
func StashFolder(connection *stash.Connection) (string, error) {
	var stash stashBackup
	err := call(connection, backupQuery, nil, &stash)
	return stash.folder(), err
}

// BackupTime reads from its name when a backup was made. Other files have no such name.
func BackupTime(name string) (time.Time, bool) {
	made, err := time.ParseInLocation(backupFormat, name, time.Local)
	return made, err == nil && backupName.MatchString(name)
}

func runBackup(conn *sql.Conn, dirtyPath string, connection *stash.Connection, automationTrigger string, log io.Writer) (any, error) {
	var options backupOptions
	var current, decided string
	if err := storage.Read(conn, func() error {
		execution, err := readExecution(conn)
		if err != nil {
			return err
		}
		current = execution.Triggers["backup"]
		options, decided, err = readBackup(conn)
		return err
	}); err != nil {
		return nil, err
	}
	if automationTrigger != "" && current != automationTrigger {
		protocol.Log(log, 'i', "DirtyTasks skipped a queued backup because its trigger changed before it started.")
		return map[string]bool{"skipped": true}, nil
	}
	result, err := createBackup(conn, dirtyPath, connection, options, log)
	if err == nil {
		folder := filepath.Dir(result.Path)
		if decided != "*" && decided != folder {
			// Backups from before this installation, or in another folder, can be the only copy of lost data.
			if backups, err := backupsIn(folder); err != nil || len(backups) > 1 {
				options.Keep = 0
			}
		}
		if len(result.missing) > 0 {
			protocol.Log(log, 'w', "DirtyTasks found no "+strings.Join(result.missing, " and no ")+" to back up. Older backups may still have them, so none was removed.")
		} else {
			result.Removed, err = pruneBackups(folder, options.Keep)
		}
		if result.Removed > 0 {
			protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks removed %d older backups, keeping the newest %d.", result.Removed, options.Keep))
		}
	}
	if err != nil {
		var pathError *os.PathError
		var linkError *os.LinkError
		if errors.As(err, &pathError) || errors.As(err, &linkError) {
			err = backupFileError
		}
		recordErr := storage.Write(conn, func() error {
			status, errRead := backupStatus(conn)
			if errRead != nil {
				return errRead
			}
			status["failure"] = map[string]any{"time": seconds(now()), "error": err.Error()}
			return storage.PutMetadata(conn, backupNamespace, "status", status)
		})
		if recordErr != nil {
			protocol.Log(log, 'w', "DirtyTasks could not record the backup failure.")
		}
		return nil, err
	}
	success := struct {
		backupResult
		Time float64 `json:"time"`
		Keep int     `json:"keep"`
	}{result, seconds(now()), options.Keep}
	return result, storage.Write(conn, func() error {
		return storage.PutMetadata(conn, backupNamespace, "status", map[string]any{"success": success})
	})
}

type backupEntry struct {
	path, name string
	size       int64
	method     uint16
}

type stashBackup struct {
	Configuration struct {
		General struct {
			DatabasePath, BackupDirectoryPath, BlobsPath, BlobsStorage, ConfigFilePath, ScrapersPath string
		}
	}
	Version struct{ Version *string }
}

// folder is Stash's own backup folder.
func (s stashBackup) folder() string {
	general := s.Configuration.General
	return cmp.Or(general.BackupDirectoryPath, filepath.Dir(general.DatabasePath))
}

type backupManifest struct {
	Created      string            `json:"created"`
	StashVersion *string           `json:"stashVersion"`
	Databases    []string          `json:"databases"`
	Files        int               `json:"files"`
	RestoreTo    map[string]string `json:"restoreTo"`
}

func createBackup(conn *sql.Conn, dirtyPath string, connection *stash.Connection, options backupOptions, log io.Writer) (backupResult, error) {
	var result backupResult
	var stash stashBackup
	if err := call(connection, backupQuery, nil, &stash); err != nil {
		return result, err
	}
	general := stash.Configuration.General
	database, err := fileInfo(general.DatabasePath)
	if err != nil {
		return result, err
	}
	if database == nil {
		return result, errors.New("Stash's database file was not found")
	}
	destination := cmp.Or(options.Folder, stash.folder())
	if err := os.MkdirAll(destination, 0700); err != nil {
		return result, err
	}
	manifest := backupManifest{
		Created: now().Local().Format(time.RFC3339), StashVersion: stash.Version.Version,
		Databases: []string{database.Name()}, RestoreTo: map[string]string{database.Name(): general.DatabasePath},
	}
	databases := []backupEntry{{general.DatabasePath, database.Name(), database.Size(), zip.Deflate}}
	if options.DirtyPlugins {
		dirty, err := fileInfo(dirtyPath)
		if err != nil {
			return result, err
		}
		if dirty != nil {
			databases = append(databases, backupEntry{dirtyPath, dirty.Name(), dirty.Size(), zip.Deflate})
			manifest.Databases = append(manifest.Databases, dirty.Name())
			manifest.RestoreTo[dirty.Name()] = dirtyPath
		}
	}
	entries, missing, err := collectBackupFiles(stash, options, destination, manifest.RestoreTo)
	if err != nil {
		return result, err
	}
	manifest.Files = len(entries)
	var dbSize, total int64
	names := map[string]bool{"backup.json": true}
	for _, entry := range append(slices.Clone(databases), entries...) {
		if names[entry.name] || !fs.ValidPath(entry.name) || strings.Contains(entry.name, `\`) {
			return result, errors.New("Backup files must have distinct, portable archive names.")
		}
		names[entry.name] = true
		total += entry.size
	}
	for _, entry := range databases {
		dbSize += entry.size
	}
	free, err := freeSpace(destination)
	if err != nil {
		return result, backupFileError
	}
	if free < uint64(total+dbSize) {
		return result, fmt.Errorf("Not enough free space in the backup folder for about %.1f MB", float64(total+dbSize)/1048576)
	}
	name := now().Local().Format(backupFormat)
	final := filepath.Join(destination, name)
	progress := -1.0
	var done int64
	advance := func(size int64) {
		done += size
		fraction := float64(done) / float64(max(1, total))
		if fraction-progress >= 0.01 {
			progress = fraction
			reportProgress(log, fraction)
		}
	}
	size, err := writeBackup(conn, final, databases, entries, manifest, advance)
	if err != nil {
		return result, err
	}
	reportProgress(log, 1)
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks backed up %s and %d files (%.1f MB).", strings.Join(manifest.Databases, ", "), len(entries), float64(size)/1048576))
	return backupResult{Path: final, Size: size, Files: len(databases) + len(entries), missing: missing}, nil
}

func fileInfo(path string) (fs.FileInfo, error) {
	if path == "" {
		return nil, nil
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) || err == nil && !info.Mode().IsRegular() {
		return nil, nil
	}
	return info, err
}

// collectBackupFiles lists the chosen files. missing names what every library with these settings has,
// and the scrapers when only an earlier backup has them.
func collectBackupFiles(stash stashBackup, options backupOptions, destination string, restore map[string]string) (entries []backupEntry, missing []string, err error) {
	general := stash.Configuration.General
	if config := general.ConfigFilePath; options.Configuration && config != "" {
		parent := filepath.Dir(config)
		info, err := fileInfo(config)
		if err != nil {
			return nil, nil, err
		}
		if info == nil {
			missing = append(missing, "Stash configuration")
		} else {
			for _, name := range []string{info.Name(), "custom.css", "custom.js", "custom-locales.json"} {
				path := filepath.Join(parent, name)
				info, err := fileInfo(path)
				if err != nil {
					return nil, nil, err
				}
				if info != nil {
					entries = append(entries, backupEntry{path, name, info.Size(), zip.Deflate})
				}
			}
		}
		restore["configuration"] = parent
	}
	destinationInfo, err := os.Stat(destination)
	if err != nil {
		return nil, nil, err
	}
	for _, folder := range []struct {
		path, prefix string
		enabled      bool
		method       uint16
	}{
		{general.BlobsPath, "blobs", options.Blobs && general.BlobsStorage == "FILESYSTEM", zip.Store},
		{general.ScrapersPath, "scrapers", options.Scrapers, zip.Deflate},
	} {
		if !folder.enabled || folder.path == "" {
			continue
		}
		count := len(entries)
		entries, err = collectBackupFolder(entries, folder.path, folder.prefix, folder.method, destinationInfo)
		if err != nil {
			return nil, nil, err
		}
		if len(entries) > count {
			restore[folder.prefix] = folder.path
		} else if folder.prefix == "blobs" || earlierBackupHas(destination, folder.prefix) {
			missing = append(missing, folder.prefix)
		}
	}
	return entries, missing, nil
}

// earlierBackupHas tells whether a backup in the folder has files of this part. One that cannot be
// opened may have them, unless it is no archive at all.
func earlierBackupHas(folder, prefix string) bool {
	backups, err := backupsIn(folder)
	if err != nil {
		return true
	}
	return slices.ContainsFunc(backups, func(name string) bool {
		archive, err := zip.OpenReader(filepath.Join(folder, name))
		if err != nil {
			return !errors.Is(err, zip.ErrFormat)
		}
		defer archive.Close()
		return slices.ContainsFunc(archive.File, func(file *zip.File) bool { return strings.HasPrefix(file.Name, prefix+"/") })
	})
}

func collectBackupFolder(entries []backupEntry, folder, prefix string, method uint16, destination fs.FileInfo) ([]backupEntry, error) {
	root, err := filepath.EvalSymlinks(folder)
	if errors.Is(err, os.ErrNotExist) {
		return entries, nil
	}
	if err != nil {
		return nil, err
	}
	rootInfo, err := os.Stat(root)
	if err != nil || !rootInfo.IsDir() {
		return entries, err
	}
	err = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		name := entry.Name()
		if entry.IsDir() {
			if path != root && name == "__pycache__" {
				return fs.SkipDir
			}
			if path != root && strings.HasPrefix(name, backupPrefix) {
				parent, err := os.Stat(filepath.Dir(path))
				if err != nil {
					return err
				}
				if os.SameFile(destination, parent) {
					return fs.SkipDir
				}
			}
			return nil
		}
		if strings.HasSuffix(name, ".pyc") {
			return nil
		}
		if backupName.MatchString(strings.TrimSuffix(name, ".partial")) {
			parent, err := os.Stat(filepath.Dir(path))
			if err != nil {
				return err
			}
			if os.SameFile(destination, parent) {
				return nil
			}
		}
		info, err := fileInfo(path)
		if err != nil || info == nil {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		entries = append(entries, backupEntry{path, prefix + "/" + filepath.ToSlash(relative), info.Size(), method})
		return nil
	})
	return entries, err
}

func writeBackup(conn *sql.Conn, final string, databases, entries []backupEntry, manifest backupManifest, advance func(int64)) (int64, error) {
	partial := final + ".partial"
	file, err := os.OpenFile(partial, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if errors.Is(err, os.ErrExist) {
		return 0, backupCollision(final)
	}
	if err != nil {
		return 0, err
	}
	published := false
	defer func() {
		file.Close()
		if !published {
			os.Remove(partial)
		}
	}()
	if _, err := os.Lstat(final); err == nil {
		return 0, backupCollision(final)
	} else if !errors.Is(err, os.ErrNotExist) {
		return 0, err
	}
	temporary, err := os.MkdirTemp(filepath.Dir(final), backupPrefix)
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(temporary)
	archive := zip.NewWriter(file)
	for index, database := range databases {
		target := filepath.Join(temporary, database.name)
		if index == 0 {
			err = storage.SnapshotFile(database.path, target)
		} else if err = storage.BackupTo(conn, target); err == nil {
			err = storage.ScrubBackupMetadata(target, "dirtyTasks.secrets")
		}
		if err != nil {
			return 0, fmt.Errorf("Could not copy the %s database for backup.", []string{"Stash", "DirtyPlugins"}[index])
		}
		if err := addBackupFile(archive, backupEntry{path: target, name: database.name, method: database.method}); err != nil {
			return 0, err
		}
		if err := os.Remove(target); err != nil {
			return 0, err
		}
		advance(database.size)
	}
	for _, file := range entries {
		if err := addBackupFile(archive, file); err != nil {
			return 0, err
		}
		advance(file.size)
	}
	member, err := archive.Create("backup.json")
	if err != nil {
		return 0, err
	}
	encoder := json.NewEncoder(member)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(manifest); err != nil {
		return 0, err
	}
	if err := archive.Close(); err != nil {
		return 0, err
	}
	info, err := file.Stat()
	if err != nil {
		return 0, err
	}
	if err := file.Sync(); err != nil {
		return 0, err
	}
	if err := file.Close(); err != nil {
		return 0, err
	}
	// The exclusive partial path serializes calls publishing the same timestamp.
	if err := os.Rename(partial, final); err != nil {
		return 0, err
	}
	published = true
	return info.Size(), nil
}

func backupCollision(final string) error {
	return fmt.Errorf("A backup named %s already exists; run the task again", filepath.Base(final))
}

func addBackupFile(archive *zip.Writer, entry backupEntry) error {
	file, err := os.Open(entry.path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return backupFileError
	}
	header, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	header.Name, header.Method = entry.name, entry.method
	member, err := archive.CreateHeader(header)
	if err != nil {
		return err
	}
	_, err = io.Copy(member, file)
	return err
}

// backupsIn lists the backups in a folder, newest first.
func backupsIn(folder string) (backups []string, err error) {
	entries, err := os.ReadDir(folder)
	for _, entry := range entries {
		if entry.Type().IsRegular() && backupName.MatchString(entry.Name()) {
			backups = append(backups, entry.Name())
		}
	}
	slices.Reverse(backups) // ReadDir sorts from oldest to newest.
	return backups, err
}

func pruneBackups(folder string, keep int) (int, error) {
	if keep == 0 {
		return 0, nil
	}
	backups, err := backupsIn(folder)
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, name := range backups[min(keep, len(backups)):] {
		if err := os.Remove(filepath.Join(folder, name)); err != nil {
			if !errors.Is(err, os.ErrNotExist) {
				return removed, err
			}
		} else {
			removed++
		}
	}
	return removed, nil
}

func reportProgress(log io.Writer, fraction float64) {
	protocol.Log(log, 'p', strconv.FormatFloat(fraction, 'f', -1, 64))
}

func freeSpace(folder string) (uint64, error) {
	_, free, err := disk.Usage(folder)
	return free, err
}
