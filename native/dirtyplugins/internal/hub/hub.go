// Package hub serves shared settings, storage and filesystem queries.
package hub

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

//go:generate node ../../../../scripts/generate-settings.mjs --go

// Managed reports whether id belongs to a plugin declared in the hub schema.
func Managed(id string) bool { return slices.Contains(managedIDs, id) }

func Run(mode string, request protocol.Request, root string) (any, error) {
	args := request.Args
	if mode == "capacity" {
		return sourceCapacity(args["paths"])
	}
	if isGridMode(mode) {
		return runGridMode(root, mode, args)
	}
	var id, expected string
	var values map[string]any
	var err error
	switch mode {
	case "getSettings", "setSettings":
		id = protocol.Text(args["pluginId"])
		if !Managed(id) {
			return nil, fmt.Errorf("Unsupported Dirty plugin: %s", id)
		}
		if mode == "setSettings" {
			values, _ = args["settings"].(map[string]any)
			if values == nil {
				return nil, errors.New("Settings must be an object")
			}
			if expected, err = expectedRevision(args["expectedRevision"]); err != nil {
				return nil, err
			}
		}
	case "getAllSettings", "backupDatabase":
	default:
		return nil, fmt.Errorf("Unsupported DirtyPlugins operation mode: %s", mode)
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	result, err := storage.WithDatabase(root, func(conn *sql.Conn, path string) (any, error) {
		switch mode {
		case "backupDatabase":
			return storage.Backup(conn, path)
		case "setSettings":
			return storage.Replace(conn, id, values, expected)
		default:
			return storage.Snapshot(conn, id)
		}
	})
	// Do not keep a read transaction open during the Stash request.
	if err == nil && mode == "getAllSettings" && args["definitions"] != false {
		result.(map[string]any)["settingsDefinitions"] = definitions(root, request.ServerConnection)
	}
	return result, err
}

// Match int(value): truncate floats but require integer strings. Keep integer
// tokens exact even when the caller supplied more than 53 significant bits.
func expectedRevision(value any) (string, error) {
	var text string
	switch v := value.(type) {
	case nil:
		return "", nil
	case bool:
		if v {
			return "1", nil
		}
		return "0", nil
	case string:
		text = strings.TrimSpace(v)
	case json.Number:
		text = v.String()
		if strings.ContainsAny(text, ".eE") {
			// Python's float() underflows to zero; an overflow to infinity has no integer.
			number, err := v.Float64()
			if err == nil || errors.Is(err, strconv.ErrRange) && number == 0 {
				integer, _ := big.NewFloat(number).Int(nil)
				return integer.String(), nil
			}
		}
	}
	if integer, ok := new(big.Int).SetString(text, 10); ok {
		return integer.String(), nil
	}
	return "", errors.New("expectedRevision must be an integer")
}
