package hub

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/rank"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

type listed struct {
	Backups []backupFile
}

type contents struct {
	Plugins []backupPart
}

func (g savedGrids) record(id string) {
	g.Helper()
	raw, _ := json.Marshal(values{"categoryId": "appearance", "cohort": "FEMALE", "leftId": "1", "rightId": "2", "score": 1, "verdictId": id})
	if _, err := rank.Run("record", protocol.Request{Args: raw}, g.root, io.Discard); err != nil {
		g.Fatal(err)
	}
}

func (g savedGrids) battles() int {
	g.Helper()
	var count int
	g.database(func(conn *sql.Conn) error {
		return conn.QueryRowContext(context.Background(), "SELECT count(*) FROM dirty_rank_verdict_log").Scan(&count)
	})
	return count
}

func (g savedGrids) database(operation func(*sql.Conn) error) {
	g.Helper()
	_, err := storage.WithDatabase(g.root, func(conn *sql.Conn, _ string) (any, error) { return nil, operation(conn) })
	if err != nil {
		g.Fatal(err)
	}
}

func (g savedGrids) set(id string, settings values) {
	g.Helper()
	g.must("setSettings", values{"pluginId": id, "settings": settings}, nil)
}

// setting returns one stored value as JSON, and the plugin's revision.
func (g savedGrids) setting(id, key string) (string, int64) {
	g.Helper()
	var found struct {
		Settings map[string]json.RawMessage
		Revision int64
	}
	g.must("getSettings", values{"pluginId": id}, &found)
	return string(found.Settings[key]), found.Revision
}

// zipped puts a copy of the database into a backup like those of DirtyTasks.
func (g savedGrids) zipped(folder, name, entry string) string {
	g.Helper()
	copied := filepath.Join(g.TempDir(), "copy.sqlite3")
	g.database(func(conn *sql.Conn) error { return storage.BackupTo(conn, copied) })
	data, err := os.ReadFile(copied)
	if err != nil {
		g.Fatal(err)
	}
	path := filepath.Join(folder, name)
	file, err := os.Create(path)
	if err != nil {
		g.Fatal(err)
	}
	defer file.Close()
	archive := zip.NewWriter(file)
	target, err := archive.Create(entry)
	if err == nil {
		_, err = target.Write(data)
	}
	if err == nil {
		err = archive.Close()
	}
	if err != nil {
		g.Fatal(err)
	}
	return path
}

const zipName = "dirty-backup-20261117_225112.zip"

func TestBackupsAreListedNewestFirst(t *testing.T) {
	g := newSavedGrids(t)
	saved := t.TempDir()
	g.set("dirtyTasks", values{"backup": values{"folder": saved}})
	for _, name := range []string{
		"dirty-backup-20261111_231031.zip", zipName, "dirty-backup-20261118_000000.zip.partial", "dirty-backup-notes.zip",
		"dirty_plugins.sqlite3",
	} {
		write(t, filepath.Join(saved, name), "")
	}
	const copied, elsewhere = "dirty_plugins-backup-20261112T090000Z.sqlite3", "dirty_plugins-backup-20261113T090000Z.sqlite3"
	write(t, filepath.Join(saved, copied), "")
	write(t, filepath.Join(g.root, elsewhere), "")

	names := func(args values) (names []string) {
		var found listed
		g.must("backupList", args, &found)
		for _, backup := range found.Backups {
			names = append(names, filepath.Base(backup.Path))
		}
		return names
	}
	if got, want := names(values{}), []string{zipName, copied, "dirty-backup-20261111_231031.zip"}; !slices.Equal(got, want) {
		t.Errorf("backups in the backup folder = %v, want %v", got, want)
	}
	if got, want := names(values{"folder": g.root}), []string{elsewhere}; !slices.Equal(got, want) {
		t.Errorf("backups in another folder = %v, want %v", got, want)
	}
	if got := names(values{"folder": filepath.Join(saved, "missing")}); len(got) != 0 {
		t.Errorf("a missing folder lists %v", got)
	}
}

