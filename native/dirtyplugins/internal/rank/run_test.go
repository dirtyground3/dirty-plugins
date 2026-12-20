package rank

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"math"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func TestRatingReadKeepsTheRefitCheckOnItsOwnSnapshot(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	root := t.TempDir()
	record := protocol.Request{Args: map[string]any{
		"categoryId": "appearance", "cohort": "FEMALE", "leftId": "1", "rightId": "2",
		"score": json.Number("0"), "verdictId": "before-settings-save",
	}}
	if _, err := Run("record", record, root, io.Discard); err != nil {
		t.Fatal(err)
	}

	_, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		reader := repository{context.Background(), conn}
		return reader.withCurrentRatings(false, func() (any, error) {
			// A second connection can commit while the first is reading in WAL
			// mode. Save settings exactly between the reader's queue check
			// and its first query of the settings or ratings.
			_, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
				writer := repository{context.Background(), conn}
				return writer.saveSettings(map[string]any{
					"settings": map[string]any{"initialRating": json.Number("1250")}, "expectedRevision": json.Number("0"),
				})
			})
			if err != nil {
				return nil, err
			}
			settings, err := reader.readSettings()
			if err != nil {
				return nil, err
			}
			if normalizeFit(settings).InitialRating != constants.Numbers["initialRating"].Fallback {
				t.Fatal("rating read saw the competing settings save after checking the refit queue")
			}
			return reader.allStates()
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	// A later rating request must finish the queued refit before reading.
	result, err := Run("loadAll", protocol.Request{}, root, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	states := result.(map[string]any)["states"].(map[string]*performerState)
	pool := states["1"].Pools["appearance|FEMALE"]
	if math.Abs(pool.Rating-1250) > 1e-8 {
		t.Fatalf("read a stale rating after the settings save: %g", pool.Rating)
	}
}
