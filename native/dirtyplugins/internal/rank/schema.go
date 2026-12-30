package rank

import (
	"database/sql"
	"errors"
	"fmt"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const schemaVersion = 4

var ratingTables = [...]string{"dirty_rank_pools", "dirty_rank_verdicts", "dirty_rank_verdict_log", "dirty_rank_scales"}

func (r repository) schemaVersion() (int, error) {
	var version int
	err := r.conn.QueryRowContext(r.ctx, "SELECT version FROM dirty_schema_versions WHERE plugin_id=?", PluginID).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return version, err
}

func (r repository) ensureSchema() error {
	version, err := r.schemaVersion()
	if err != nil || version == schemaVersion {
		return err
	}
	return storage.Write(r.conn, r.createSchema)
}

func (r repository) createSchema() error {
	version, err := r.schemaVersion()
	if err != nil || version == schemaVersion {
		return err
	}
	if version != 0 {
		return fmt.Errorf("DirtyRank cannot read database schema %d", version)
	}
	if err := r.exec(rankSchema); err != nil {
		return err
	}
	return r.exec("INSERT INTO dirty_schema_versions(plugin_id,version,applied_at) VALUES (?,?,?)", PluginID, schemaVersion, timestamp())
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
