// Package hub serves shared settings, storage and filesystem queries.
package hub

import (
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

//go:generate node ../../../../scripts/generate-settings.mjs --go

// Managed reports whether id belongs to a plugin declared in the hub schema.
func Managed(id string) bool { return slices.Contains(managedIDs, id) }

type hubRequest struct {
	PluginID         string         `json:"pluginId"`
	Settings         map[string]any `json:"settings"`
	ExpectedRevision *int64         `json:"expectedRevision"`
	Definitions      *bool          `json:"definitions"`
	Paths            []string       `json:"paths"`
}

func Run(mode string, request protocol.Request, root string) (any, error) {
	if isGridMode(mode) {
		return runGridMode(root, mode, request)
	}
	if isBackupMode(mode) {
		return runBackupMode(root, mode, request)
	}
	if _, ok := stashDBModes[mode]; ok {
		return runStashDB(mode, request, root, stashDBEndpoint)
	}
	var args hubRequest
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	switch mode {
	case "capacity":
		return sourceCapacity(args.Paths)
	case "getSettings", "setSettings":
		if !Managed(args.PluginID) {
			return nil, fmt.Errorf("Unsupported Dirty plugin: %s", args.PluginID)
		}
		if mode == "setSettings" && args.Settings == nil {
			return nil, errors.New("Settings must be an object")
		}
	case "getAllSettings", "backupDatabase":
	default:
		return nil, fmt.Errorf("Unsupported DirtyPlugins operation mode: %s", mode)
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	result, err := storage.WithDatabase(root, func(conn *sql.Conn, path string) (any, error) {
		switch mode {
		case "backupDatabase":
			return saveCopy(conn, path, request.ServerConnection)
		case "setSettings":
			return storage.Replace(conn, args.PluginID, args.Settings, args.ExpectedRevision)
		case "getSettings":
			return storage.Snapshot(conn, args.PluginID)
		default:
			return storage.Snapshot(conn, "")
		}
	})
	if err == nil && mode == "getAllSettings" && (args.Definitions == nil || *args.Definitions) {
		result.(map[string]any)["settingsDefinitions"] = definitions(root)
	}
	return result, err
}
