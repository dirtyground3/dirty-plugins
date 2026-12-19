package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// Write serializes read-modify-write operations across plugin processes.
// Do not hold this transaction while calling Stash or launching children.
func Write(conn *sql.Conn, fn func() error) error { return transaction(conn, true, fn) }

// Read keeps related settings and metadata reads in the same snapshot.
func Read(conn *sql.Conn, fn func() error) error { return transaction(conn, false, fn) }

func Metadata(conn *sql.Conn, namespace, key string, target any) error {
	var value string
	err := conn.QueryRowContext(context.Background(), "SELECT value FROM dirty_metadata WHERE namespace=? AND key=?", namespace, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(value), target)
}

func PutMetadata(conn *sql.Conn, namespace, key string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = conn.ExecContext(context.Background(), `INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)
 ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value`, namespace, key, string(raw))
	return err
}

func Section(conn *sql.Conn, id, key string, target any) error {
	var raw string
	err := conn.QueryRowContext(context.Background(), "SELECT value_json FROM dirty_plugin_settings WHERE plugin_id=? AND setting_key=?", id, key).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(raw), target)
}

func Revision(conn *sql.Conn, id string) (int64, error) { return revision(conn, id) }
