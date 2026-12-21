package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Scenes recorded per source job until the queued DirtyTasks job takes them.
// The scenes table is plugin-owned; deleting a source deletes its scenes.
const automationTables = `
CREATE TABLE IF NOT EXISTS dirty_tasks_automation (
 source TEXT PRIMARY KEY, trigger TEXT NOT NULL, job_id TEXT NOT NULL, start_time TEXT NOT NULL,
 created REAL NOT NULL, queued INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dirty_tasks_automation_scenes (
 source TEXT NOT NULL REFERENCES dirty_tasks_automation(source) ON DELETE CASCADE,
 scene_id INTEGER NOT NULL, PRIMARY KEY (source, scene_id)
) WITHOUT ROWID;`

// A source whose job never ran, for example after a Stash restart, is dropped after a week.
const abandoned = 7 * 24 * time.Hour

const internalScans = storage.InternalScansNamespace

// hook records the scene behind a Scene.Create.Post or Scene.Update.Post during
// a Scan or Identify. The first scene of a job queues one DirtyTasks job, which
// Stash runs after the Scan or Identify finishes.
func hook(conn *sql.Conn, connection *stash.Connection, scene protocol.Hook) (any, error) {
	if scene.Type != "Scene.Create.Post" && scene.Type != "Scene.Update.Post" || scene.ID <= 0 {
		return map[string]any{"ignored": "not a scene hook"}, nil
	}
	actions, err := automatic(conn)
	if err != nil {
		return nil, err
	}
	used := func(trigger string) bool {
		return slices.ContainsFunc(actions, func(a action) bool { return a.trigger == trigger })
	}
	// Ask Stash nothing unless an action runs after Scan or Identify.
	if !used("scan") && !used("identify") {
		return map[string]any{"ignored": "no action runs after Scan or Identify"}, nil
	}
	source, err := sourceJob(connection)
	if err != nil {
		return nil, err
	}
	switch {
	case source.trigger == "":
		return map[string]any{"ignored": "no Scan or Identify is running"}, nil
	case !used(source.trigger):
		return map[string]any{"ignored": "no action runs after this job"}, nil
	// A Scan's own hooks carry no input; an edit saved meanwhile does.
	case source.trigger == "scan" && scene.Input != nil:
		return map[string]any{"ignored": "an edit during the Scan"}, nil
	}
	if source.trigger == "scan" {
		if internal, err := internalScan(conn, source); err != nil || internal {
			return map[string]any{"ignored": "a scan started by a Dirty plugin"}, err
		}
	}
	key, _ := json.Marshal([]string{source.trigger, source.id, source.startTime})
	claimed, err := record(conn, string(key), source, scene.ID)
	if err != nil || !claimed {
		return map[string]any{"recorded": scene.ID}, err
	}
	description := fmt.Sprintf(hookPrefix+"%s #%s", title(source.trigger), source.id)
	queued, err := queue(connection, description, map[string]any{"mode": "automation", "source": string(key)})
	if err != nil {
		// The next hook of the same job tries again.
		storage.Write(conn, func() error {
			_, err := conn.ExecContext(ctx(), "UPDATE dirty_tasks_automation SET queued=0 WHERE source=?", string(key))
			return err
		})
		return nil, fmt.Errorf("DirtyTasks could not queue its job after %s #%s: %w", title(source.trigger), source.id, err)
	}
	return map[string]any{"recorded": scene.ID, "queuedJobId": queued}, nil
}

func ctx() context.Context { return context.Background() }

func title(trigger string) string { return strings.ToUpper(trigger[:1]) + trigger[1:] }

// record adds the scene and reports whether this call must queue the job.
func record(conn *sql.Conn, key string, source job, scene int64) (bool, error) {
	claimed := false
	err := storage.Write(conn, func() error {
		if _, err := conn.ExecContext(ctx(), automationTables); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx(), `INSERT OR IGNORE INTO dirty_tasks_automation(source,trigger,job_id,start_time,created)
 VALUES (?,?,?,?,?)`, key, source.trigger, source.id, source.startTime, seconds(now())); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx(), "INSERT OR IGNORE INTO dirty_tasks_automation_scenes(source,scene_id) VALUES (?,?)", key, scene); err != nil {
			return err
		}
		result, err := conn.ExecContext(ctx(), "UPDATE dirty_tasks_automation SET queued=1 WHERE source=? AND queued=0", key)
		if err != nil {
			return err
		}
		affected, err := result.RowsAffected()
		if claimed = affected == 1; claimed {
			_, err = conn.ExecContext(ctx(), "DELETE FROM dirty_tasks_automation WHERE created<? AND source<>?", seconds(now().Add(-abandoned)), key)
		}
		return err
	})
	return claimed, err
}

func internalScan(conn *sql.Conn, source job) (bool, error) {
	return storage.IsInternalScan(conn, source.id, source.startTime)
}

// take removes the recorded source and returns its job and scenes, so only one run processes them.
func take(conn *sql.Conn, key string) (job, []int64, bool, error) {
	var source job
	var scenes []int64
	found := false
	err := storage.Write(conn, func() error {
		if _, err := conn.ExecContext(ctx(), automationTables); err != nil {
			return err
		}
		err := conn.QueryRowContext(ctx(), "SELECT trigger,job_id,start_time FROM dirty_tasks_automation WHERE source=?", key).
			Scan(&source.trigger, &source.id, &source.startTime)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		found = true
		scenes, err = storage.Query(conn, func(row storage.Row, id *int64) error { return row.Scan(id) },
			"SELECT scene_id FROM dirty_tasks_automation_scenes WHERE source=? ORDER BY scene_id", key)
		if err != nil {
			return err
		}
		_, err = conn.ExecContext(ctx(), "DELETE FROM dirty_tasks_automation WHERE source=?", key)
		return err
	})
	return source, scenes, found, err
}
