package tasks

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// testdata/strategy.json holds the Python backend's normalize_settings and
// strategy_hash for each input. Approvals saved before the Go hub must stay valid.
func TestStrategyMatchesPython(t *testing.T) {
	raw, err := os.ReadFile("testdata/strategy.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name       string         `json:"name"`
		GOOS       string         `json:"goos"`
		Settings   map[string]any `json:"settings"`
		Normalized map[string]any `json:"normalized"`
		Hash       string         `json:"hash"`
		Error      string         `json:"error"`
	}
	cases0, _ := decodeSection(append(append([]byte(`{"cases":`), raw...), '}'))
	if err := json.Unmarshal(mustJSON(cases0["cases"]), &cases); err != nil {
		t.Fatal(err)
	}
	list := cases0["cases"].([]any)
	for i, c := range cases {
		if c.GOOS != "" && c.GOOS != runtime.GOOS {
			continue
		}
		entry := list[i].(map[string]any)
		t.Run(c.Name, func(t *testing.T) {
			settings, _ := entry["settings"].(map[string]any)
			normalized, err := normalizeOrganization(settings)
			if c.Error != "" {
				if err == nil || err.Error() != c.Error {
					t.Fatalf("error = %v, want %q", err, c.Error)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if string(mustJSON(normalized)) != string(mustJSON(entry["normalized"])) {
				t.Fatalf("normalized =\n%s\nwant\n%s", mustJSON(normalized), mustJSON(entry["normalized"]))
			}
			if hash, err := strategyHash(settings); err != nil || hash != c.Hash {
				t.Fatalf("hash = %s, %v; want %s", hash, err, c.Hash)
			}
		})
	}
}

// testdata/templates.json holds the Python backend's variables, folder and filename
// renderings, rename separator cleanup and folder name sanitation.
func TestTemplatesMatchPython(t *testing.T) {
	raw, err := os.ReadFile("testdata/templates.json")
	if err != nil {
		t.Fatal(err)
	}
	fixture, err := decodeSection(raw)
	if err != nil {
		t.Fatal(err)
	}
	strs := func(value any) []string {
		var result []string
		for _, item := range value.([]any) {
			result = append(result, item.(string))
		}
		return result
	}
	same := func(t *testing.T, label string, got, want any) {
		t.Helper()
		if string(mustJSON(got)) != string(mustJSON(want)) {
			t.Errorf("%s = %s, want %s", label, mustJSON(got), mustJSON(want))
		}
	}
	for i, raw := range fixture["cases"].([]any) {
		c := raw.(map[string]any)
		root := c["root"].(string)
		if strings.Contains(root, `\`) && runtime.GOOS != "windows" {
			continue
		}
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			scene, file := c["scene"].(map[string]any), c["file"].(map[string]any)
			variables := sceneVariables(scene, file, root, " & ", nil)
			same(t, "variables", variables, c["variables"])
			for _, raw := range c["folders"].([]any) {
				want := raw.(map[string]any)
				got := renderFolder("ROOT", want["levels"].([]any), variables)
				same(t, "folder "+string(mustJSON(want["levels"])), map[string]any{"value": filepath.ToSlash(got.value),
					"missing": nonNil(sortedNames(got.missing)), "invalid": nonNil(sortedNames(got.invalid)), "error": got.err},
					map[string]any{"value": want["value"], "missing": want["missing"], "invalid": want["invalid"], "error": want["error"]})
			}
			basename := pyStr(file["basename"])
			if !truthy(file["basename"]) {
				basename = "base.mkv"
			}
			for _, raw := range c["filenames"].([]any) {
				want := raw.(map[string]any)
				length, _ := want["maxLength"].(json.Number).Int64()
				got := renderFilename(basename, want["pattern"].(string), variables, length)
				same(t, "filename "+want["pattern"].(string), map[string]any{"value": got.value, "missing": nonNil(got.missing),
					"invalid": nonNil(got.invalid), "warnings": nonNil(got.warnings), "error": got.err},
					map[string]any{"value": want["value"], "missing": want["missing"], "invalid": want["invalid"],
						"warnings": want["warnings"], "error": want["error"]})
			}
		})
	}
	for _, raw := range fixture["cleanup"].([]any) {
		pair := strs(raw)
		same(t, "cleanup "+pair[0], cleanRenameSeparators(pair[0]), pair[1])
	}
	for _, raw := range fixture["segments"].([]any) {
		pair := strs(raw)
		same(t, "segment "+pair[0], sanitizeSegment(pair[0]), pair[1])
	}
}
