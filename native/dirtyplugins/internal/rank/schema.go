package rank

import (
	"database/sql"
	"errors"
	"fmt"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const schemaVersion = 4

var (
	ratingTables    = [...]string{"dirty_rank_pools", "dirty_rank_verdicts", "dirty_rank_verdict_log", "dirty_rank_scales"}
	previousTables  = [...]string{"dirty_rank_pools", "dirty_rank_baselines", "dirty_rank_battles", "dirty_rank_pools_previous", "dirty_rank_battles_previous"}
	retiredSettings = [...]string{"tau", "initialVolatility", "evidenceWeight", "initialDeviation", "avoidRepeatWindow", "calibrationPercent"}
)

func (r repository) schemaVersion() (int, error) {
	var version int
	err := r.conn.QueryRowContext(r.ctx, "SELECT version FROM dirty_schema_versions WHERE plugin_id=?", PluginID).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return version, err
}

func (r repository) storesLevels() (bool, error) {
	var present bool
	err := r.conn.QueryRowContext(r.ctx, "SELECT EXISTS(SELECT 1 FROM pragma_table_info('dirty_rank_verdict_log') WHERE name='low_level')").Scan(&present)
	return present, err
}

func (r repository) ensureSchema(path string) error {
	version, err := r.schemaVersion()
	if err != nil {
		return err
	}
	if version == schemaVersion {
		present, err := r.storesLevels()
		if err != nil || present {
			return err
		}
	}
	upgraded := false
	err = storage.Write(r.conn, func() error {
		version, err := r.schemaVersion()
		if err != nil {
			return err
		}
		switch {
		case version > schemaVersion:
			return fmt.Errorf("DirtyRank database schema %d is newer than this plugin supports", version)
		case version == schemaVersion:
			present, err := r.storesLevels()
			if err != nil || present {
				return err
			}
			// Null levels identify verdicts written before the level feature.
			return r.exec("ALTER TABLE dirty_rank_verdict_log ADD COLUMN low_level INTEGER; ALTER TABLE dirty_rank_verdict_log ADD COLUMN high_level INTEGER")
		}
		var previous []string
		for _, table := range previousTables {
			var exists bool
			err := r.conn.QueryRowContext(r.ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)", table).Scan(&exists)
			if err != nil {
				return err
			}
			if exists {
				previous = append(previous, table)
			}
		}
		upgraded = len(previous) != 0
		if upgraded {
			if err := storage.BackupBeforeMigration(path); err != nil {
				return err
			}
			for _, table := range previous {
				if err := r.exec("DROP TABLE " + table); err != nil {
					return err
				}
			}
			if err := r.removeRetiredSettings(); err != nil {
				return err
			}
		}
		if err := r.exec(rankSchema); err != nil {
			return err
		}
		if err := r.exec("INSERT OR IGNORE INTO dirty_metadata(namespace,key,value) VALUES (?,'revision','0')", PluginID); err != nil {
			return err
		}
		if upgraded {
			if err := r.incrementRevision(); err != nil {
				return err
			}
		}
		return r.exec(`INSERT INTO dirty_schema_versions(plugin_id,version,applied_at) VALUES (?,?,?)
	ON CONFLICT(plugin_id) DO UPDATE SET version=excluded.version,applied_at=excluded.applied_at`, PluginID, schemaVersion, timestamp())
	})
	if err == nil && upgraded {
		// The migration is committed even if another writer prevents compaction.
		_ = r.exec("VACUUM")
	}
	return err
}

func (r repository) removeRetiredSettings() error {
	stored, err := storage.Values(r.conn, PluginID)
	if err != nil {
		return err
	}
	before := len(stored)
	for _, key := range retiredSettings {
		delete(stored, key)
	}
	if len(stored) == before {
		return nil
	}
	values := make(map[string]any, len(stored))
	for key, value := range stored {
		values[key] = value
	}
	_, err = storage.ReplaceInWrite(r.conn, PluginID, values, "")
	return err
}

// Keep the existing table names and columns. Verdicts are oriented from low_id
// and kept separately from the append-only choice log and the fitted results.
const rankSchema = `
CREATE TABLE dirty_rank_pools (
	performer_id TEXT NOT NULL,
	category_id TEXT NOT NULL,
	cohort TEXT NOT NULL,
	rating REAL NOT NULL,
	deviation REAL NOT NULL,
	matches INTEGER NOT NULL,
	wins INTEGER NOT NULL,
	losses INTEGER NOT NULL,
	draws INTEGER NOT NULL,
	last_rated_at TEXT,
	PRIMARY KEY (performer_id, category_id, cohort)
);
CREATE TABLE dirty_rank_verdicts (
	category_id TEXT NOT NULL,
	cohort TEXT NOT NULL,
	low_id TEXT NOT NULL,
	high_id TEXT NOT NULL,
	score INTEGER NOT NULL CHECK (score BETWEEN -3 AND 3),
	confirmations INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (category_id, cohort, low_id, high_id)
);
CREATE TABLE dirty_rank_verdict_log (
	sequence INTEGER PRIMARY KEY AUTOINCREMENT,
	verdict_id TEXT NOT NULL UNIQUE,
	category_id TEXT NOT NULL,
	cohort TEXT NOT NULL,
	low_id TEXT NOT NULL,
	high_id TEXT NOT NULL,
	score INTEGER NOT NULL,
	previous_score INTEGER,
	previous_confirmations INTEGER,
	previous_updated_at TEXT,
	created_at TEXT NOT NULL,
	undone_at TEXT,
	low_level INTEGER,
	high_level INTEGER
);
CREATE INDEX dirty_rank_verdict_log_by_pair ON dirty_rank_verdict_log(category_id, cohort, low_id, high_id, sequence);
CREATE TABLE dirty_rank_scales (
	category_id TEXT NOT NULL,
	cohort TEXT NOT NULL,
	slightly REAL NOT NULL,
	better REAL NOT NULL,
	much REAL NOT NULL,
	PRIMARY KEY (category_id, cohort)
);
`