func TestImportBringsBackOnlyTheChosenPlugins(t *testing.T) {
	g := newSavedGrids(t)
	g.set("dirtyStats", values{"showInMenu": true})
	g.set("dirtyRank", values{"initialRating": 1100})
	g.set("dirtyTasks", values{"organization": values{
		"moveEnabled": true, "approvedStrategyHash": strings.Repeat("a", 64),
	}})
	g.record("one")
	g.save("Then", nil)
	path := g.zipped(t.TempDir(), zipName, databaseName)

	g.set("dirtyStats", values{"showInMenu": false})
	g.set("dirtyRank", values{"initialRating": 1500, "deviationFloor": 40})
	g.set("dirtyTasks", values{"organization": values{"moveEnabled": false}})
	g.record("two")
	g.save("Now", nil)
	g.save("Later", nil)

	var found contents
	g.must("backupContents", values{"path": path}, &found)
	want := []backupPart{{"multiscreen", 0}, {"dirtyRank", 1}, {"dirtyStats", 0}, {"dirtyTasks", 0}}
	if !slices.Equal(found.Plugins, want) {
		t.Errorf("the backup holds %+v", found.Plugins)
	}

	_, before := g.setting("dirtyRank", "initialRating")
	g.must("backupImport", values{"path": path, "plugins": []string{"dirtyRank", "dirtyTasks"}}, nil)
	if value, revision := g.setting("dirtyRank", "initialRating"); value != "1100" || revision <= before {
		t.Errorf("initial rating %s at revision %d, before %d", value, revision, before)
	}
	if value, _ := g.setting("dirtyRank", "deviationFloor"); value != "" {
		t.Errorf("a setting the backup does not have stayed: %s", value)
	}
	if count := g.battles(); count != 1 {
		t.Errorf("%d battles, want the one of the backup", count)
	}
	organization, _ := g.setting("dirtyTasks", "organization")
	if !strings.Contains(organization, `"moveEnabled":true`) || strings.Contains(organization, "approved") {
		t.Errorf("file organization = %s, want the rules without their approval", organization)
	}
	g.database(func(conn *sql.Conn) error {
		var revision int
		err := storage.Metadata(conn, "dirtyTasks.settings", "organization", &revision)
		if revision != 1 {
			t.Errorf("an open page would save over the import: section revision %d", revision)
		}
		return err
	})
	if value, _ := g.setting("dirtyStats", "showInMenu"); value != "false" {
		t.Errorf("DirtyStats was not chosen and changed to %s", value)
	}
	var grids struct{ Grids []savedGrid }
	if g.must("gridList", values{}, &grids); len(grids.Grids) != 3 {
		t.Errorf("DirtyMultiscreen was not chosen and has %d grids", len(grids.Grids))
	}
	// DirtyRank reads its ratings again, with the scores the imported settings give.
	if _, err := rank.Run("loadAll", protocol.Request{}, g.root, io.Discard); err != nil {
		t.Error(err)
	}

	g.must("backupImport", values{"path": path, "plugins": []string{"multiscreen"}}, nil)
	if g.must("gridList", values{}, &grids); len(grids.Grids) != 1 || grids.Grids[0].Name != "Then" {
		t.Errorf("grids after the import = %+v", grids.Grids)
	}

	// Each import copies the database first. The older copy undoes both.
	var copies listed
	g.must("backupList", values{"folder": g.root}, &copies)
	if len(copies.Backups) != 2 {
		t.Fatalf("copies = %+v", copies.Backups)
	}
	for _, copied := range copies.Backups {
		if g.must("backupContents", values{"path": copied.Path}, &found); slices.Contains(found.Plugins, backupPart{"dirtyRank", 2}) {
			g.must("backupImport", values{"path": copied.Path, "plugins": []string{"dirtyRank", "multiscreen"}}, nil)
		}
	}
	if value, _ := g.setting("dirtyRank", "initialRating"); value != "1500" || g.battles() != 2 {
		t.Errorf("undo left rating %s and %d battles", value, g.battles())
	}
}

