package hub

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// Ask Stash only when the caller needs definitions. Any failure falls back
// to sibling packages. Never send a Stash session or API key through a proxy
// or to a redirect destination: the request always targets the calling Stash.
func pluginsPath(connection map[string]any) string {
	body := strings.NewReader(`{"query":"{configuration{general{pluginsPath}}}","variables":{}}`)
	req, err := stash.Request(connection, http.MethodPost, body)
	if err != nil {
		return ""
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := stash.Client(5 * time.Second).Do(req)
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ""
	}
	var result struct {
		Errors []json.RawMessage
		Data   struct {
			Configuration struct{ General struct{ PluginsPath string } }
		}
	}
	if json.NewDecoder(response.Body).Decode(&result) != nil || len(result.Errors) > 0 {
		return ""
	}
	return result.Data.Configuration.General.PluginsPath
}

func definitions(root string, connection map[string]any) map[string]json.RawMessage {
	result := make(map[string]json.RawMessage)
	base := pluginsPath(connection)
	if base == "" {
		base = filepath.Dir(root)
	}
	base, err := filepath.EvalSymlinks(base)
	if err != nil {
		return result
	}
	packages := make(map[string][]string)
	filepath.WalkDir(base, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(entry.Name(), ".yml") {
			return nil
		}
		id := strings.TrimSuffix(entry.Name(), ".yml")
		// Like Python's os.walk, a link to a folder is a folder, not a manifest.
		if entry.Type()&fs.ModeSymlink != 0 {
			if info, err := os.Stat(path); err == nil && info.IsDir() {
				return nil
			}
		}
		if slices.Contains(managedIDs, id) {
			packages[id] = append(packages[id], filepath.Dir(path))
		}
		return nil
	})
	for id, dirs := range packages {
		if len(dirs) != 1 {
			continue
		}
		path, err := filepath.EvalSymlinks(filepath.Join(dirs[0], "settings-definition.json"))
		if err != nil || filepath.Dir(path) != dirs[0] {
			continue
		}
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		raw, err := os.ReadFile(path)
		var fields map[string]json.RawMessage
		var declared string
		if err == nil && json.Unmarshal(raw, &fields) == nil && json.Unmarshal(fields["pluginId"], &declared) == nil && declared == id {
			result[id] = raw
		}
	}
	return result
}
