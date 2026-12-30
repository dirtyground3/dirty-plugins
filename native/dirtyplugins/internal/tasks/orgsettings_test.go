package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Leaving out a scene's other files gives another result, so it needs an approval of its own.
func TestPrimaryOnlyChangesTheApprovedStrategy(t *testing.T) {
	hash := func(kind, rule string) string {
		t.Helper()
		settings, err := parseOrganization([]byte(`{"moveEnabled":true,"renameEnabled":true,"` + kind + `":[{` + rule + `}]}`))
		if err != nil {
			t.Fatal(err)
		}
		value, err := strategyHash(settings)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	for kind, rule := range map[string]string{"renameRules": `"pattern":"{title}"`, "moveRules": `"hierarchyLevels":["{studio}"]`} {
		all := hash(kind, rule)
		if all != hash(kind, rule+`,"primaryOnly":false`) {
			t.Error("an option that is off asks for a new approval")
		}
		if all == hash(kind, rule+`,"primaryOnly":true`) {
			t.Error("an approval for all files covers primary files only")
		}
	}
}

// testdata/strategy.json holds settings with the normalized form and strategy hash
// saved before 1.2.0. Those approvals must stay valid.
func TestStrategyKeepsSavedApprovals(t *testing.T) {
	raw, err := os.ReadFile("testdata/strategy.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name       string          `json:"name"`
		GOOS       string          `json:"goos"`
		Settings   json.RawMessage `json:"settings"`
		Normalized json.RawMessage `json:"normalized"`
		Hash       string          `json:"hash"`
		Error      string          `json:"error"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	canonical := func(raw []byte) string {
		var value map[string]any
		if err := decodeJSON(raw, &value); err != nil {
			t.Fatal(err)
		}
		delete(value, "automationMode")
		return string(mustJSON(value))
	}
	for _, c := range cases {
		if c.GOOS != "" && c.GOOS != runtime.GOOS {
			continue
		}
		t.Run(c.Name, func(t *testing.T) {
			settings, err := parseOrganization(c.Settings)
			if c.Error != "" {
				if err == nil || err.Error() != c.Error {
					t.Fatalf("error = %v, want %q", err, c.Error)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got, want := canonical(mustJSON(settings)), canonical(c.Normalized); got != want {
				t.Fatalf("normalized =\n%s\nwant\n%s", got, want)
			}
			if hash, err := namedStrategyHash(settings); err != nil || hash != c.Hash {
				t.Fatalf("hash = %s, %v; want %s", hash, err, c.Hash)
			}
			settings.ApprovedStrategyHash = c.Hash
			if settings, err = parseOrganization(mustJSON(settings)); err != nil {
				t.Fatal(err)
			}
			if hash, err := strategyHash(settings); err != nil || hash != settings.ApprovedStrategyHash {
				t.Fatalf("the approval no longer counts: %s, %v; want %s", settings.ApprovedStrategyHash, err, hash)
			}
		})
	}
}

// testdata/strategy_1.0.16.json holds settings as DirtyTasks 1.0.16 saved them, with
// the strategy hash that release computed. An upgrade must keep both.
func TestUpgradeKeepsReleasedOrganization(t *testing.T) {
	raw, err := os.ReadFile("testdata/strategy_1.0.16.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name     string         `json:"name"`
		Settings map[string]any `json:"settings"`
		Hash     string         `json:"hash"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("%d cases, %v", len(cases), err)
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			database(t, func(conn *sql.Conn) {
				save := func(value any) organizationSettings {
					if err := storage.Write(conn, func() error { return storage.PutSection(conn, PluginID, "organization", value) }); err != nil {
						t.Fatal(err)
					}
					settings, err := readOrganization(conn)
					if err != nil {
						t.Fatal(err)
					}
					if hash, err := strategyHash(settings); err != nil || hash != c.Hash || settings.ApprovedStrategyHash != c.Hash {
						t.Fatalf("hash = %s, %v; approved %s; want %s", hash, err, settings.ApprovedStrategyHash, c.Hash)
					}
					return settings
				}
				settings := save(c.Settings)
				if got, want := settings.RenameRules[0].Pattern, c.Settings["renamePattern"]; got != want {
					t.Errorf("pattern = %q, want %q", got, want)
				}
				if got, want := string(mustJSON(settings.MoveRules[0].HierarchyLevels)), string(mustJSON(c.Settings["hierarchyLevels"])); got != want {
					t.Errorf("levels = %s, want %s", got, want)
				}
				for key, condition := range map[string]ruleCondition{"moveRequireStashId": settings.MoveRules[0].Condition, "renameRequireStashId": settings.RenameRules[0].Condition} {
					if condition.hasFilter() != c.Settings[key] {
						t.Errorf("%s = %+v, want %v", key, condition, c.Settings[key])
					}
				}
				// Saving once in the current format changes nothing.
				save(settings)
			})
		})
	}
}