func TestBattlesOfAnEarlierVersionStayOut(t *testing.T) {
	g := newSavedGrids(t)
	g.set("dirtyRank", values{"initialRating": 1100})
	g.record("one")
	version := func(value int) {
		g.database(func(conn *sql.Conn) error {
			_, err := conn.ExecContext(context.Background(), "UPDATE dirty_schema_versions SET version=? WHERE plugin_id='dirtyRank'", value)
			return err
		})
	}
	version(2)
	path := g.zipped(t.TempDir(), zipName, databaseName)
	version(4)
	g.record("two")
	g.set("dirtyRank", values{"initialRating": 1500})

	var found contents
	if g.must("backupContents", values{"path": path}, &found); !slices.Equal(found.Plugins, []backupPart{{"dirtyRank", -1}}) {
		t.Errorf("the backup holds %+v", found.Plugins)
	}
	g.must("backupImport", values{"path": path, "plugins": []string{"dirtyRank"}}, nil)
	if value, _ := g.setting("dirtyRank", "initialRating"); value != "1100" || g.battles() != 2 {
		t.Errorf("rating %s and %d battles, want the settings alone", value, g.battles())
	}
}

func TestABackupThatCannotBeReadChangesNothing(t *testing.T) {
	g := newSavedGrids(t)
	g.set("dirtyStats", values{"showInMenu": true})
	folder, copies := t.TempDir(), t.TempDir()
	t.Setenv("TMP", copies)
	t.Setenv("TMPDIR", copies)
	good := g.zipped(folder, zipName, databaseName)
	without := g.zipped(folder, "dirty-backup-20261112_000000.zip", "stash-go.sqlite")
	damaged := filepath.Join(folder, "dirty-backup-20261113_000000.zip")
	write(t, damaged, "not a zip")
	empty := filepath.Join(folder, "dirty_plugins-backup-20260823T121532Z.sqlite3")
	write(t, empty, "not a database, only text that is long enough to be read as one")
	other := filepath.Join(folder, "notes.zip")
	write(t, other, "")
	g.database(func(conn *sql.Conn) error {
		_, err := conn.ExecContext(context.Background(), "INSERT INTO dirty_plugin_settings VALUES ('dirtyTasks','encoding','{\"rules\":[null]}','')")
		return err
	})
	unreadable := g.zipped(folder, "dirty-backup-20261114_000000.zip", databaseName)
	g.set("dirtyTasks", values{})

	const private = "could not be read or imported"
	stats := []string{"dirtyStats"}
	for name, test := range map[string]struct {
		path    string
		plugins []string
		want    string
	}{
		"another file":          {other, stats, "Choose a backup made by Dirty Plugins"},
		"a relative path":       {zipName, stats, "Choose a backup made by Dirty Plugins"},
		"no plugin":             {good, nil, "Choose the plugins to import"},
		"an unknown plugin":     {good, []string{"dirtyTidy"}, "Choose the plugins to import"},
		"no database":           {without, stats, "without the DirtyPlugins database"},
		"a damaged zip":         {damaged, stats, private},
		"a damaged database":    {empty, stats, private},
		"a missing file":        {filepath.Join(folder, "dirty-backup-20200101_000000.zip"), stats, private},
		"settings it can't use": {unreadable, []string{"dirtyStats", "dirtyTasks"}, private},
	} {
		err := g.try("backupImport", values{"path": test.path, "plugins": test.plugins}, nil)
		if err == nil {
			t.Errorf("%s was imported", name)
			continue
		}
		shown := protocol.PublicMessage(err)
		if !strings.Contains(shown, test.want) || strings.Contains(shown, folder) {
			t.Errorf("%s: %q, want %q", name, shown, test.want)
		}
	}
	if value, revision := g.setting("dirtyStats", "showInMenu"); value != "true" || revision != 1 {
		t.Errorf("a refused import changed DirtyStats: %s at revision %d", value, revision)
	}
	if left, _ := os.ReadDir(copies); len(left) != 0 {
		t.Errorf("copies left behind: %v", left)
	}
}

