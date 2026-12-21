package rank

import (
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

func (r repository) saveSettings(args rankRequest) (any, error) {
	if args.Settings == nil {
		return nil, errors.New("DirtyRank settings must be an object")
	}
	if args.ExpectedRevision == nil {
		return nil, errors.New("DirtyRank settings require a revision from the latest read")
	}
	var result map[string]any
	err := storage.Write(r.conn, func() error {
		current, err := r.readSettings()
		if err != nil {
			return err
		}
		result, err = storage.ReplaceInWrite(r.conn, PluginID, args.Settings, args.ExpectedRevision)
		if err != nil {
			return err
		}
		if normalizeFit(current) == normalizeFit(args.Settings) {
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

func (r repository) poolKeys() ([][2]string, error) {
	return storage.Query(r.conn, func(row storage.Row, key *[2]string) error { return row.Scan(&key[0], &key[1]) },
		`SELECT category_id,cohort FROM dirty_rank_verdicts
		UNION SELECT category_id,cohort FROM dirty_rank_pools
		UNION SELECT category_id,cohort FROM dirty_rank_scales ORDER BY category_id,cohort`)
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
