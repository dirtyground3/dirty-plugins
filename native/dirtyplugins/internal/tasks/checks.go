package tasks

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Scene tag checks predate performer checks, so each kind keeps its own table.
var checkTables = map[string]string{"scene": "dirty_tidy_tag_checks", "performer": "dirty_tidy_performer_checks"}

// checkCache keeps the successful checks of one source for a day, shared with the Python backend.
type checkCache struct {
	conn     *sql.Conn
	endpoint string
	table    string
}

type check struct {
	id, identity string
	at           float64
}

func newCheckCache(conn *sql.Conn, endpoint, kind string) (checkCache, error) {
	cache := checkCache{conn, endpoint, checkTables[kind]}
	err := storage.Write(conn, func() error {
		_, err := conn.ExecContext(ctx(), `CREATE TABLE IF NOT EXISTS `+cache.table+` (
                endpoint TEXT NOT NULL, scene_id TEXT NOT NULL,
                identity TEXT NOT NULL, checked_at REAL NOT NULL,
                PRIMARY KEY(endpoint, scene_id)
            )`)
		return err
	})
	return cache, err
}

// fresh returns the IDs checked within the last day with the same identity.
func (c checkCache) fresh(identities map[string]string) (map[string]bool, error) {
	result := map[string]bool{}
	if len(identities) == 0 {
		return result, nil
	}
	at := seconds(now())
	args := []any{c.endpoint, at - tagCacheSeconds, at}
	for id := range identities {
		args = append(args, id)
	}
	err := storage.Read(c.conn, func() error {
		rows, err := c.conn.QueryContext(ctx(), "SELECT scene_id, identity FROM "+c.table+
			" WHERE endpoint=? AND checked_at>? AND checked_at<=? AND scene_id IN (?"+strings.Repeat(",?", len(identities)-1)+")", args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, identity string
			if err := rows.Scan(&id, &identity); err != nil {
				return err
			}
			if identities[id] == identity {
				result[id] = true
			}
		}
		return rows.Err()
	})
	return result, err
}

// save writes one page of checks in one transaction, outside network I/O.
func (c checkCache) save(checks []check) error {
	if len(checks) == 0 {
		return nil
	}
	return storage.Write(c.conn, func() error {
		for _, item := range checks {
			if _, err := c.conn.ExecContext(ctx(), `INSERT INTO `+c.table+`(endpoint, scene_id, identity, checked_at) VALUES (?, ?, ?, ?)
                   ON CONFLICT(endpoint, scene_id) DO UPDATE SET identity=excluded.identity, checked_at=excluded.checked_at
                   WHERE excluded.checked_at >= `+c.table+`.checked_at`, c.endpoint, item.id, item.identity, item.at); err != nil {
				return err
			}
		}
		return nil
	})
}

// identity hashes a value the way Python's json.dumps(value, sort_keys=True,
// separators=(",", ":")) encodes it, so checks Python saved stay valid.
func identity(value any) string {
	encoded, _ := protocol.PythonJSON(value)
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}
