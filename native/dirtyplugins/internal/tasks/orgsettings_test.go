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

// testdata/strategy.json holds settings with the normalized form and strategy hash
// the Python backend computed. Approvals saved before the Go hub must stay valid.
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
			if hash, err := strategyHash(settings); err != nil || hash != c.Hash {
				t.Fatalf("hash = %s, %v; want %s", hash, err, c.Hash)
			}
		})
	}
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
					nonNil(sortedNames(got.missing)), nonNil(sortedNames(got.invalid)), nil, got.err}, want.rendered)
			}
			basename := c.File.Basename
			if basename == "" {
				basename = "base.mkv"
			}
			for _, want := range c.Filenames {
				got := renderFilename(basename, want.Pattern, variables, want.MaxLength)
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
		if err != nil || !slices.Equal(keys(actions), []string{"backup"}) {
			t.Fatalf("actions = %v, %v", keys(actions), err)
		}
	})
}
