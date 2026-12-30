package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const namespace = "dirtyPlugins.settings"
const prefix = "plugin-revision:"

func revision(conn *sql.Conn, id string) (int64, error) {
	var value int64
	err := conn.QueryRowContext(context.Background(), "SELECT value FROM dirty_metadata WHERE namespace=? AND key=?", namespace, prefix+id).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return value, err
}

func readValues(conn *sql.Conn, table, id string) (map[string]map[string]json.RawMessage, error) {
	query := "SELECT plugin_id,setting_key,value_json FROM " + table
	var params []any
	if id != "" {
		query += " WHERE plugin_id=?"
		params = append(params, id)
	}
	values := make(map[string]map[string]json.RawMessage)
	err := Each(conn, func(row Row) error {
		var plugin, key, value string
		if err := row.Scan(&plugin, &key, &value); err != nil {
			return err
		}
		if values[plugin] == nil {
			values[plugin] = make(map[string]json.RawMessage)
		}
		values[plugin][key] = json.RawMessage(value)
		return nil
	}, query, params...)
	return values, err
}

// Snapshot reads one managed plugin, or all settings and revision keys when id is empty.
// Plugins may retain a revision even after clearing their last setting.
func Snapshot(conn *sql.Conn, id string) (map[string]any, error) {
	result := map[string]any{}
	err := transaction(conn, false, func() error {
		values, err := readValues(conn, "dirty_plugin_settings", id)
		if err != nil {
			return err
		}
		if id != "" {
			rev, err := revision(conn, id)
			if err != nil {
				return err
			}
			if values[id] == nil {
				values[id] = make(map[string]json.RawMessage)
			}
			result = map[string]any{"pluginId": id, "settings": values[id], "revision": rev}
			return nil
		}
		revisions := make(map[string]int64)
		var highest int64
		err = Each(conn, func(row Row) error {
			var key string
			var rev int64
			if err := row.Scan(&key, &rev); err != nil {
				return err
			}
			_, plugin, _ := strings.Cut(key, ":")
			revisions[plugin] = rev
			highest = max(highest, rev)
			return nil
		}, "SELECT key,value FROM dirty_metadata WHERE namespace=? AND key LIKE ?", namespace, prefix+"%")
		result = map[string]any{"settings": values, "pluginRevisions": revisions, "revision": highest}
		return err
	})
	return result, err
}

// Values reads stored settings inside a caller-owned transaction.
func Values(conn *sql.Conn, id string) (map[string]json.RawMessage, error) {
	values, err := readValues(conn, "dirty_plugin_settings", id)
	if err != nil {
		return nil, err
	}
	if values[id] == nil {
		return map[string]json.RawMessage{}, nil
	}
	return values[id], nil
}

// Replace writes a plugin's settings. With an expected revision, it refuses to
// overwrite a newer save.
func Replace(conn *sql.Conn, id string, values map[string]any, expected *int64) (any, error) {
	var result map[string]any
	err := transaction(conn, true, func() error {
		var err error
		result, err = ReplaceInWrite(conn, id, values, expected)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// CheckRevision validates a precondition inside a caller-owned transaction.
func CheckRevision(conn *sql.Conn, id string, expected *int64) (int64, error) {
	rev, err := revision(conn, id)
	if err == nil && expected != nil && *expected != rev {
		err = fmt.Errorf("Settings for %s changed in another session (expected revision %d, found %d). Reload and retry.", id, *expected, rev)
	}
	return rev, err
}

// ReplaceInWrite updates settings together with other data in one Write.
func ReplaceInWrite(conn *sql.Conn, id string, values map[string]any, expected *int64) (map[string]any, error) {
	rev, err := CheckRevision(conn, id, expected)
	if err != nil {
		return nil, err
	}
	if _, err = conn.ExecContext(context.Background(), "DELETE FROM dirty_plugin_settings WHERE plugin_id=?", id); err != nil {
		return nil, err
	}
	stamp := timestamp()
	for key, value := range values {
		if err := putSection(conn, id, key, value, stamp); err != nil {
			return nil, err
		}
	}
	next := rev + 1
	if err := PutMetadata(conn, namespace, prefix+id, next); err != nil {
		return nil, err
	}
	return map[string]any{"pluginId": id, "revision": next, "settings": values}, nil
}

// PutSection changes one setting and advances the plugin revision within the
// caller's Write transaction. Other sections retain their exact stored values.
func PutSection(conn *sql.Conn, id, key string, value any) error {
	rev, err := revision(conn, id)
	if err != nil {
		return err
	}
	if err := putSection(conn, id, key, value, timestamp()); err != nil {
		return err
	}
	return PutMetadata(conn, namespace, prefix+id, rev+1)
}

func putSection(conn *sql.Conn, id, key string, value any, stamp string) error {
	encoded, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = conn.ExecContext(context.Background(), `INSERT INTO dirty_plugin_settings(plugin_id,setting_key,value_json,updated_at)
 VALUES (?,?,?,?) ON CONFLICT(plugin_id,setting_key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
		id, key, string(encoded), stamp)
	return err
}
