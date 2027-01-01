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
	return readMetadata(conn, "main", namespace, key, target)
}

// BackupMetadata reads from the attached backup.
func BackupMetadata(conn *sql.Conn, namespace, key string, target any) error {
	return readMetadata(conn, "backup", namespace, key, target)
}

func readMetadata(conn *sql.Conn, database, namespace, key string, target any) error {
	var value string
	err := conn.QueryRowContext(context.Background(), "SELECT value FROM "+database+".dirty_metadata WHERE namespace=? AND key=?", namespace, key).Scan(&value)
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

// Shrink gives the space of deleted records back to the disk once a quarter of the file is free.
// While something else uses the database there is a next time.
func Shrink(conn *sql.Conn) error {
	ctx := context.Background()
	var pages, free int64
	if err := conn.QueryRowContext(ctx, "SELECT page_count, freelist_count FROM pragma_page_count, pragma_freelist_count").Scan(&pages, &free); err != nil {
		return err
	}
	if free < 256 || free < pages/4 {
		return nil
	}
	_, err := conn.ExecContext(ctx, "VACUUM; PRAGMA wal_checkpoint(TRUNCATE)")
	if isBusy(err) {
		return nil
	}
	return err
}

// Row is one result row to scan.
type Row interface{ Scan(...any) error }

// Each calls scan for every row. The query is closed before Each returns.
func Each(conn *sql.Conn, scan func(Row) error, query string, args ...any) error {
	rows, err := conn.QueryContext(context.Background(), query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

// Query collects one value per row.
func Query[T any](conn *sql.Conn, scan func(Row, *T) error, query string, args ...any) ([]T, error) {
	var values []T
	err := Each(conn, func(row Row) error {
		var value T
		if err := scan(row, &value); err != nil {
			return err
		}
		values = append(values, value)
		return nil
	}, query, args...)
	return values, err
}