// 1.0.16 stored empty approvals even when nobody had set up organization.
func TestUpgradeWithoutOrganizationStartsFresh(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		want, err := readOrganization(conn)
		if err != nil || !want.MoveRules[0].Condition.hasFilter() {
			t.Fatalf("fresh = %+v, %v", want, err)
		}
		if want.MoveEnabled || want.RenameEnabled {
			t.Fatal("a new install must not move or rename files")
		}
		if rules := want.MoveRules; len(rules) != 2 || rules[1].Condition.hasFilter() || !slices.Equal(rules[1].HierarchyLevels, []string{"unknown"}) {
			t.Fatalf("a new install must send all other scenes to unknown: %+v", rules)
		}
		if again, err := parseOrganization(mustJSON(want)); err != nil || string(mustJSON(again)) != string(mustJSON(want)) {
			t.Fatalf("the fresh rules cannot be saved: %+v, %v", again, err)
		}
		if err := storage.Write(conn, func() error {
			return storage.PutSection(conn, PluginID, "organization", map[string]any{"approvedPlanDigest": "", "approvedStrategyHash": ""})
		}); err != nil {
			t.Fatal(err)
		}
		got, err := readOrganization(conn)
		if err != nil || string(mustJSON(got)) != string(mustJSON(want)) {
			t.Fatalf("got %+v, %v; want %+v", got, err, want)
		}
	})
}

