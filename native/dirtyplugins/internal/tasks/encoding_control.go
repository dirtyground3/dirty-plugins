package tasks

import (
	"cmp"
	"database/sql"
	"errors"
	"os"
	"slices"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const encodingPrefix = "DirtyTasks: encoding:"

// encodingStore reads and writes the records of one call.
type encodingStore struct {
	conn       *sql.Conn
	connection *stash.Connection
}

func (s encodingStore) run(id string) (*encodingRun, error) {
	run, err := loadRun(s.conn, id)
	if err == nil && run == nil {
		err = encodingError("This run no longer exists")
	}
	return run, err
}

// errNoPreview tells that a preview was cancelled, discarded, used by a run or replaced by a newer one.
const errNoPreview = encodingError("This preview was already used or replaced. Press Run… again.")

func (s encodingStore) preview(id string) (*encodingPreview, error) {
	preview := &encodingPreview{}
	revision, err := getRecord(s.conn, recordPreview, id, preview)
	if err == nil && revision < 0 {
		err = errNoPreview
	}
	preview.revision = revision
	return preview, err
}

// saveRun writes the journal, refusing it when another session changed the run.
func (s encodingStore) saveRun(run *encodingRun) error {
	return s.saveRunAnd(run, func() error { return nil })
}

// deletePreview forgets a preview and what was kept while it was calculated.
func (s encodingStore) deletePreview(id string) error {
	return deleteRecords(s.conn, id, recordPreview, recordProgress, recordCancel)
}

// tidy removes what earlier versions and stopped tasks left behind, reduces finished runs of earlier
// versions to their results and gives the space back. It waits for a time when no run holds the files.
func (s encodingStore) tidy() error {
	type oldRun struct{ id, updated string }
	var old []oldRun
	if err := storage.Write(s.conn, func() error {
		var current *reservation
		if err := storage.Metadata(s.conn, workNamespace, "active", &current); err != nil || current != nil {
			return err
		}
		var active activeEncoding // it may be paused
		if _, err := getRecord(s.conn, recordControl, "active", &active); err != nil {
			return err
		}
		if _, err := s.conn.ExecContext(ctx(), `DELETE FROM dirty_tasks_encoding_records WHERE kind IN ('preview', 'runSummary')
 OR kind IN (?, ?, ?, ?) AND id<>? AND id NOT IN (SELECT id FROM dirty_tasks_encoding_records WHERE kind=?)
 OR kind='trigger' OR kind=? AND id<>'active'`, // of the automatic encoding of earlier versions
			recordProgress, recordCancel, recordPause, recordFileActionProgress, active.ID, recordPreview, recordControl); err != nil {
			return err
		}
		var err error
		old, err = storage.Query(s.conn, func(row storage.Row, run *oldRun) error { return row.Scan(&run.id, &run.updated) },
			`SELECT id, updated_at FROM dirty_tasks_encoding_records run WHERE kind=? AND NOT EXISTS
 (SELECT 1 FROM dirty_tasks_encoding_records files WHERE files.kind=? AND files.id=run.id||':000000')`, recordRun, recordRunFiles)
		return err
	}); err != nil {
		return err
	}
	for _, listed := range old {
		run, err := s.run(listed.id)
		if err != nil {
			return err
		}
		if !terminal(run.Status) || len(run.Operations) == 0 {
			continue
		}
		if err := s.saveRunAnd(run, func() error { // the history is sorted by the last change
			_, err := s.conn.ExecContext(ctx(), "UPDATE dirty_tasks_encoding_records SET updated_at=? WHERE kind=? AND id=?", listed.updated, recordRun, run.ID)
			return err
		}); err != nil {
			return err
		}
	}
	return storage.Shrink(s.conn)
}

func (s encodingStore) savePreview(preview *encodingPreview) error {
	revision, err := putRecord(s.conn, recordPreview, preview.ID, preview, preview.revision)
	if err == nil {
		preview.revision = revision
	}
	return err
}

func (s encodingStore) request(kind, id string) error {
	_, err := putRecord(s.conn, kind, id, map[string]bool{"requested": true}, anyRevision)
	return err
}

// queue adds one encoding step to Stash's queue.
func (s encodingStore) queue(description string, args map[string]any) error {
	args["task"] = "encoding"
	_, err := queue(s.connection, encodingPrefix+" "+description, args)
	return err
}

// tasksActive tells whether an encoding task is queued or running in Stash.
func (s encodingStore) tasksActive() (bool, error) { return taskActive(s.connection, encodingPrefix) }

// saveRunAnd commits a journal change and what belongs to it together.
func (s encodingStore) saveRunAnd(run *encodingRun, update func() error) error {
	var stored func()
	err := storage.Write(s.conn, func() error {
		var err error
		if stored, err = writeRun(s.conn, run); err != nil {
			return err
		}
		return update()
	})
	if err == nil {
		stored()
	}
	return err
}

func (s encodingStore) saveReservedRun(run *encodingRun, owner string, resume bool) error {
	return s.saveRunAnd(run, func() error {
		if err := writeReservation(s.conn, reservation{"encoding", owner}); err != nil {
			return err
		}
		if resume {
			return deleteRecords(s.conn, run.ID, recordPause)
		}
		return nil
	})
}

func (s encodingStore) checkRunRevision(run *encodingRun) error {
	var revision int64
	err := s.conn.QueryRowContext(ctx(), "SELECT revision FROM dirty_tasks_encoding_records WHERE kind=? AND id=?",
		recordRun, run.ID).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) || err == nil && revision != run.revision {
		return errChangedElsewhere
	}
	return err
}

