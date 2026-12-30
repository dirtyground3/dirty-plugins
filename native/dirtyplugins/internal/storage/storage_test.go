package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// open runs operation on the database under root, as each hub call does.
// realTempDir is a test directory without links: macOS reaches its temporary folder through one.
func realTempDir(t testing.TB) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func open(t *testing.T, root string, operation func(*sql.Conn, string) (any, error)) (any, error) {
	t.Helper()
	return WithDatabase(root, operation)
}

// Hold an uncommitted write in a separate Go process. Only this test child
// uses the private, disposable directory supplied by its parent.
func TestInterruptedWriter(t *testing.T) {
	if os.Getenv("DIRTY_TEST_WRITER") == "child" {
		_, err := WithDatabase(".", func(conn *sql.Conn, _ string) (any, error) {
			if _, err := conn.ExecContext(context.Background(), `
                CREATE TABLE fixture (value TEXT);
                INSERT INTO fixture VALUES ('committed');
                BEGIN IMMEDIATE;
                UPDATE fixture SET value='partial';`); err != nil {
				return nil, err
			}
			os.Stdout.WriteString("ready\n")
			time.Sleep(30 * time.Second)
			return nil, nil
		})
		t.Fatal("writer was not killed", err)
	}
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	root := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestInterruptedWriter$")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "DIRTY_TEST_WRITER=child")
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			cmd.Process.Kill()
			cmd.Wait()
		}
	}()
	var ready string
	if _, err = fmt.Fscanln(pipe, &ready); err != nil || ready != "ready" {
		t.Fatalf("writer did not start: %q, %v", ready, err)
	}
	backup, err := WithDatabase(root, func(conn *sql.Conn, path string) (any, error) { return Backup(conn, filepath.Dir(path)) })
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	cmd.Wait()
	for _, path := range []string{"", backup.(string)} {
		t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", path)
		_, err := WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
			if got := pragma(t, conn, "integrity_check"); got != "ok" {
				t.Errorf("integrity: %s", got)
			}
			var value string
			err := conn.QueryRowContext(context.Background(), "SELECT value FROM fixture").Scan(&value)
			if value != "committed" {
				t.Errorf("recovered value %q", value)
			}
			return nil, err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func pragma(t *testing.T, conn *sql.Conn, name string) string {
	t.Helper()
	var value string
	if err := conn.QueryRowContext(context.Background(), "PRAGMA "+name).Scan(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

func TestNewDatabaseUsesWALSchemaOneAndConnectionSettings(t *testing.T) {
	root := realTempDir(t)
	_, err := open(t, root, func(conn *sql.Conn, path string) (any, error) {
		if path != filepath.Join(root, "dirty_plugins.sqlite3") {
			t.Errorf("path = %s", path)
		}
		for name, want := range map[string]string{"journal_mode": "wal", "foreign_keys": "1", "busy_timeout": "5000", "synchronous": "1"} {
			if got := pragma(t, conn, name); got != want {
				t.Errorf("PRAGMA %s = %s, want %s", name, got, want)
			}
		}
		var version int
		err := conn.QueryRowContext(context.Background(), "SELECT version FROM dirty_schema_versions WHERE plugin_id='dirtyPlugins'").Scan(&version)
		if err != nil || version != 1 {
			t.Errorf("schema version = %d, %v", version, err)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// Every later connection applies the per-connection settings again.
	open(t, root, func(conn *sql.Conn, _ string) (any, error) {
		if got := pragma(t, conn, "busy_timeout"); got != "5000" {
			t.Errorf("reopened busy_timeout = %s", got)
		}
		return nil, nil
	})
}

func TestADatabaseThatIsNotSetUpIsLeftAloneByReads(t *testing.T) {
	for name, setup := range map[string]func(string) error{
		"empty file": func(path string) error { return os.WriteFile(path, nil, 0644) },
		"empty version table": func(path string) error {
			db, err := sql.Open("sqlite", path)
			if err != nil {
				return err
			}
			defer db.Close()
			_, err = db.Exec("CREATE TABLE dirty_schema_versions (plugin_id TEXT PRIMARY KEY, version INTEGER NOT NULL, applied_at TEXT NOT NULL)")
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			path := filepath.Join(root, "dirty_plugins.sqlite3")
			if err := setup(path); err != nil {
				t.Fatal(err)
			}
			before, _ := os.ReadFile(path)
			checkReadLeavesAlone(t, root, path, before)
		})
	}
}

func checkReadLeavesAlone(t *testing.T, root, path string, before []byte) {
	ran := false
	if _, err := WithExistingDatabase(root, func(*sql.Conn, string) (any, error) { ran = true; return nil, nil }); err != nil {
		t.Fatal(err)
	}
	if after, err := os.ReadFile(path); err != nil || string(after) != string(before) || ran {
		t.Fatalf("database file changed or used: %v, ran=%v", err, ran)
	}
}

func TestDatabasePathOverrideKeepsLiteralURICharacters(t *testing.T) {
	target := filepath.Join(t.TempDir(), "odd #name %20", "store.sqlite3")
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", target)
	if _, err := open(t, t.TempDir(), func(*sql.Conn, string) (any, error) { return nil, nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("the override path was not used: %v", err)
	}
}

// Windows: a share path keeps its server through the file URI.
func TestDatabaseOnAWindowsShare(t *testing.T) {
	dir := t.TempDir()
	volume := filepath.VolumeName(dir)
	if !strings.HasSuffix(volume, ":") {
		t.Skip("not a Windows drive path")
	}
	share := `\\localhost\` + strings.TrimSuffix(volume, ":") + `$` + dir[len(volume):]
	if _, err := os.Stat(share); err != nil {
		t.Skipf("the administrative share is unavailable: %v", err)
	}
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", filepath.Join(share, "store.sqlite3"))
	if _, err := open(t, t.TempDir(), func(*sql.Conn, string) (any, error) { return nil, nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "store.sqlite3")); err != nil {
		t.Fatalf("the database was not created on the share: %v", err)
	}
}

func TestNewerSchemaIsRejectedAndLeftUnchanged(t *testing.T) {
	root := t.TempDir()
	open(t, root, func(conn *sql.Conn, _ string) (any, error) {
		_, err := conn.ExecContext(context.Background(), "UPDATE dirty_schema_versions SET version=2 WHERE plugin_id='dirtyPlugins'")
		return nil, err
	})
	_, err := open(t, root, func(*sql.Conn, string) (any, error) {
		t.Error("an operation ran on a newer schema")
		return nil, nil
	})
	if err == nil || !strings.Contains(err.Error(), "schema 2 is newer") {
		t.Fatalf("err = %v", err)
	}
	db, _ := sql.Open("sqlite", fileURI(filepath.Join(root, "dirty_plugins.sqlite3")))
	defer db.Close()
	var version int
	if db.QueryRow("SELECT version FROM dirty_schema_versions").Scan(&version); version != 2 {
		t.Fatalf("version = %d", version)
	}
}

func TestReplaceChecksRevisionsAndKeepsStaleWritesOut(t *testing.T) {
	root := t.TempDir()
	run := func(operation func(*sql.Conn) (any, error)) (any, error) {
		return open(t, root, func(conn *sql.Conn, _ string) (any, error) { return operation(conn) })
	}
	first, _ := run(func(conn *sql.Conn) (any, error) { return Snapshot(conn, "multiscreen") })
	if got, _ := json.Marshal(first); string(got) != `{"pluginId":"multiscreen","revision":0,"settings":{}}` {
		t.Fatalf("new plugin snapshot = %s", got)
	}
	big := json.Number("123456789012345678901234567890")
	if _, err := run(func(conn *sql.Conn) (any, error) {
		return Replace(conn, "multiscreen", map[string]any{"big": big, "name": "ü ✓", "list": []any{}}, new(int64(0)))
	}); err != nil {
		t.Fatal(err)
	}
	_, err := run(func(conn *sql.Conn) (any, error) {
		return Replace(conn, "multiscreen", map[string]any{"stale": true}, new(int64(0)))
	})
	want := "Settings for multiscreen changed in another session (expected revision 0, found 1). Reload and retry."
	if err == nil || err.Error() != want {
		t.Fatalf("stale write error = %v", err)
	}
	// Clearing every setting keeps the revision, so later writers still see the change.
	if _, err := run(func(conn *sql.Conn) (any, error) { return Replace(conn, "multiscreen", map[string]any{}, nil) }); err != nil {
		t.Fatal(err)
	}
	all, _ := run(func(conn *sql.Conn) (any, error) { return Snapshot(conn, "") })
	if got, _ := json.Marshal(all); string(got) != `{"pluginRevisions":{"multiscreen":2},"revision":2,"settings":{}}` {
		t.Fatalf("snapshot after clearing = %s", got)
	}
	run(func(conn *sql.Conn) (any, error) {
		return Replace(conn, "multiscreen", map[string]any{"big": big}, new(int64(2)))
	})
	one, _ := run(func(conn *sql.Conn) (any, error) { return Snapshot(conn, "multiscreen") })
	if got, _ := json.Marshal(one); !strings.Contains(string(got), `"big":123456789012345678901234567890`) {
		t.Fatalf("large integers must stay exact: %s", got)
	}
}

func TestBackupWaitsForAnotherConnectionsLock(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "dirty_plugins.sqlite3")
	open(t, root, func(conn *sql.Conn, _ string) (any, error) {
		return Replace(conn, "dirtyRank", map[string]any{"a": 1}, nil)
	})
	holder, err := sql.Open("sqlite", fileURI(path))
	if err != nil {
		t.Fatal(err)
	}
	lock, _ := holder.Conn(context.Background())
	for _, statement := range []string{"PRAGMA locking_mode=EXCLUSIVE", "BEGIN EXCLUSIVE", "INSERT INTO dirty_metadata VALUES ('test','lock','1')", "COMMIT"} {
		if _, err := lock.ExecContext(context.Background(), statement); err != nil {
			t.Fatal(statement, err)
		}
	}
	// An exclusive-mode connection keeps its lock until it closes, a second into the backup.
	released := make(chan struct{})
	go func() {
		time.Sleep(time.Second)
		lock.Close()
		holder.Close()
		close(released)
	}()
	defer func() { <-released }()
	started := time.Now()
	db, _ := sql.Open("sqlite", fileURI(path))
	defer db.Close()
	conn, _ := db.Conn(context.Background())
	defer conn.Close()
	conn.ExecContext(context.Background(), "PRAGMA busy_timeout=0")
	target := filepath.Join(root, "waited.sqlite3")
	if err := BackupTo(conn, target); err != nil {
		t.Fatalf("backup after %v: %v", time.Since(started), err)
	}
	t.Logf("backup waited %v", time.Since(started))
}

// The first page load after an installation makes several calls at once.
func TestSimultaneousFirstCalls(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	for range 10 {
		root := t.TempDir()
		start, failed := make(chan struct{}), make(chan error, 8)
		for range cap(failed) {
			go func() {
				<-start
				_, err := WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
					var version int
					return nil, conn.QueryRowContext(context.Background(), "SELECT version FROM dirty_schema_versions").Scan(&version)
				})
				failed <- err
			}()
		}
		close(start)
		for range cap(failed) {
			if err := <-failed; err != nil {
				t.Error(err)
			}
		}
	}
}

func TestBackupPathFollowsLinks(t *testing.T) {
	real := t.TempDir()
	link := filepath.Join(t.TempDir(), "linked")
	if err := os.Symlink(real, link); err != nil {
		t.Skipf("symlinks are unavailable: %v", err)
	}
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", filepath.Join(link, "dirty_plugins.sqlite3"))
	result, err := open(t, t.TempDir(), func(conn *sql.Conn, path string) (any, error) {
		return Backup(conn, filepath.Dir(path))
	})
	if err != nil {
		t.Fatal(err)
	}
	resolved, _ := filepath.EvalSymlinks(real)
	if backup := result.(string); filepath.Dir(backup) != resolved {
		t.Fatalf("backup = %s, want it in %s", backup, resolved)
	}
}

func TestBackupIncludesCommittedWALChangesAndNeverOverwrites(t *testing.T) {
	root := realTempDir(t)
	result, err := open(t, root, func(conn *sql.Conn, path string) (any, error) {
		if _, err := Replace(conn, "dirtyRank", map[string]any{"mode": "wal"}, nil); err != nil {
			return nil, err
		}
		if _, err := os.Stat(path + "-wal"); err != nil {
			t.Errorf("the write should still be in the WAL: %v", err)
		}
		return Backup(conn, filepath.Dir(path))
	})
	if err != nil {
		t.Fatal(err)
	}
	backup := result.(string)
	if filepath.Dir(backup) != root || !strings.HasPrefix(filepath.Base(backup), "dirty_plugins-backup-") {
		t.Fatalf("backup path = %s", backup)
	}
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", backup)
	copied, err := open(t, root, func(conn *sql.Conn, _ string) (any, error) {
		if got := pragma(t, conn, "integrity_check"); got != "ok" {
			t.Errorf("integrity_check = %s", got)
		}
		return Snapshot(conn, "dirtyRank")
	})
	if got, _ := json.Marshal(copied); err != nil || !strings.Contains(string(got), `"mode":"wal"`) {
		t.Fatalf("backup snapshot = %s, %v", got, err)
	}

	existing := filepath.Join(root, "existing.sqlite3")
	os.WriteFile(existing, []byte("keep"), 0o600)
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	_, err = open(t, root, func(conn *sql.Conn, _ string) (any, error) { return nil, BackupTo(conn, existing) })
	if data, _ := os.ReadFile(existing); err == nil || string(data) != "keep" {
		t.Fatalf("an existing file was overwritten: %v, %q", err, data)
	}
}

func TestInternalScanMatchesTheJobAddedWhenItWasRegistered(t *testing.T) {
	registered := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	_, err := open(t, t.TempDir(), func(conn *sql.Conn, _ string) (any, error) {
		if err := RegisterInternalScan(conn, "12", registered); err != nil {
			return nil, err
		}
		for _, test := range []struct {
			job, added string
			want       bool
		}{
			{"12", registered.Add(-time.Second).Format(time.RFC3339Nano), true},
			{"12", registered.Add(time.Minute).Format(time.RFC3339Nano), false}, // job ID reused after a restart,
			{"12", registered.Add(-time.Minute).Format(time.RFC3339Nano), false},
			{"12", "not a time", false},
			{"13", registered.Format(time.RFC3339Nano), false},
		} {
			got, err := IsInternalScan(conn, test.job, test.added)
			if err != nil || got != test.want {
				t.Errorf("IsInternalScan(%s, %s) = %v, %v; want %v", test.job, test.added, got, err, test.want)
			}
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