// testdata/templates.json holds Stash scenes with the variables, folder and
// filename renderings, rename separator cleanup and folder name sanitation
// expected from them.
func TestTemplates(t *testing.T) {
	raw, err := os.ReadFile("testdata/templates.json")
	if err != nil {
		t.Fatal(err)
	}
	type rendered struct {
		Value    string   `json:"value"`
		Missing  []string `json:"missing"`
		Invalid  []string `json:"invalid"`
		Warnings []string `json:"warnings,omitempty"`
		Error    string   `json:"error"`
	}
	var fixture struct {
		Cases []struct {
			Root      string            `json:"root"`
			Scene     organizationScene `json:"scene"`
			File      sceneFile         `json:"file"`
			Variables map[string]string `json:"variables"`
			Folders   []struct {
				Levels []string `json:"levels"`
				rendered
			} `json:"folders"`
			Filenames []struct {
				Pattern   string `json:"pattern"`
				MaxLength int    `json:"maxLength"`
				rendered
			} `json:"filenames"`
		} `json:"cases"`
		Cleanup  [][2]string `json:"cleanup"`
		Segments [][2]string `json:"segments"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	same := func(t *testing.T, label string, got, want any) {
		t.Helper()
		if string(mustJSON(got)) != string(mustJSON(want)) {
			t.Errorf("%s = %s, want %s", label, mustJSON(got), mustJSON(want))
		}
	}
	for i, c := range fixture.Cases {
		if strings.Contains(c.Root, `\`) && runtime.GOOS != "windows" {
			continue
		}
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			variables := sceneVariables(c.File, c.Root, sceneTemplateVariables(c.Scene, " & "))
			same(t, "variables", variables, c.Variables)
			for _, want := range c.Folders {
				got := renderFolder("ROOT", want.Levels, variables)
				same(t, "folder "+strings.Join(want.Levels, "/"), rendered{filepath.ToSlash(got.value),
					nonNil(got.missing), nonNil(got.invalid), nil, got.err}, want.rendered)
			}
			basename := c.File.Basename
			if basename == "" {
				basename = "base.mkv"
			}
			for _, want := range c.Filenames {
				got := renderFilename(basename, want.Pattern, variables, filenameLimit("windows", want.MaxLength, ""))
				same(t, "filename "+want.Pattern, rendered{got.value, nonNil(got.missing), nonNil(got.invalid),
					nonNil(got.warnings), got.err}, want.rendered)
			}
		})
	}
	for _, pair := range fixture.Cleanup {
		same(t, "cleanup "+pair[0], cleanRenameSeparators(pair[0]), pair[1])
	}
	for _, pair := range fixture.Segments {
		same(t, "segment "+pair[0], sanitizeSegment(pair[0]), pair[1])
	}
}

func TestOrganizationRejectsIncompleteRules(t *testing.T) {
	for input, message := range map[string]string{
		`{"moveRules":[null]}`:                   "Invalid destination rule 1.",
		`{"renameRules":[null]}`:                 "Invalid filename rule 1.",
		`{"moveRules":[{}]}`:                     "Check the folder levels for destination rule 1.",
		`{"moveEnabled":"yes"}`:                  "Check the organization setting moveEnabled.",
		`{"maxFilenameLength":"120"}`:            "Check the organization setting maxFilenameLength.",
		`{"moveRules":[{"hierarchyLevels":[]}]}`: "",
		// Only the last rule may take every scene.
		`{"moveRules":[{"hierarchyLevels":[]},{"hierarchyLevels":[]}]}`:                                          "Choose a scene filter for destination rule 1.",
		`{"moveRules":[{"hierarchyLevels":[],"condition":{"scene":{"organized":true}}},{"hierarchyLevels":[]}]}`: "",
		`{"renameRules":[{"pattern":"{title}"},{"pattern":"{date}"}]}`:                                           "Choose a scene filter for filename rule 1.",
	} {
		_, err := parseOrganization([]byte(input))
		if got := fmt.Sprint(err); message == "" && err != nil || message != "" && got != message {
			t.Errorf("%s: %v, want %q", input, err, message)
		}
	}
	settings, err := parseOrganization([]byte(`{"maxFilenameLength":180.7}`))
	if err != nil || settings.MaxFilenameLength != 180 {
		t.Fatalf("a decimal length truncates like the panel: %d, %v", settings.MaxFilenameLength, err)
	}
}

// Without a chosen length, a name is as long as the server's system allows.
func TestFilenameLimitFollowsTheSystem(t *testing.T) {
	latin, japanese, emoji := strings.Repeat("a", 300), strings.Repeat("あ", 300), strings.Repeat("😀", 300)
	folder := `D:\` + strings.Repeat("f", 97) // 100 characters
	for _, c := range []struct {
		goos       string
		chosen     int
		folder     string
		name       string
		characters int
	}{
		{"linux", 0, "/" + strings.Repeat("f", 400), latin, 251},
		{"linux", 0, "/media", japanese, 83},
		{"darwin", 0, "/media", emoji, 62},
		{"windows", 0, `D:\`, latin, 251},
		{"windows", 0, `D:\`, japanese, 251},
		{"windows", 0, `D:\`, emoji, 125},
		{"windows", 0, folder, latin, 154}, // 100 + 1 + 154 + 4 = 259
		{"windows", 0, `D:\` + strings.Repeat("f", 300), latin, 12},
		// A chosen length counts characters, whatever the folder, but never passes what the system can store.
		{"windows", 180, folder, latin, 176},
		{"linux", 180, "/media", latin, 176},
		{"linux", 180, "/media", japanese, 83},
		{"linux", 20, "/media", japanese, 16},
	} {
		name, err := sanitizeFilename(c.name, ".mp4", filenameLimit(c.goos, c.chosen, c.folder))
		if got := len([]rune(strings.TrimSuffix(name, ".mp4"))); err != "" || got != min(c.characters, 240) {
			t.Errorf("%s, chosen %d, folder of %d: %d characters, %q; want %d", c.goos, c.chosen, len(c.folder), got, err, c.characters)
		}
	}
	for input, want := range map[string]int{`{}`: 0, `{"maxFilenameLength":0}`: 0, `{"maxFilenameLength":null}`: 0, `{"maxFilenameLength":5}`: 16, `{"maxFilenameLength":300}`: 255} {
		if settings, err := parseOrganization([]byte(input)); err != nil || settings.MaxFilenameLength != want {
			t.Errorf("%s: %d, %v; want %d", input, settings.MaxFilenameLength, err, want)
		}
	}
}

// Fresh rules must not share filter maps with each other or the constants.
func TestFreshRulesOwnTheirFilters(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		first, err := readOrganization(conn)
		if err != nil {
			t.Fatal(err)
		}
		first.MoveRules[0].Condition.Scene["changed"] = true
		first.MoveRules[0].Condition.Find["q"] = "changed"
		second, err := readOrganization(conn)
		if err != nil {
			t.Fatal(err)
		}
		for _, condition := range []ruleCondition{first.RenameRules[0].Condition, second.MoveRules[0].Condition, organizationConstants.DefaultFilters.Condition} {
			if condition.Scene["changed"] != nil || condition.Find["q"] != nil {
				t.Fatalf("filters are shared: %+v", condition)
			}
		}
	})
}

// Invalid organization settings must not stop backups from running on schedule.
func TestInvalidOrganizationKeepsOtherSchedules(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		if err := storage.Write(conn, func() error {
			return errors.Join(storage.PutSection(conn, PluginID, "organization", map[string]any{"moveEnabled": "yes"}),
				storage.PutSection(conn, PluginID, "execution", map[string]any{"move": "scan", "backup": "scan"}))
		}); err != nil {
			t.Fatal(err)
		}
		actions, err := automatic(conn)
		if err != nil || len(actions) != 1 || actions[0].key != "backup" {
			t.Fatalf("actions = %v, %v", actions, err)
		}
	})
}
