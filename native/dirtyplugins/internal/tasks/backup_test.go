package tasks

import (
	"archive/zip"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func TestBackupTaskCopiesLiveDatabasesAndSavedFiles(t *testing.T) {
	root := t.TempDir()
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	stashDB := filepath.Join(root, "stash.sqlite")
	live, err := sql.Open("sqlite", stashDB)
	if err != nil {
		t.Fatal(err)
	}
	defer live.Close()
	if _, err := live.Exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE scenes (title TEXT); INSERT INTO scenes VALUES ('committed to WAL')"); err != nil {
		t.Fatal(err)
	}
	uncommitted, err := live.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer uncommitted.Rollback()
	if _, err := uncommitted.Exec("INSERT INTO scenes VALUES ('uncommitted')"); err != nil {
		t.Fatal(err)
	}
	hubRoot := filepath.Join(root, "dirtyPlugins")
	destination := filepath.Join(root, "scrapers", "backups")
	for name, content := range map[string]string{
		"config.yml": "test config", "custom.css": "test css", "blobs/ab/test": "image",
		"scrapers/example.yml": "test scraper", "scrapers/backups/notes.txt": "keep notes",
		"scrapers/backups/.dirty-backup-left/file":                  "interrupted copy",
		"scrapers/backups/dirty-backup-20260101_000000.zip":         "old backup",
		"scrapers/backups/dirty-backup-20260101_000000.zip.partial": "interrupted zip",
		"scrapers/__pycache__/example.pyc":                          "cache",
	} {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	oldCall := call
	t.Cleanup(func() { call = oldCall })
	dbPath := stashDB
	call = func(_ *stash.Connection, query string, _ map[string]any, target any) error {
		if strings.Contains(query, "findScene(") {
			return json.Unmarshal([]byte(`{"s5":{"id":"5"}}`), target)
		}
		if query != backupQuery {
			t.Fatalf("unexpected GraphQL call %q", query)
		}
		data := target.(*stashBackup)
		general := &data.Configuration.General
		general.DatabasePath = dbPath
		general.BackupDirectoryPath = filepath.Join(root, "unused")
		general.ConfigFilePath = filepath.Join(root, "config.yml")
		general.BlobsStorage = "FILESYSTEM"
		general.BlobsPath = filepath.Join(root, "blobs")
		general.ScrapersPath = filepath.Join(root, "scrapers")
		version := "0.32.0"
		data.Version.Version = &version
		return nil
	}
	at := clock(t, time.Date(2026, 12, 19, 13, 30, 0, 0, time.Local))
	run := func(mode string, args map[string]any) (any, error) {
		return Run(mode, request(args), hubRoot, io.Discard)
	}
	_, err = storage.WithDatabase(hubRoot, func(conn *sql.Conn, _ string) (any, error) {
		save(t, conn, map[string]any{"backup": map[string]any{"folder": destination, "keep": 1}})
		return nil, storage.PutMetadata(conn, "dirtyTasks.secrets", "legacy", "discard-this-secret")
	})
	if err != nil {
		t.Fatal(err)
	}
	value, err := run("", map[string]any{"task": "backup"})
	if err != nil {
		t.Fatal(err)
	}
	backup := value.(backupResult)
	if backup.Removed != 1 || backup.Files != 7 || backup.Size == 0 || filepath.Dir(backup.Path) != destination {
		t.Fatalf("unexpected backup result %+v", backup)
	}
	verifyBackupZip(t, backup.Path, destination)
	if _, err := run("", map[string]any{"task": "backup"}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("a backup in the same second should leave the previous archive intact: %v", err)
	}
	verifyBackupZip(t, backup.Path, destination)
	status, err := run("backupStatus", nil)
	if folder, _ := status.(map[string]any)["folder"].(map[string]any); folder["count"] != 1 || folder["size"] != backup.Size || folder["time"] != seconds(*at) {
		t.Fatalf("the status must tell what the folder holds: %v", status)
	}
	if err != nil || len(status.(map[string]any)) != 4 || status.(map[string]any)["path"] != destination {
		t.Fatalf("a failed backup must preserve the previous success: %v, %v", status, err)
	}
	if result, err := run("", map[string]any{"task": "backup", "automationTrigger": "identify"}); err != nil || result.(map[string]bool)["skipped"] != true {
		t.Fatalf("changed trigger must skip the queued backup: %v, %v", result, err)
	}
	*at = at.Add(time.Minute)
	dbPath = filepath.Join(root, "invalid.sqlite")
	if err := os.WriteFile(dbPath, []byte("not a SQLite database"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := run("", map[string]any{"task": "backup"}); err == nil || !strings.Contains(err.Error(), "Could not copy the Stash database") {
		t.Fatalf("corrupt database must fail without exposing its path: %v", err)
	}
	files, err := os.ReadDir(destination)
	if err != nil || len(files) != 4 {
		t.Fatalf("failure must clean up its temporary files: %v, %v", files, err)
	}
	dbPath = stashDB
	if _, err := run("saveTaskSettings", map[string]any{
		"section": "execution", "expectedRevision": json.Number("0"),
		"settings": map[string]any{"backup": "identify", "encoding": map[string]any{}, "schedules": map[string]any{}},
	}); err != nil {
		t.Fatal(err)
	}
	source := job{trigger: "identify", id: "19", startTime: at.Format(time.RFC3339)}
	if _, err := storage.WithDatabase(hubRoot, func(conn *sql.Conn, _ string) (any, error) {
		return record(conn, source, 5)
	}); err != nil {
		t.Fatal(err)
	}
	result, err := run("automation", map[string]any{"source": source.key()})
	if err != nil || result.(map[string]any)["backup"].(backupResult).Size == 0 {
		t.Fatalf("Identify automation must make a backup: %v, %v", result, err)
	}
	repeated, err := run("automation", map[string]any{"source": source.key()})
	if err != nil || repeated.(map[string]any)["skipped"] != "nothing recorded" {
		t.Fatalf("an Identify job can only take the recorded backup once: %v, %v", repeated, err)
	}
	status, err = run("backupStatus", nil)
	if err != nil || len(status.(map[string]any)) != 3 || status.(map[string]any)["success"] == nil {
		t.Fatalf("success must clear an earlier failure: %v, %v", status, err)
	}
}

func verifyBackupZip(t *testing.T, path, destination string) {
	t.Helper()
	archive, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer archive.Close()
	var names []string
	for _, file := range archive.File {
		names = append(names, file.Name)
		if file.Name == "blobs/ab/test" && file.Method != zip.Store {
			t.Error("blob should use ZIP store")
		}
	}
	slices.Sort(names)
	want := []string{"backup.json", "blobs/ab/test", "config.yml", "custom.css", "dirty_plugins.sqlite3", "scrapers/backups/notes.txt", "scrapers/example.yml", "stash.sqlite"}
	if !slices.Equal(names, want) {
		t.Fatalf("backup members: got %v, want %v", names, want)
	}
	var manifest backupManifest
	raw, err := fs.ReadFile(&archive.Reader, "backup.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &manifest); err != nil || manifest.Files != 5 ||
		manifest.StashVersion == nil || *manifest.StashVersion != "0.32.0" ||
		manifest.RestoreTo["scrapers"] != filepath.Dir(destination) {
		t.Fatalf("backup manifest: %+v, %v", manifest, err)
	}
	dir := t.TempDir()
	for _, check := range []struct {
		name, query, want string
	}{
		{"stash.sqlite", "SELECT group_concat(title) FROM scenes", "committed to WAL"},
		{"dirty_plugins.sqlite3", "SELECT count(*) FROM dirty_metadata WHERE namespace='dirtyTasks.secrets'", "0"},
	} {
		data, err := fs.ReadFile(&archive.Reader, check.name)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), "discard-this-secret") {
			t.Fatal("legacy backup credentials remain in the SQLite file")
		}
		path := filepath.Join(dir, check.name)
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		db, err := sql.Open("sqlite", path)
		if err != nil {
			t.Fatal(err)
		}
		var actual string
		err = db.QueryRow(check.query).Scan(&actual)
		db.Close()
		if err != nil || actual != check.want {
			t.Fatalf("%s: got %q, want %q (%v)", check.name, actual, check.want, err)
		}
	}
}

func TestTaskSettingsKeepLegacySectionsAndRevisions(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		save(t, conn, map[string]any{
			"organization": map[string]any{"approvedPlanDigest": "existing"},
			"execution": map[string]any{"move": "generate", "encoding": map[string]any{"a": "scan"},
				"schedules": map[string]any{"backup": map[string]any{"time": "03:00", "days": []any{6, 0, true, 6}}}},
		})
		if err := storage.PutMetadata(conn, settingsNamespace, "backup", 11); err != nil {
			t.Fatal(err)
		}
		snapshot, err := taskSettings(conn, "getTaskSettings", taskArgs{Section: "execution"})
		if err != nil {
			t.Fatal(err)
		}
		execution := snapshot.(sectionSnapshot).Settings.(executionConfig)
		if execution.Triggers["move"] != "manual" || !slices.Equal(execution.Schedules["backup"].Days, []int{0, 6}) {
			t.Fatalf("legacy execution normalized incorrectly: %v", execution)
		}
		args := taskArgs{Section: "backup", Settings: json.RawMessage(`{"folder":"relative","keep":3}`), ExpectedRevision: new(int64(11))}
		if _, err := taskSettings(conn, "saveTaskSettings", args); err == nil || !strings.Contains(err.Error(), "full backup folder path") {
			t.Fatalf("relative folder should be rejected: %v", err)
		}
		for _, wrong := range []string{`{"keep":"3"}`, `{"keep":-1}`, `{"blobs":1}`, `[]`} {
			if _, err := validateSection("backup", json.RawMessage(wrong)); err == nil {
				t.Errorf("accepted backup settings %s", wrong)
			}
		}
		args.Settings = json.RawMessage(`{"folder":"","keep":3,"blobs":false}`)
		snapshot, err = taskSettings(conn, "saveTaskSettings", args)
		if err != nil || snapshot.(sectionSnapshot).Revision != 12 || snapshot.(sectionSnapshot).Settings.(backupOptions).Blobs {
			t.Fatalf("backup save failed: %v, %v", snapshot, err)
		}
		if _, err := taskSettings(conn, "saveTaskSettings", args); err == nil || !strings.Contains(err.Error(), "another session") {
			t.Fatalf("stale section save should be rejected: %v", err)
		}
		var organization map[string]any
		err = storage.Section(conn, PluginID, "organization", &organization)
		revision, revErr := pluginRevision(conn)
		if err != nil || revErr != nil || organization["approvedPlanDigest"] != "existing" || revision != 2 {
			t.Fatalf("saving backup must preserve organization and advance shared revision once: %v, %d, %v, %v", organization, revision, err, revErr)
		}
		// DirtyPlugins chooses the folder, also while a DirtyTasks page is open. That page does not send it.
		folder := t.TempDir()
		if err := SetBackupFolder(conn, folder); err != nil {
			t.Fatal(err)
		}
		args.Settings, args.ExpectedRevision = json.RawMessage(`{"keep":4}`), new(int64(12))
		snapshot, err = taskSettings(conn, "saveTaskSettings", args)
		if err != nil || snapshot.(sectionSnapshot).Settings.(backupOptions).Folder != folder {
			t.Fatalf("saving another choice changed the folder: %v, %v", snapshot, err)
		}
		if view, err := backupView(conn, nil); err != nil || view["path"] != folder {
			t.Fatalf("DirtyTasks shows %v, want %s (%v)", view["path"], folder, err)
		}
	})
}