// publishing tells whether an operation's output is published and waits to be attached.
func publishing(op *encodingOperation) bool {
	return op.Status == "publishing" || op.Status == "reconciling" || op.Status == "attaching"
}

// saveOutcome ends a run whose workers have exited. Temporary outputs are
// removed first; a locked one keeps the run in recovery until it can go.
func (s encodingStore) saveOutcome(run *encodingRun, status, reason string, save func(*encodingRun) error) error {
	cancelled, err := requested(s.conn, recordCancel, run.ID)
	if err != nil {
		return err
	}
	if cancelled {
		status = runCancelled
	}
	if status == runPaused && run.PausedAt == 0 {
		run.PausedAt = seconds(now())
	}
	locked := 0
	for _, op := range run.Operations {
		unfinished := op.Status == "encoding" || op.Status == "validated"
		// A failed or skipped file can also have a locked partial output.
		// Keep its outcome and let successful neighbours finish attaching.
		if (unfinished || op.CleanupPending) && !op.discardOutputs() {
			locked++
			continue
		}
		if unfinished {
			op.Status = "ready"
		}
		if status == runCancelled && op.Status == "ready" {
			op.Status, op.Reason = runCancelled, cmp.Or(reason, "Cancelled; original retained")
		}
	}
	if locked > 0 {
		run.PendingStop = &pendingStop{status, reason}
		run.Error = "Could not remove temporary files (" + strconv.Itoa(locked) + "). Close any applications using them, " +
			"then choose Retry recovery to finish cleanup."
		_, err := run.transition(save, runRecovery)
		return err
	}
	run.PendingStop, run.Error = nil, ""
	if status == runFailed {
		run.Error = reason
	}
	_, err = run.transition(save, status)
	return err
}

// finishRun ends a run, releases its files and starts work that waited for them.
// A completed run whose repairs replace their originals keeps the files until those are deleted.
func (s encodingStore) finishRun(run *encodingRun, status, reason string) error {
	if slices.ContainsFunc(run.Operations, publishing) {
		return encodingError("Recover attachment before ending this run")
	}
	previous := run.Status
	var stored func()
	owner := reservation{"encoding", run.ID}
	err := storage.Write(s.conn, func() error {
		// Check before removing temporary files. Another tab may already
		// have resumed this run and reused those paths.
		if err := s.checkRunRevision(run); err != nil {
			return err
		}
		if previous != runPaused {
			if err := writeReservation(s.conn, owner); err != nil {
				return err
			}
		}
		if err := s.saveOutcome(run, status, reason, func(run *encodingRun) error {
			if run.Status == runCompleted && slices.ContainsFunc(run.Operations, func(op *encodingOperation) bool {
				return op.Status == "completed" && op.replacesOriginal()
			}) {
				run.FileAction = &fileAction{ID: newOwner(), Mode: "replaceOriginals", Status: "queued", Reasons: [][]any{}}
			}
			var err error
			stored, err = writeRun(s.conn, run)
			return err
		}); err != nil {
			return err
		}
		if err := deleteRecords(s.conn, run.ID, recordPause, recordProgress); err != nil {
			return err
		}
		if terminal(run.Status) {
			if err := deleteRecords(s.conn, run.ID, recordCancel); err != nil {
				return err
			}
		}
		if err := deleteReservation(s.conn, owner); err != nil || run.FileAction == nil {
			return err
		}
		return writeReservation(s.conn, reservation{"encoding", run.ID + ":" + run.FileAction.ID})
	})
	if err != nil {
		run.Status, run.FileAction = previous, nil
		return err
	}
	stored()
	if run.FileAction != nil {
		return s.queueFileTask(run)
	}
	return queuePending(s.conn, s.connection)
}

