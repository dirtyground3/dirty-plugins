package tasks

import (
	"context"
	"database/sql"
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
// queued is 0 before the job is queued, 1 after and 2 once it took the scenes; the
// row then stays so the same Scan never queues a second job. The scenes table is
// plugin-owned; deleting a source deletes its scenes.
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

// editedSource keeps the scenes edited since the last Scan. The next Scan's job
// takes them too, so a scene matched after its Scan is still moved or renamed.
const editedSource = "edited"

// hook records the scene behind a Scene.Create.Post or Scene.Update.Post. The
// first scene of a Scan or Identify queues one DirtyTasks job, which Stash runs
// after that job finishes. Any other edit waits for the next Scan.
func hook(conn *sql.Conn, connection *stash.Connection, scene protocol.Hook) (any, error) {
	if scene.Type != "Scene.Create.Post" && scene.Type != "Scene.Update.Post" || scene.ID <= 0 {
		return map[string]any{"ignored": "not a scene hook"}, nil
	}
	scan, err := triggerUsed(conn, "scan")
	if err != nil {
		return nil, err
	}
	identify, err := triggerUsed(conn, "identify")
	if err != nil {
		return nil, err
	}
	// Ask Stash nothing unless an action runs after Scan or Identify.
	if !scan && !identify {
		return map[string]any{"ignored": "no action runs after Scan or Identify"}, nil
	}
	source, err := sourceJob(connection)
	if err != nil {
		return nil, err
	}
	// A Scan's own hooks carry no input; an edit saved meanwhile does.
	edit := scene.Input != nil
	switch {
	case source.trigger == "identify" && identify:
	case edit && !scan:
		return map[string]any{"ignored": "no action runs after Scan"}, nil
	case edit && ownUpdate(source, scene):
		return map[string]any{"ignored": "an update by a Dirty plugin"}, nil
	case edit:
		return map[string]any{"edited": scene.ID}, recordEdit(conn, scene.ID)
	case source.trigger == "":
		return map[string]any{"ignored": "no Scan or Identify is running"}, nil
	case source.trigger != "scan" || !scan:
		return map[string]any{"ignored": "no action runs after this job"}, nil
	}
	if source.trigger == "scan" {
		if internal, err := internalScan(conn, source); err != nil || internal {
			return map[string]any{"ignored": "a scan started by a Dirty plugin"}, err
		}
	}
	claimed, err := record(conn, source, scene.ID)
	if err != nil || !claimed {
		return map[string]any{"recorded": scene.ID}, err
	}
	queued, err := queueSource(conn, connection, source)
	if err != nil {
		return nil, err
	}
	return map[string]any{"recorded": scene.ID, "queuedJobId": queued}, nil
}

// afterScan handles a finished Scan reported by an open Stash page. Stash calls no
// hook for a Scan that finds no new or changed file, but edited scenes may wait for it.
func afterScan(conn *sql.Conn, connection *stash.Connection, source job) (any, error) {
	source.trigger = "scan"
	if source.id == "" || source.startTime == "" {
		return nil, errors.New("The finished Scan's job ID and start time are required.")
	}
	if used, err := triggerUsed(conn, "scan"); err != nil || !used {
		return map[string]any{"skipped": "no action runs after Scan"}, err
	}
	var err error
	if source.addTime, err = jobAddTime(connection, source); err != nil {
		return nil, err
	}
	if internal, err := internalScan(conn, source); err != nil || internal {
		return map[string]any{"skipped": "a scan started by a Dirty plugin"}, err
	}
	claimed, err := claimEdited(conn, source)
	if err != nil || !claimed {
		return map[string]any{"skipped": "no edited scenes, or already queued"}, err
	}
	queued, err := queueSource(conn, connection, source)
	if err != nil {
		return nil, err
	}
	return map[string]any{"queuedJobId": queued}, nil
}

func triggerUsed(conn *sql.Conn, trigger string) (bool, error) {
	actions, err := automatic(conn)
	return slices.ContainsFunc(actions, func(a action) bool { return a.trigger == trigger }), err
}

// ownUpdate recognizes the scene updates of Dirty plugin jobs, which need no second
// run: merged tags, the primary file and caption fields. Other edits saved while such
// a job runs still count.
func ownUpdate(running job, scene protocol.Hook) bool {
	own := []string{"id", "ids", "tag_ids", "primary_file_id", "custom_fields"}
	return strings.Contains(running.description, "Dirty") && len(scene.InputFields) > 0 &&
		!slices.ContainsFunc(scene.InputFields, func(field string) bool { return !slices.Contains(own, field) })
}

// queueSource queues the job for a claimed source.
func queueSource(conn *sql.Conn, connection *stash.Connection, source job) (string, error) {
	description := fmt.Sprintf(hookPrefix+"%s #%s", title(source.trigger), source.id)
	queued, err := queue(connection, description, map[string]any{"mode": "automation", "source": source.key()})
	if err != nil {
		// The next hook or page of the same job tries again.
		storage.Write(conn, func() error {
			_, err := conn.ExecContext(ctx(), "UPDATE dirty_tasks_automation SET queued=0 WHERE source=?", source.key())
			return err
		})
		return "", fmt.Errorf("DirtyTasks could not queue its job after %s #%s: %w", title(source.trigger), source.id, err)
	}
	return queued, nil
}

func ctx() context.Context { return context.Background() }

func title(trigger string) string { return strings.ToUpper(trigger[:1]) + trigger[1:] }

// record adds the scene and reports whether this call must queue the job.
func record(conn *sql.Conn, source job, scene int64) (claimed bool, err error) {
	err = storage.Write(conn, func() error {
		if claimed, err = claimSource(conn, source); err != nil {
			return err
		}
		_, err := conn.ExecContext(ctx(), "INSERT OR IGNORE INTO dirty_tasks_automation_scenes(source,scene_id) VALUES (?,?)", source.key(), scene)
		return err
	})
	return claimed, err
}

// recordEdit keeps an edited scene for the next Scan.
func recordEdit(conn *sql.Conn, scene int64) error {
	return storage.Write(conn, func() error {
		if _, err := conn.ExecContext(ctx(), automationTables); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx(), `INSERT OR IGNORE INTO dirty_tasks_automation(source,trigger,job_id,start_time,created,queued)
 VALUES (?,'scan','','',?,1)`, editedSource, seconds(now())); err != nil {
			return err
		}
		_, err := conn.ExecContext(ctx(), "INSERT OR IGNORE INTO dirty_tasks_automation_scenes(source,scene_id) VALUES (?,?)", editedSource, scene)
		return err
	})
}

