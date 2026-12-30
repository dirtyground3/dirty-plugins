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

// checkCache keeps the successful checks of one source for a day.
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
func (c checkCache) fresh(items []check) (map[string]bool, error) {
	result := map[string]bool{}
	if len(items) == 0 {
		return result, nil
	}
	identities := make(map[string]string, len(items))
	at := seconds(now())
	args := []any{c.endpoint, at - tagCacheSeconds, at}
	for _, item := range items {
		identities[item.id] = item.identity
		args = append(args, item.id)
	}
	err := storage.Each(c.conn, func(row storage.Row) error {
		var id, identity string
		if err := row.Scan(&id, &identity); err != nil {
			return err
		}
		if identities[id] == identity {
			result[id] = true
		}
		return nil
	}, "SELECT scene_id, identity FROM "+c.table+
		" WHERE endpoint=? AND checked_at>? AND checked_at<=? AND scene_id IN (?"+strings.Repeat(",?", len(items)-1)+")", args...)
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

// digest hashes the compact ASCII JSON of strings, lists and maps, with sorted keys. Saved checks,
// completed outputs, quality searches and rule sets are found by it, so the text must not change.
func digest(value any) string {
	encoded, err := protocol.JSON(value, true)
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}
