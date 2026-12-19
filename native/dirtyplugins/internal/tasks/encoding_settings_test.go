package tasks

import (
	"database/sql"
	"encoding/json"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func TestEncodingAndExecutionShareSettingsButNotRevisions(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		store := func(section string, value map[string]any) sectionSnapshot {
			t.Helper()
			result, err := taskSettings(conn, "saveTaskSettings", map[string]any{
				"section": section, "settings": value, "expectedRevision": json.Number("0"),
			})
			if err != nil {
				t.Fatal(err)
			}
			return result.(sectionSnapshot)
		}
		first := store("encoding", map[string]any{"rules": []any{map[string]any{
			"id": "a", "name": "Small", "enabled": true, "action": "reencode", "quality": "custom",
			"mbps": "1.5", "codec": "hevc", "encoder": "auto", "format": "keep", "trigger": "scan",
		}}})
		if first.Revision != 1 || first.Settings.(map[string]any)["automationPaused"] != true {
			t.Fatalf("rule supplied its own trigger: %+v", first)
		}
		store("execution", map[string]any{"encoding": map[string]any{"a": "identify"}, "schedules": map[string]any{}})
		result, err := taskSettings(conn, "getTaskSettings", map[string]any{"section": "encoding"})
		if err != nil {
			t.Fatal(err)
		}
		last := result.(sectionSnapshot)
		if last.Revision != first.Revision || last.Settings.(map[string]any)["automationPaused"] != false {
			t.Fatalf("bad projected settings: %+v", last)
		}
		actions, err := automatic(conn)
		if err != nil || len(actions) != 1 || actions[0].key != "encoding:a" || actions[0].trigger != "identify" {
			t.Fatalf("wrong automatic actions: %v, %v", actions, err)
		}
		revision, err := storage.Revision(conn, PluginID)
		if err != nil || revision != 2 {
			t.Fatalf("plugin revision: %d (%v)", revision, err)
		}
	})
}

func TestNoImportNoticeDoesNotMarkDatabaseMigrated(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		for _, dismiss := range []bool{false, true} {
			result, err := migrationNotice(conn, dismiss)
			if err != nil || len(result) != 0 {
				t.Fatalf("unexpected notice: %v, %v", result, err)
			}
		}
		var marker json.RawMessage
		if err := storage.Metadata(conn, settingsNamespace, "migrated", &marker); err != nil || marker != nil {
			t.Fatalf("unexpected import marker: %s (%v)", marker, err)
		}
	})
}
