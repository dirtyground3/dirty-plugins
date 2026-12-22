package hub

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

func write(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func definition(id string) string { return `{"pluginId":"` + id + `","settings":{}}` }

func keys(values map[string]json.RawMessage) []string {
	result := []string{}
	for key := range values {
		result = append(result, key)
	}
	slices.Sort(result)
	return result
}

func TestDefinitionsComeFromThePackagesBesideTheHub(t *testing.T) {
	plugins := t.TempDir()
	add := func(folder, contents string) {
		write(t, filepath.Join(plugins, folder, "settings-definition.json"), contents)
	}
	add("dirtyPlugins", definition("dirtyPlugins"))
	add("dirtyRank", definition("dirtyRank"))
	add("dirtyStats", definition("dirtyRank"))
	add("dirtyTasks", "{not json")
	add("otherPlugin", definition("otherPlugin"))
	add(filepath.Join("source", "multiscreen"), definition("multiscreen"))

	got := keys(definitions(filepath.Join(plugins, "dirtyPlugins")))
	if want := []string{"dirtyPlugins", "dirtyRank"}; !slices.Equal(got, want) {
		t.Fatalf("definitions = %v, want %v", got, want)
	}
}

func TestRunValidatesBeforeOpeningTheDatabase(t *testing.T) {
	root := t.TempDir()
	request := func(args string) protocol.Request {
		parsed, err := protocol.ReadRequest(strings.NewReader(`{"args":` + args + `}`))
		if err != nil {
			t.Fatal(err)
		}
		return parsed
	}
	for args, want := range map[string]string{
		`{}`:                                     "Unsupported DirtyPlugins operation mode: nope",
		`{"pluginId":"otherPlugin"}`:             "Unsupported Dirty plugin: otherPlugin",
		`{"pluginId":"dirtyRank"}`:               "Settings must be an object",
		`{"pluginId":"dirtyRank","settings":[]}`: "Invalid plugin arguments: settings has the wrong type",
		`{"pluginId":"dirtyRank","settings":{},"expectedRevision":"7.5"}`: "Invalid plugin arguments: expectedRevision has the wrong type",
	} {
		mode := "setSettings"
		if args == `{}` {
			mode = "nope"
		}
		if _, err := Run(mode, request(args), root); err == nil || err.Error() != want {
			t.Errorf("Run(%s, %s) = %v, want %s", mode, args, err, want)
		}
	}
	if entries, _ := os.ReadDir(root); len(entries) != 0 {
		t.Fatalf("validation failures created files: %v", entries)
	}
}

func TestGetAllSettingsLeavesOutDefinitionsOnlyForFalse(t *testing.T) {
	root := filepath.Join(t.TempDir(), "dirtyPlugins")
	for value, want := range map[string]bool{"false": false, "true": true, "null": true} {
		result, err := Run("getAllSettings", protocol.Request{Args: json.RawMessage(`{"definitions":` + value + `}`)}, root)
		if err != nil {
			t.Fatal(err)
		}
		if _, included := result.(map[string]any)["settingsDefinitions"]; included != want {
			t.Errorf("definitions=%s: included %v", value, included)
		}
	}
}