func TestOneFolderIsSharedWithDirtyTasks(t *testing.T) {
	g := newSavedGrids(t)
	var chosen, inStash bool
	folder := func(mode string, args values) string {
		var found struct {
			Folder          string
			Chosen, InStash bool
		}
		g.must(mode, args, &found)
		chosen, inStash = found.Chosen, found.InStash
		return found.Folder
	}
	// The test has no Stash to ask for its own backup folder.
	if got, want := folder("backupFolder", nil), g.root; filepath.Base(got) != filepath.Base(want) || chosen || !inStash {
		t.Errorf("folder without a setting = %s, chosen %v, want %s", got, chosen, want)
	}
	first := filepath.Join(t.TempDir(), "first")
	g.set("dirtyTasks", values{"backup": values{"folder": first, "scrapers": false}})
	if got := folder("backupFolder", nil); got != first {
		t.Errorf("the folder DirtyTasks saved = %s, want %s", got, first)
	}

	second := filepath.Join(t.TempDir(), "second")
	if got := folder("setBackupFolder", values{"folder": second}); got != second {
		t.Errorf("the chosen folder = %s, want %s", got, second)
	}
	settings, _ := g.setting("dirtyTasks", "backup")
	if want, _ := json.Marshal(values{"folder": second, "scrapers": false}); settings != string(want) {
		t.Errorf("DirtyTasks has %s, want %s", settings, want)
	}
	g.refuse("setBackupFolder", values{"folder": "relative"}, "full backup folder path")

	var made struct{ Path string }
	g.must("backupDatabase", nil, &made)
	if filepath.Dir(made.Path) != second {
		t.Errorf("the backup is %s, want it in %s", made.Path, second)
	}
	var found listed
	if g.must("backupList", values{}, &found); len(found.Backups) != 1 || found.Backups[0].Path != made.Path {
		t.Errorf("listed %+v", found.Backups)
	}

	// The drive of the folder is away: a backup says so, an import keeps its copy beside the database.
	blocked := filepath.Join(t.TempDir(), "file")
	write(t, blocked, "")
	g.set("dirtyTasks", values{"backup": values{"folder": filepath.Join(blocked, "backups")}})
	err := g.try("backupDatabase", nil, nil)
	if err == nil || !strings.Contains(protocol.PublicMessage(err), "The backup folder cannot be used") {
		t.Errorf("a missing drive: %v", err)
	}
	g.must("backupImport", values{"path": made.Path, "plugins": []string{"dirtyTasks"}}, nil)
	if g.must("backupList", values{"folder": g.root}, &found); len(found.Backups) != 1 {
		t.Errorf("copies beside the database = %+v", found.Backups)
	}
	if got := folder("backupFolder", nil); got != second || !chosen || inStash {
		t.Errorf("the imported folder = %s, want %s", got, second)
	}
	if folder("setBackupFolder", values{"folder": ""}); chosen {
		t.Error("going back to Stash's folder kept the chosen one")
	}
}

// A new installation has no battles, grids or settings. Undoing an import brings that back.
func TestUndoBringsBackAnEmptyInstallation(t *testing.T) {
	old := newSavedGrids(t)
	old.set("dirtyStats", values{"showInMenu": true})
	old.record("one")
	old.save("Then", nil)
	path := old.zipped(t.TempDir(), zipName, databaseName)

	g := newSavedGrids(t)
	chosen := []string{"multiscreen", "dirtyRank", "dirtyStats"}
	g.must("backupImport", values{"path": path, "plugins": chosen}, nil)
	if value, _ := g.setting("dirtyStats", "showInMenu"); value != "true" || g.battles() != 1 || g.names() != "Then" {
		t.Fatalf("imported %s, %d battles and grids %s", value, g.battles(), g.names())
	}
	var copies listed
	if g.must("backupList", values{"folder": g.root}, &copies); len(copies.Backups) != 1 {
		t.Fatalf("copies = %+v", copies.Backups)
	}
	undo := copies.Backups[0].Path
	var found contents
	g.must("backupContents", values{"path": undo}, &found)
	if want := []backupPart{{"multiscreen", 0}, {"dirtyRank", 0}, {"dirtyStats", 0}}; !slices.Equal(found.Plugins, want) {
		t.Fatalf("the copy offers %+v", found.Plugins)
	}
	g.must("backupImport", values{"path": undo, "plugins": chosen}, nil)
	if value, _ := g.setting("dirtyStats", "showInMenu"); value != "" || g.battles() != 0 || g.names() != "" {
		t.Errorf("undo left %s, %d battles and grids %s", value, g.battles(), g.names())
	}
	// Later backups offer only what they have.
	g.must("backupContents", values{"path": g.zipped(t.TempDir(), zipName, databaseName)}, &found)
	if slices.ContainsFunc(found.Plugins, func(part backupPart) bool { return part.ID != "multiscreen" }) {
		t.Errorf("a later backup offers %+v", found.Plugins)
	}
}