// parkStranded pauses a queued or running run that no Stash task runs, for
// example after a restart, so it stops holding the files. A run with a
// published output waiting to be attached keeps them until it is recovered.
func (s encodingStore) parkStranded(run *encodingRun) (bool, error) {
	if run.Status != runQueued && run.Status != runRunning || slices.ContainsFunc(run.Operations, publishing) {
		return false, nil
	}
	if active, err := s.tasksActive(); err != nil || active {
		return false, err
	}
	return true, s.finishRun(run, runPaused, "")
}

// releaseStranded frees the file reservation of an encoding run that no Stash
// task runs and returns that run. File actions keep their explicit recovery.
func (s encodingStore) releaseStranded() (*encodingRun, error) {
	var current *reservation
	if err := storage.Metadata(s.conn, workNamespace, "active", &current); err != nil || current == nil ||
		current.Kind != "encoding" || strings.Contains(current.Owner, ":") {
		return nil, err
	}
	run, err := s.run(current.Owner)
	if err != nil {
		return nil, nil
	}
	parked, err := s.parkStranded(run)
	if err != nil || !parked {
		return nil, err
	}
	return run, nil
}

func (s encodingStore) cancelRun(id string) (any, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	if terminal(run.Status) {
		return map[string]bool{"requested": false}, nil
	}
	if err := s.request(recordCancel, id); err != nil {
		return nil, err
	}
	// Without a Stash task nothing would see the request, so stop a stranded run here.
	if parked, err := s.parkStranded(run); err != nil || parked {
		return map[string]bool{"requested": true}, err
	}
	switch run.Status {
	case runPaused:
		err = s.finishRun(run, runCancelled, "")
	case runRecovery:
		var active bool
		if active, err = s.tasksActive(); err != nil || active {
			break
		}
		var op *encodingOperation
		if i := slices.IndexFunc(run.Operations, publishing); i >= 0 {
			op = run.Operations[i]
		}
		published := false
		if op != nil {
			if info, statErr := os.Stat(op.Destination); statErr == nil && info.Mode().IsRegular() {
				hash, hashErr := hashFile(op.Destination, nil)
				published = hashErr == nil && hash == op.OutputHash
			}
		}
		if run.PendingStop != nil || published {
			err = s.recover(run)
			break
		}
		if op != nil {
			// Publication failed or the destination belongs to someone else.
			// Only the journaled temporary file may be discarded.
			op.Status = "encoding"
		}
		err = s.finishRun(run, runCancelled, "")
	}
	// Published files are retained and attachment finishes before stopping.
	return map[string]bool{"requested": true}, err
}

func (s encodingStore) pauseRun(id string) (any, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	if terminal(run.Status) || run.Status == runPaused {
		return map[string]bool{"requested": false}, nil
	}
	if run.Status == runRecovery {
		return nil, encodingError("Retry recovery or cancel the run before pausing it")
	}
	// The encoder stops at its next check; a published file finishes attaching first.
	if err := s.request(recordPause, id); err != nil {
		return nil, err
	}
	// Without a Stash task nothing would see the request, so a stranded run pauses
	// now and organization that waited for the files starts.
	_, err = s.parkStranded(run)
	return map[string]bool{"requested": true}, err
}

func (s encodingStore) resumeRun(id string) (any, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	if run.Status != runPaused {
		return nil, encodingError("This run is not paused")
	}
	if err := s.resumePausedRun(run); err != nil {
		return nil, err
	}
	return map[string]string{"id": run.ID}, nil
}

func (s encodingStore) resumePausedRun(run *encodingRun) error {
	if run.PausedAt != 0 && run.Started != 0 {
		run.PausedSeconds += max(0, seconds(now())-run.PausedAt)
	}
	run.PausedAt = 0
	if _, err := run.transition(func(run *encodingRun) error {
		return s.saveReservedRun(run, run.ID, true)
	}, runQueued); err != nil {
		return err
	}
	return s.queue("resume", map[string]any{"mode": "worker", "id": run.ID})
}