// Only a new installation deletes old backups by itself. Whoever has some keeps them all until they choose a limit.
func TestDefaultLimitNeverDeletesEarlierBackups(t *testing.T) {
	for name, test := range map[string]struct {
		earlier int            // backups in the folder before this installation's first one
		status  map[string]any // what the last backup recorded
		saved   map[string]any
		folder  bool // only the folder is chosen on the page, which sends the limit it shows
		blobs   bool // the blobs folder is not there, such as on a disk that is not connected
		left    int
		shown   int
	}{
		"new installation":                    {left: 2, shown: 2},
		"backups without their database":      {earlier: 3, left: 6, shown: 0},
		"backups by a version without limits": {earlier: 3, status: map[string]any{"success": map[string]any{"time": 1, "size": 1, "files": 1}}, left: 6, shown: 0},
		"only a failed attempt":               {status: map[string]any{"failure": map[string]any{"time": 1, "error": "test"}}, left: 2, shown: 2},
		"another setting":                     {earlier: 3, folder: true, left: 6, shown: 0},
		"another folder": {earlier: 3, status: map[string]any{"success": map[string]any{"time": 1, "size": 1, "files": 1, "keep": 2,
			"path": filepath.Join("elsewhere", "backup.zip")}}, left: 6, shown: 0},
		"without the blobs": {earlier: 3, saved: map[string]any{"keep": 1}, blobs: true, left: 6, shown: 1},
		"a chosen limit":    {earlier: 3, saved: map[string]any{"keep": 1}, left: 1, shown: 1},
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
			folder, hubRoot, stashDB := filepath.Join(root, "backups"), filepath.Join(root, "dirtyPlugins"), filepath.Join(root, "stash.sqlite")
			live, err := sql.Open("sqlite", stashDB)
			if err != nil {
				t.Fatal(err)
			}
			defer live.Close()
			if _, err := live.Exec("CREATE TABLE scenes (title TEXT)"); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(folder, 0700); err != nil {
				t.Fatal(err)
			}
			for i := range test.earlier {
				if err := os.WriteFile(filepath.Join(folder, "dirty-backup-2026010"+string(rune('1'+i))+"_000000.zip"), []byte("old backup"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			oldCall := call
			t.Cleanup(func() { call = oldCall })
			call = func(_ *stash.Connection, _ string, _ map[string]any, target any) error {
				general := &target.(*stashBackup).Configuration.General
				general.DatabasePath, general.BackupDirectoryPath = stashDB, folder
				if test.blobs {
					general.BlobsStorage, general.BlobsPath = "FILESYSTEM", filepath.Join(root, "missing")
				}
				return nil
			}
			if _, err := storage.WithDatabase(hubRoot, func(conn *sql.Conn, _ string) (any, error) {
				if test.saved != nil {
					save(t, conn, map[string]any{"backup": test.saved})
				}
				if test.status == nil {
					return nil, nil
				}
				return nil, storage.PutMetadata(conn, backupNamespace, "status", test.status)
			}); err != nil {
				t.Fatal(err)
			}
			if test.folder {
				if _, err := Run("saveTaskSettings", request(map[string]any{"section": "backup", "expectedRevision": json.Number("0"),
					"settings": map[string]any{"folder": folder, "keep": defaultBackup.Keep}}), hubRoot, io.Discard); err != nil {
					t.Fatal(err)
				}
			}
			at := clock(t, time.Date(2026, 12, 28, 3, 0, 0, 0, time.Local))
			for range 3 {
				if _, err := Run("", request(map[string]any{"task": "backup"}), hubRoot, io.Discard); err != nil {
					t.Fatal(err)
				}
				*at = at.AddDate(0, 0, 7)
			}
			if backups, err := backupsIn(folder); err != nil || len(backups) != test.left {
				t.Errorf("%d backups left, want %d: %v, %v", len(backups), test.left, backups, err)
			}
			value, err := Run("getTaskSettings", request(map[string]any{"section": "backup"}), hubRoot, io.Discard)
			if err != nil {
				t.Fatal(err)
			}
			if shown := value.(sectionSnapshot).Settings.(backupOptions).Keep; shown != test.shown {
				t.Errorf("the page shows a limit of %d, want %d", shown, test.shown)
			}
			// The page may still show the limit from before the first backup, and leaves it out unless it was changed.
			for _, change := range []struct {
				settings map[string]any
				keep     int
			}{{map[string]any{"folder": folder, "scrapers": false}, test.shown}, {map[string]any{"folder": folder, "keep": 5}, 5}, {map[string]any{"folder": folder}, 5}} {
				saved, err := Run("saveTaskSettings", request(map[string]any{"section": "backup", "expectedRevision": value.(sectionSnapshot).Revision,
					"settings": change.settings}), hubRoot, io.Discard)
				if err != nil || saved.(sectionSnapshot).Settings.(backupOptions).Keep != change.keep {
					t.Fatalf("%v: %+v, %v", change.settings, saved, err)
				}
				value = saved
			}
		})
	}
}

// Without the scrapers folder, earlier backups stay only if they have scrapers: a library may never have had any.
func TestMissingScrapersKeepTheBackupsThatHaveThem(t *testing.T) {
	for name, test := range map[string]struct {
		file string // in the earlier backup
		left int
	}{"had scrapers": {"scrapers/example.yml", 2}, "never had any": {"config.yml", 1}} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
			folder, hubRoot, stashDB := filepath.Join(root, "backups"), filepath.Join(root, "dirtyPlugins"), filepath.Join(root, "stash.sqlite")
			live, err := sql.Open("sqlite", stashDB)
			if err != nil {
				t.Fatal(err)
			}
			defer live.Close()
			if _, err := live.Exec("CREATE TABLE scenes (title TEXT)"); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(folder, 0700); err != nil {
				t.Fatal(err)
			}
			file, err := os.Create(filepath.Join(folder, "dirty-backup-20260101_000000.zip"))
			if err != nil {
				t.Fatal(err)
			}
			archive := zip.NewWriter(file)
			if _, err := archive.Create(test.file); err != nil {
				t.Fatal(err)
			}
			if err := errors.Join(archive.Close(), file.Close()); err != nil {
				t.Fatal(err)
			}
			oldCall := call
			t.Cleanup(func() { call = oldCall })
			call = func(_ *stash.Connection, _ string, _ map[string]any, target any) error {
				general := &target.(*stashBackup).Configuration.General
				general.DatabasePath, general.BackupDirectoryPath, general.ScrapersPath = stashDB, folder, filepath.Join(root, "scrapers")
				return nil
			}
			if _, err := storage.WithDatabase(hubRoot, func(conn *sql.Conn, _ string) (any, error) {
				save(t, conn, map[string]any{"backup": map[string]any{"keep": 1}})
				return nil, nil
			}); err != nil {
				t.Fatal(err)
			}
			clock(t, time.Date(2026, 12, 28, 3, 0, 0, 0, time.Local))
			var log strings.Builder
			if _, err := Run("", request(map[string]any{"task": "backup"}), hubRoot, &log); err != nil {
				t.Fatal(err)
			}
			if backups, err := backupsIn(folder); err != nil || len(backups) != test.left {
				t.Errorf("%d backups left, want %d: %v", len(backups), test.left, err)
			}
			if strings.Contains(log.String(), "found no scrapers") != (test.left == 2) {
				t.Errorf("log: %s", log.String())
			}
		})
	}
}
