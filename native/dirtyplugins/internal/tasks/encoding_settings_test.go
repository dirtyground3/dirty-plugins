package tasks

import (
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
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
	want := `{"schemaVersion":1,"profiles":[{"action":"resize","codec":"hevc","encoder":"auto","format":"keep","future":1.0,"height":360,"id":"profile-a","mbps":"","name":"Small","quality":"high","width":"640"}],"rules":[{"enabled":true,"id":"a","name":"Small","profile":"profile-a"}],"performance":{"profile":"custom","files":2}}`
	section := saved.(encodingSection)
	if len(section.Profiles) != 1+len(encodingSpec.Profiles) {
		t.Fatalf("settings do not start with the shipped profiles: %s", mustJSON(section.Profiles))
	}
	section.Profiles = section.Profiles[:1]
	if got := string(mustJSON(section)); got != want {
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
		"no CRF":           `{"rules":[{` + rule + `,"quality":"crf"}]}`,
		"CRF range":        `{"rules":[{` + rule + `,"quality":"crf","crf":50}]}`,
		"speed":            `{"rules":[{` + rule + `,"speed":"warp"}]}`,
		"frame rate":       `{"rules":[{` + rule + `,"fps":12}]}`,
		"10-bit H.264":     `{"rules":[{` + rule + `,"codec":"h264","bits":10}]}`,
		"file limit":       `{"rules":[{` + rule + `,"maxFiles":0}]}`,
		"scene filter":     `{"rules":[{` + rule + `,"condition":{"scene":[]}}]}`,
		"no profile":       `{"rules":[{"id":"a","name":"x","profile":"gone"}]}`,
		"null profile":     `{"profiles":[null]}`,
		"unnamed profile":  `{"profiles":[{` + rule + `,"name":" "}]}`,
		"same profile ID":  `{"profiles":[{` + rule + `},{` + rule + `}]}`,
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

// Rules saved before profiles must keep the hashes that find their previews,
// runs and finished files, whichever profile their recipe moved to.
func TestProfilesKeepTheHashesOfSavedRules(t *testing.T) {
	raw, err := os.ReadFile("testdata/encoding_digests.json")
	if err != nil {
		t.Fatal(err)
	}
	var want struct {
		RulesDigest string
		ActionKeys  []string
	}
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	section, err := decodeEncoding(raw)
	if err != nil || len(section.Profiles) != 4+len(encodingSpec.Profiles) || section.Rules[2].Profile != "profile-7" || section.Rules[2].Action != "" {
		t.Fatalf("recipes did not move to profiles: %+v (%v)", section, err)
	}
	// The converted section reads back as it is, and a new name changes nothing.
	section.Profiles[0].raw["name"] = "Renamed"
	again, err := decodeEncoding(mustJSON(section))
	if err != nil || string(mustJSON(again)) != string(mustJSON(section)) {
		t.Fatalf("converted twice: %s (%v)", mustJSON(again), err)
	}
	resolved, err := again.resolve()
	if err != nil {
		t.Fatal(err)
	}
	if got := rulesDigest(resolved.Rules); got != want.RulesDigest {
		t.Errorf("rules digest %s, want %s", got, want.RulesDigest)
	}
	for i, rule := range resolved.Rules {
		if got := rule.actionKey(); got != want.ActionKeys[i] {
			t.Errorf("rule %s action key %s, want %s", rule.ID, got, want.ActionKeys[i])
		}
	}
}

func TestRulesShareProfiles(t *testing.T) {
	const recipe = `"action":"reencode","quality":"small","codec":"hevc","encoder":"auto","format":"keep"`
	section, err := decodeEncoding(json.RawMessage(`{"rules":[{"id":"a","name":"One","maxFiles":2,` + recipe + `},{"id":"b","name":"Two",` + recipe + `},
		{"id":"c","name":"Three","profile":"profile-everywhere"}]}`))
	if err != nil || len(section.Profiles) != 1+len(encodingSpec.Profiles) || section.Rules[1].Profile != "profile-a" || section.Profiles[0].Name != "One" {
		t.Fatalf("equal recipes do not share a profile: %s (%v)", mustJSON(section), err)
	}
	if err := section.check(); err != nil {
		t.Fatal(err)
	}
	resolved, err := section.resolve()
	if err != nil {
		t.Fatal(err)
	}
	first, second, third := resolved.Rules[0], resolved.Rules[1], resolved.Rules[2]
	if first.MaxFiles != 2 || first.Name != "One" || second.Name != "Two" || second.Codec != "hevc" || first.actionKey() != second.actionKey() {
		t.Errorf("wrong resolved rules: %s", mustJSON(resolved))
	}
	if third.Quality != "high" || third.Format != "allow" || third.ID != "c" {
		t.Errorf("shipped profile not used: %s", mustJSON(third))
	}
	// Shipped profiles are like any other: deleted ones stay deleted.
	section.Rules, section.Profiles = section.Rules[:0], section.Profiles[:0]
	if again, err := decodeEncoding(mustJSON(section)); err != nil || len(again.Profiles) != 0 {
		t.Errorf("deleted profiles came back: %s (%v)", mustJSON(again), err)
	}
}

// Settings that were never saved start with the shipped rules, which do nothing until enabled.
func TestNewInstallStartsWithDisabledRules(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		settings, err := readEncodingSettings(conn)
		if err != nil || len(settings.Rules) != 2 {
			t.Fatalf("rules = %s, %v", mustJSON(settings), err)
		}
		reencode, repair := settings.Rules[0], settings.Rules[1]
		if reencode.Name != "Re-encode high-bitrate" || reencode.Action != "reencode" || reencode.Codec != "hevc" || !reencode.Condition.hasFilter() || !repair.repair() || repair.Check != "quick" {
			t.Fatalf("rules = %s", mustJSON(settings))
		}
		if reencode.Enabled || repair.Enabled || !settings.AutomationPaused {
			t.Fatal("a new install must not encode files")
		}
		if _, found := encodingSpec.Rules[0].raw["trigger"]; found {
			t.Fatal("reading the settings changed the shipped rules")
		}
		// Shipped rules are like any other: deleted ones stay deleted.
		save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{}, "profiles": []any{}}})
		if settings, err := readEncodingSettings(conn); err != nil || len(settings.Rules) != 0 {
			t.Fatalf("deleted rules came back: %s, %v", mustJSON(settings), err)
		}
	})
}

func TestGuideOpensOnFirstVisitOnly(t *testing.T) {
	guide := func(conn *sql.Conn, mode string) bool {
		t.Helper()
		result, err := operation(mode, taskArgs{}, protocol.Request{}, io.Discard)(conn, "")
		if err != nil {
			t.Fatal(err)
		}
		status, _ := result.(map[string]any)
		return status["guide"] == true
	}
	database(t, func(conn *sql.Conn) {
		if !guide(conn, "migrationStatus") || !guide(conn, "migrationStatus") {
			t.Fatal("a new install must open the guide until it is closed")
		}
		guide(conn, "closeGuide")
		if guide(conn, "migrationStatus") {
			t.Fatal("a closed guide opened again")
		}
	})
	database(t, func(conn *sql.Conn) {
		save(t, conn, map[string]any{"backup": map[string]any{"keep": 2}})
		if guide(conn, "migrationStatus") {
			t.Fatal("the guide opened for someone who already set up DirtyTasks")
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