// claimEdited claims the finished Scan when edited scenes wait for one.
func claimEdited(conn *sql.Conn, source job) (claimed bool, err error) {
	err = storage.Write(conn, func() error {
		if _, err := conn.ExecContext(ctx(), automationTables); err != nil {
			return err
		}
		var waiting bool
		if err := conn.QueryRowContext(ctx(), "SELECT EXISTS(SELECT 1 FROM dirty_tasks_automation_scenes WHERE source=?)", editedSource).
			Scan(&waiting); err != nil || !waiting {
			return err
		}
		claimed, err = claimSource(conn, source)
		return err
	})
	return claimed, err
}

// claimSource adds the source and reports whether its job is still to be queued. It runs in a write transaction.
func claimSource(conn *sql.Conn, source job) (bool, error) {
	if _, err := conn.ExecContext(ctx(), automationTables); err != nil {
		return false, err
	}
	if _, err := conn.ExecContext(ctx(), `INSERT OR IGNORE INTO dirty_tasks_automation(source,trigger,job_id,start_time,created)
 VALUES (?,?,?,?,?)`, source.key(), source.trigger, source.id, source.startTime, seconds(now())); err != nil {
		return false, err
	}
	result, err := conn.ExecContext(ctx(), "UPDATE dirty_tasks_automation SET queued=1 WHERE source=? AND queued=0", source.key())
	if err != nil {
		return false, err
	}
	affected, err := result.RowsAffected()
	if affected == 1 {
		_, err = conn.ExecContext(ctx(), "DELETE FROM dirty_tasks_automation WHERE created<? AND source NOT IN (?,?)",
			seconds(now().Add(-abandoned)), source.key(), editedSource)
	}
	return affected == 1, err
}

func internalScan(conn *sql.Conn, source job) (bool, error) {
	return storage.IsInternalScan(conn, source.id, source.addTime)
}

// take returns the recorded source and its scenes once, so only one run processes
// them. A Scan's job also takes the scenes edited since the last one.
func take(conn *sql.Conn, key string) (job, []int64, bool, error) {
	var source job
	var scenes []int64
	found := false
	err := storage.Write(conn, func() error {
		if _, err := conn.ExecContext(ctx(), automationTables); err != nil {
			return err
		}
		err := conn.QueryRowContext(ctx(), "SELECT trigger,job_id,start_time FROM dirty_tasks_automation WHERE source=? AND queued<2", key).
			Scan(&source.trigger, &source.id, &source.startTime)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		found = true
		edited := key
		if source.trigger == "scan" {
			edited = editedSource
		}
		scenes, err = storage.Query(conn, func(row storage.Row, id *int64) error { return row.Scan(id) },
			"SELECT DISTINCT scene_id FROM dirty_tasks_automation_scenes WHERE source IN (?,?) ORDER BY scene_id", key, edited)
		if err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx(), "DELETE FROM dirty_tasks_automation_scenes WHERE source IN (?,?)", key, edited); err != nil {
			return err
		}
		_, err = conn.ExecContext(ctx(), "UPDATE dirty_tasks_automation SET queued=2 WHERE source=?", key)
		return err
	})
	return source, scenes, found, err
}
