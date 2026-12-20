package rank

import (
	"crypto/rand"
	"errors"
	"fmt"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const pendingRefits = "pending-refits"

func (r repository) readSettings() (map[string]any, error) {
	values, err := storage.Values(r.conn, PluginID)
	if err != nil {
		return nil, err
	}
	raw := make(map[string]any, len(values))
	for key, value := range values {
		raw[key] = decode(string(value))
	}
	return raw, nil
}

func (r repository) saveSettings(args map[string]any) (any, error) {
	values, ok := args["settings"].(map[string]any)
	if !ok {
		return nil, errors.New("DirtyRank settings must be an object")
	}
	expected, err := expectedRevision(args)
	if err != nil {
		return nil, err
	}
	remaps, err := canonicalizeCategories(values)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = storage.Write(r.conn, func() error {
		if _, err := storage.CheckRevision(r.conn, PluginID, expected); err != nil {
			return err
		}
		current, err := r.readSettings()
		if err != nil {
			return err
		}
		// Only currently stored IDs can move a pool. An ID in a new
		// category object does not identify a pool on its own.
		existing, _ := maybeJSON(current["categories"]).(map[string]any)
		moved := false
		for cohort, mapping := range remaps {
			items, _ := existing[cohort].([]any)
			active := map[string]string{}
			for _, item := range items {
				category, _ := item.(map[string]any)
				if next, ok := mapping[cleanText(category["id"])]; ok {
					active[cleanText(category["id"])] = next
				}
			}
			if len(active) != 0 {
				if err := r.moveCategoryIDs(cohort, active); err != nil {
					return err
				}
				moved = true
			}
		}
		if moved {
			if err := r.incrementRevision(); err != nil {
				return err
			}
		}
		result, err = storage.ReplaceInWrite(r.conn, PluginID, values, expected)
		if err != nil {
			return err
		}
		if normalizeFit(current) == normalizeFit(values) {
			return nil
		}
		// Save first, then refit one pool per transaction. Persist the remaining
		// pools so a killed process can resume without a second settings edit.
		keys, err := r.poolKeys()
		if err != nil {
			return err
		}
		return r.writeRefitQueue(keys)
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (r repository) moveCategoryIDs(cohort string, mapping map[string]string) error {
	temporary := make(map[string]string, len(mapping))
	for old, next := range mapping {
		if _, moving := mapping[next]; !moving {
			for _, table := range ratingTables {
				var exists bool
				err := r.conn.QueryRowContext(r.ctx, "SELECT EXISTS(SELECT 1 FROM "+table+" WHERE cohort=? AND category_id=?)", cohort, next).Scan(&exists)
				if err != nil {
					return err
				}
				if exists {
					return fmt.Errorf("Cannot rename a %s category to %s: ratings already use that ID", cohort, next)
				}
			}
		}
		var id [16]byte
		rand.Read(id[:])
		temporary[old] = fmt.Sprintf("__dirty_rank_migration_%x", id)
	}
	move := func(from, to string) error {
		for _, table := range ratingTables {
			if err := r.exec("UPDATE "+table+" SET category_id=? WHERE cohort=? AND category_id=?", to, cohort, from); err != nil {
				return err
			}
		}
		return nil
	}
	for old, temp := range temporary {
		if err := move(old, temp); err != nil {
			return err
		}
	}
	for old, temp := range temporary {
		if err := move(temp, mapping[old]); err != nil {
			return err
		}
	}
	queue, err := r.pendingPools()
	if err != nil {
		return err
	}
	changed := false
	for i, key := range queue {
		if key[1] == cohort {
			if next, ok := mapping[key[0]]; ok {
				queue[i][0] = next
				changed = true
			}
		}
	}
	if changed {
		return r.writeRefitQueue(queue)
	}
	return nil
}

func (r repository) poolKeys() ([][2]string, error) {
	rows, err := r.conn.QueryContext(r.ctx, `SELECT category_id,cohort FROM dirty_rank_verdicts
		UNION SELECT category_id,cohort FROM dirty_rank_pools
		UNION SELECT category_id,cohort FROM dirty_rank_scales ORDER BY category_id,cohort`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var keys [][2]string
	for rows.Next() {
		var key [2]string
		if err := rows.Scan(&key[0], &key[1]); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

func (r repository) pendingPools() ([][2]string, error) {
	var queue [][2]string
	err := storage.Metadata(r.conn, PluginID, pendingRefits, &queue)
	return queue, err
}

func (r repository) writeRefitQueue(queue [][2]string) error {
	if len(queue) == 0 {
		return r.exec("DELETE FROM dirty_metadata WHERE namespace=? AND key=?", PluginID, pendingRefits)
	}
	return storage.PutMetadata(r.conn, PluginID, pendingRefits, queue)
}

func (r repository) drainRefits() error {
	queue, err := r.pendingPools()
	if err != nil {
		return err
	}
	for len(queue) != 0 {
		err := storage.Write(r.conn, func() error {
			// Another process may have finished the work or changed settings.
			var err error
			queue, err = r.pendingPools()
			if err != nil || len(queue) == 0 {
				return err
			}
			raw, err := r.readSettings()
			if err != nil {
				return err
			}
			pool := poolID{queue[0][0], queue[0][1]}
			if _, err := r.refit(pool, normalizeFit(raw)); err != nil {
				return fmt.Errorf("Could not refit DirtyRank ratings for %s / %s: %w", pool.cohort, pool.category, err)
			}
			if err := r.incrementRevision(); err != nil {
				return err
			}
			queue = queue[1:]
			return r.writeRefitQueue(queue)
		})
		if err != nil {
			return err
		}
	}
	return nil
}
