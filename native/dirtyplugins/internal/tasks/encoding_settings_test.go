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
			result, err := taskSettings(conn, "saveTaskSettings", taskArgs{Section: section, Settings: mustJSON(value), ExpectedRevision: new(int64(0))})
			if err != nil {
				t.Fatal(err)
			}
			return result.(sectionSnapshot)
		}
		first := store("encoding", map[string]any{"rules": []any{map[string]any{
			"id": "a", "name": "Small", "enabled": true, "action": "reencode", "quality": "custom",
			"mbps": "1.5", "codec": "hevc", "encoder": "auto", "format": "keep", "trigger": "scan",
		}}})
		if first.Revision != 1 || !first.Settings.(encodingSettingsValue).AutomationPaused {
			t.Fatalf("rule supplied its own trigger: %+v", first)
		}
		store("execution", map[string]any{"encoding": map[string]any{"a": "identify"}, "schedules": map[string]any{}})
		result, err := taskSettings(conn, "getTaskSettings", taskArgs{Section: "encoding"})
		if err != nil {
			t.Fatal(err)
		}
		last := result.(sectionSnapshot)
		if last.Revision != first.Revision || last.Settings.(encodingSettingsValue).AutomationPaused {
			t.Fatalf("bad projected settings: %+v", last)
		}
		actions, err := automatic(conn)
		if err != nil || len(actions) != 1 || actions[0].key != "encoding:a" || actions[0].trigger != "identify" {
			t.Fatalf("wrong automatic actions: %v, %v", actions, err)
		}
		revision, err := pluginRevision(conn)
		if err != nil || revision != 2 {
			t.Fatalf("plugin revision: %d (%v)", revision, err)
		}
	})
}

func TestEncodingSettingsKeepEveryRuleFieldAndRefuseBadValues(t *testing.T) {
	const rule = `"id":"a","name":"Small","enabled":true,"action":"resize","quality":"high","codec":"hevc","encoder":"auto","format":"keep","width":"640","height":360`
	saved, err := validateSection("encoding", json.RawMessage(`{"rules":[{`+rule+`,"mode":"x","trigger":"scan","future":1.0,"mbps":""}],"performance":{"profile":"custom","files":2}}`))
	if err != nil {
		t.Fatal(err)
	}
	want := `{"schemaVersion":1,"rules":[{"action":"resize","codec":"hevc","enabled":true,"encoder":"auto","format":"keep","future":1.0,"height":360,"id":"a","mbps":"","name":"Small","quality":"high","width":"640"}],"performance":{"profile":"custom","files":2}}`
	if got := string(mustJSON(saved)); got != want {
		t.Fatalf("saved %s, want %s", got, want)
	}
	for name, bad := range map[string]string{
		"rules":            `{"rules":7}`,
		"null rule":        `{"rules":[null]}`,
		"no ID":            `{"rules":[{"name":"x"}]}`,
		"same ID":          `{"rules":[{` + rule + `},{` + rule + `}]}`,
		"version":          `{"schemaVersion":2}`,
		"width text":       `{"rules":[{` + rule + `,"width":"wide"}]}`,
		"fractional width": `{"rules":[{` + rule + `,"width":640.5}]}`,
		"no bitrate":       `{"rules":[{` + rule + `,"quality":"custom"}]}`,
		"visual target":    `{"rules":[{` + rule + `,"quality":"visual","vmaf":91}]}`,
		"file limit":       `{"rules":[{` + rule + `,"maxFiles":0}]}`,
		"scene filter":     `{"rules":[{` + rule + `,"condition":{"scene":[]}}]}`,
		"unnamed":          `{"rules":[{` + rule + `,"name":" "}]}`,
		"profile":          `{"performance":{"profile":"fast"}}`,
		"limit type":       `{"performance":{"files":true}}`,
		"limit null":       `{"performance":{"files":null}}`,
		"limit range":      `{"performance":{"files":17}}`,
		"space policy":     `{"performance":{"waitForSpace":"no"}}`,
		"relative folder":  `{"performance":{"folders":[{"path":"relative","files":1}]}}`,
	} {
		if _, err := validateSection("encoding", json.RawMessage(bad)); err == nil {
			t.Errorf("accepted %s", name)
		}
	}
	database(t, func(conn *sql.Conn) {
		// A damaged stored section reports an error instead of losing its rules.
		save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{map[string]any{"id": "a", "name": 7}, nil}}})
		if value, err := taskSettings(conn, "getTaskSettings", taskArgs{Section: "encoding"}); err == nil {
			t.Fatalf("read damaged settings as %+v", value)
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
