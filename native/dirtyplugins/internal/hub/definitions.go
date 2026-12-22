package hub

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// Stash installs every package beside the hub, in a folder named by its ID.
func definitions(root string) map[string]json.RawMessage {
	result := make(map[string]json.RawMessage)
	for _, id := range managedIDs {
		raw, err := os.ReadFile(filepath.Join(filepath.Dir(root), id, "settings-definition.json"))
		var definition struct {
			PluginID string `json:"pluginId"`
		}
		if err == nil && json.Unmarshal(raw, &definition) == nil && definition.PluginID == id {
			result[id] = raw
		}
	}
	return result
}
