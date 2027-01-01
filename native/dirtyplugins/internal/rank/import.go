package rank

import (
	"context"
	"database/sql"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// BackupBattles counts the choices in the attached backup: 0 without any, and -1 when an earlier
// version stored them in another way.
func BackupBattles(conn *sql.Conn) (int, error) {
	version, err := storage.BackupVersion(conn, PluginID)
	if err != nil || version == 0 {
		return 0, err
	}
	if version != schemaVersion {
		return -1, nil
	}
	var battles int
	err = conn.QueryRowContext(context.Background(),
		"SELECT count(*) FROM backup.dirty_rank_verdict_log WHERE undone_at IS NULL").Scan(&battles)
	return battles, err
}

// PrepareImport creates the tables that an import fills, within the caller's write transaction.
func PrepareImport(conn *sql.Conn) error {
	return repository{context.Background(), conn}.createSchema()
}

// Import replaces the settings, and the battles when the attached backup has them as this version
// stores them. PrepareImport comes first.
func Import(conn *sql.Conn, settings map[string]any) error {
	r := repository{context.Background(), conn}
	version, err := storage.BackupVersion(conn, PluginID)
	if err != nil {
		return err
	}
	if version == schemaVersion {
		for _, table := range ratingTables {
			if err := storage.CopyFromBackup(conn, table); err != nil {
				return err
			}
		}
	}
	if _, err := storage.ReplaceInWrite(conn, PluginID, settings, nil); err != nil {
		return err
	}
	// Other settings can give other scores. DirtyRank calculates them when it opens.
	keys, err := r.poolKeys()
	if err != nil {
		return err
	}
	if err := r.writeRefitQueue(keys); err != nil {
		return err
	}
	return r.incrementRevision()
}