// recover continues an interrupted run once no encoding task is active: a
// published output is scanned and attached again, unfinished outputs are
// discarded, and the run is queued.
func (s encodingStore) recover(run *encodingRun) error {
	if terminal(run.Status) {
		return encodingError("This run does not need recovery")
	}
	if active, err := s.tasksActive(); err != nil || active {
		if err == nil {
			err = encodingError("Encoding tasks are still queued or running")
		}
		return err
	}
	if run.PendingStop != nil {
		return s.finishRun(run, run.PendingStop.Status, run.PendingStop.Reason)
	}
	if run.Status == runPaused {
		return s.resumePausedRun(run)
	}
	if err := storage.Write(s.conn, func() error {
		if err := s.checkRunRevision(run); err != nil {
			return err
		}
		return writeReservation(s.conn, reservation{"encoding", run.ID})
	}); err != nil {
		return err
	}
	run.Error = ""
	// A pending publication always takes precedence over prepared neighbours.
	if i := slices.IndexFunc(run.Operations, publishing); i >= 0 {
		op := run.Operations[i]
		if err := checkEncodingPath(op.Destination); err != nil {
			return err
		}
		if info, err := os.Stat(op.Destination); err == nil {
			if !info.Mode().IsRegular() {
				return encodingError("Destination is occupied by another file; it has been retained")
			}
			hash, err := hashFile(op.Destination, nil)
			if err != nil {
				return err
			}
			if hash != op.OutputHash {
				return encodingError("Destination is occupied by another file; it has been retained")
			}
			if !op.discardOutputs() {
				return encodingError("Temporary output is in use. Close the application using it and retry attachment.")
			}
			op.Status = "reconciling"
			if _, err := run.transition(s.saveRun, runReconciling); err != nil {
				return err
			}
			if err := s.scan(op.Destination); err != nil {
				return err
			}
			return s.queue("retry attachment", map[string]any{"mode": "finalize", "id": run.ID})
		} else if !errors.Is(err, os.ErrNotExist) {
			return encodingError("Could not check the encoded output. Retry recovery after checking the destination.")
		}
		// Publication left no destination. Treat its temporary output as interrupted.
		op.Status = "encoding"
	}
	for _, op := range run.Operations {
		if op.Status != "encoding" {
			continue
		}
		if !op.discardOutputs() {
			// No publication is pending. Release the files while the user closes
			// the application holding the interrupted output.
			return s.finishRun(run, runPaused, "")
		}
		op.Status = "ready"
	}
	if _, err := run.transition(s.saveRun, runQueued); err != nil {
		return err
	}
	return s.queue("resume", map[string]any{"mode": "worker", "id": run.ID})
}

// scan asks Stash to index one published output and marks the Scan as the
// plugin's own, so Scan automation ignores it.
func (s encodingStore) scan(path string) error {
	var data struct {
		MetadataScan string `json:"metadataScan"`
	}
	err := call(s.connection, "mutation($input:ScanMetadataInput!){metadataScan(input:$input)}", map[string]any{"input": map[string]any{
		"paths": []string{path}, "rescan": true, "scanGenerateCovers": false, "scanGeneratePreviews": false,
		"scanGenerateImagePreviews": false, "scanGenerateSprites": false, "scanGeneratePhashes": false}}, &data)
	if err != nil {
		return err
	}
	if data.MetadataScan == "" {
		return encodingError("Stash did not return a Scan job ID")
	}
	return storage.RegisterInternalScan(s.conn, data.MetadataScan, now())
}

// readEncodingSettings is the encoding section as previews and runs snapshot
// it: each rule carries its profile's recipe.
func readEncodingSettings(conn *sql.Conn) (encodingSection, error) {
	raw, err := storedSection(conn, "encoding")
	if err != nil {
		return encodingSection{}, err
	}
	stored, err := decodeEncoding(raw)
	if err == nil {
		err = stored.check()
	}
	if err != nil {
		return encodingSection{}, err
	}
	return stored.resolve()
}

func readEncodingRules(conn *sql.Conn) ([]encodingRule, error) {
	settings, err := readEncodingSettings(conn)
	return settings.Rules, err
}
