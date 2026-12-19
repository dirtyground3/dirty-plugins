package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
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

func readValues(conn *sql.Conn, id string) (map[string]map[string]json.RawMessage, error) {
	query := "SELECT plugin_id,setting_key,value_json FROM dirty_plugin_settings"
	var params []any
	if id != "" {
		query += " WHERE plugin_id=?"
		params = append(params, id)
	}
	rows, err := conn.QueryContext(context.Background(), query, params...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	values := make(map[string]map[string]json.RawMessage)
	for rows.Next() {
		var plugin, key, value string
		if err := rows.Scan(&plugin, &key, &value); err != nil {
			return nil, err
		}
		if values[plugin] == nil {
			values[plugin] = make(map[string]json.RawMessage)
		}
		values[plugin][key] = json.RawMessage(value)
	}
	return values, rows.Err()
}

// Snapshot reads one managed plugin, or all settings and revision keys when id is empty.
// Plugins may retain a revision even after clearing their last setting.
func Snapshot(conn *sql.Conn, id string) (map[string]any, error) {
	result := map[string]any{}
	err := transaction(conn, false, func() error {
		values, err := readValues(conn, id)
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
		rows, err := conn.QueryContext(context.Background(), "SELECT key,value FROM dirty_metadata WHERE namespace=? AND key LIKE ?", namespace, prefix+"%")
		if err != nil {
			return err
		}
		defer rows.Close()
		revisions := make(map[string]int64)
		var highest int64
		for rows.Next() {
			var key string
			var rev int64
			if err := rows.Scan(&key, &rev); err != nil {
				return err
			}
			_, plugin, _ := strings.Cut(key, ":")
			revisions[plugin] = rev
			highest = max(highest, rev)
		}
		result = map[string]any{"settings": values, "pluginRevisions": revisions, "revision": highest}
		return rows.Err()
	})
	return result, err
}

// Replace uses a decimal string for the optional precondition so huge request
// integers can be reported exactly even when they cannot match a stored revision.
func Replace(conn *sql.Conn, id string, values map[string]any, expected string) (any, error) {
	var next int64
	ctx := context.Background()
	err := transaction(conn, true, func() error {
		rev, err := revision(conn, id)
		if err != nil {
			return err
		}
		if expected != "" && expected != strconv.FormatInt(rev, 10) {
			return fmt.Errorf("Settings for %s changed in another session (expected revision %s, found %d). Reload and retry.", id, expected, rev)
		}
		if _, err = conn.ExecContext(ctx, "DELETE FROM dirty_plugin_settings WHERE plugin_id=?", id); err != nil {
			return err
		}
		stamp := timestamp()
		for key, value := range values {
			if err = putSection(conn, id, key, value, stamp); err != nil {
				return err
			}
		}
		next = rev + 1
		return PutMetadata(conn, namespace, prefix+id, next)
	})
	if err != nil {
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
