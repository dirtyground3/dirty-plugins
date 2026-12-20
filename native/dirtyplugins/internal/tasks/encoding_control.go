package tasks

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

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
	run := &encodingRun{}
	revision, err := getRecord(s.conn, recordRun, id, run)
	if err == nil && revision < 0 {
		err = encodingError("Record not found")
	}
	run.revision = revision
	return run, err
}

func (s encodingStore) preview(id string) (*encodingPreview, error) {
	preview := &encodingPreview{}
	revision, err := getRecord(s.conn, recordPreview, id, preview)
	if err == nil && revision < 0 {
		err = encodingError("Record not found")
	}
	preview.revision = revision
	return preview, err
}

// saveRun writes the journal, refusing it when another session changed the run.
func (s encodingStore) saveRun(run *encodingRun) error {
	revision, err := putRecord(s.conn, recordRun, run.ID, run, run.revision)
	if err == nil {
		run.revision = revision
	}
	return err
}

func (s encodingStore) savePreview(preview *encodingPreview) error {
	revision, err := putRecord(s.conn, recordPreview, preview.ID, preview, preview.revision)
	if err == nil {
		preview.revision = revision
	}
	return err
}

func (s encodingStore) request(kind, id string, value bool) error {
	_, err := putRecord(s.conn, kind, id, map[string]bool{"requested": value}, anyRevision)
	return err
}

// queue adds one encoding step to Stash's queue.
func (s encodingStore) queue(description string, args map[string]any) error {
	args["task"] = "encoding"
	_, err := queue(s.connection, encodingPrefix+" "+description, args)
	return err
}

// tasksActive tells whether an encoding task is queued or running in Stash.
// Stash prefixes task descriptions, for example "Running plugin task: ...".
func (s encodingStore) tasksActive() (bool, error) {
	var raw map[string]json.RawMessage
	if err := call(s.connection, "{jobQueue{id description status}}", nil, &raw); err != nil {
		return false, err
	}
	var jobs []struct {
		Status      string `json:"status"`
		Description string `json:"description"`
	}
	queued, present := raw["jobQueue"]
	if !present || json.Unmarshal(queued, &jobs) != nil {
		return false, encodingError("Could not check the encoding task status. Try again.")
	}
	return slices.ContainsFunc(jobs, func(job struct {
		Status      string `json:"status"`
		Description string `json:"description"`
	}) bool {
		return !slices.Contains([]string{"FINISHED", "FAILED", "CANCELLED"}, job.Status) && strings.Contains(job.Description, encodingPrefix)
	}), nil
}

// saveRunAnd commits a journal change and its reservation update together.
func (s encodingStore) saveRunAnd(run *encodingRun, update func() error) error {
	var revision int64
	err := storage.Write(s.conn, func() error {
		var err error
		revision, err = writeRecord(s.conn, recordRun, run.ID, run, run.revision)
		if err != nil {
			return err
		}
		return update()
	})
	if err == nil {
		run.revision = revision
	}
	return err
}

func (s encodingStore) saveReservedRun(run *encodingRun, owner string, resume bool) error {
	return s.saveRunAnd(run, func() error {
		if err := writeReservation(s.conn, reservation{"encoding", owner}); err != nil {
			return err
		}
		if resume {
			_, err := writeRecord(s.conn, recordPause, run.ID, map[string]bool{"requested": false}, anyRevision)
			return err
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

func (s encodingStore) queueReleasedFiles(encoding bool) error {
	err := queuePending(s.conn, s.connection)
	if encoding {
		return errors.Join(err, s.queueWaitingAutomatic())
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
func (s encodingStore) finishRun(run *encodingRun, status, reason string) error {
	if slices.ContainsFunc(run.Operations, publishing) {
		return encodingError("Recover attachment before ending this run")
	}
	previous := run.Status
	var revision int64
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
			var err error
			revision, err = writeRecord(s.conn, recordRun, run.ID, run, run.revision)
			return err
		}); err != nil {
			return err
		}
		if _, err := writeRecord(s.conn, recordPause, run.ID, map[string]bool{"requested": false}, anyRevision); err != nil {
			return err
		}
		return deleteReservation(s.conn, owner)
	})
	if err != nil {
		run.Status = previous
		return err
	}
	run.revision = revision
	return s.queueReleasedFiles(terminal(run.Status))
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
	if _, err := putRecord(s.conn, recordCancel, id, map[string]bool{"requested": true}, anyRevision); err != nil {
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
	if err := s.request(recordPause, id, true); err != nil {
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
			job, err := s.scan(op.Destination)
			if err != nil {
				return err
			}
			op.ScanJob = job
			if err := s.saveRun(run); err != nil {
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
func (s encodingStore) scan(path string) (string, error) {
	var data struct {
		MetadataScan string `json:"metadataScan"`
	}
	err := call(s.connection, "mutation($input:ScanMetadataInput!){metadataScan(input:$input)}", map[string]any{"input": map[string]any{
		"paths": []string{path}, "rescan": true, "scanGenerateCovers": false, "scanGeneratePreviews": false,
		"scanGenerateImagePreviews": false, "scanGenerateSprites": false, "scanGeneratePhashes": false}}, &data)
	if err != nil {
		return "", err
	}
	if data.MetadataScan == "" {
		return "", encodingError("Stash did not return a Scan job ID")
	}
	_, err = s.conn.ExecContext(ctx(), `INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)
 ON CONFLICT(namespace,key) DO UPDATE SET value=excluded.value`, internalScans, data.MetadataScan,
		strconv.FormatFloat(float64(time.Now().UnixNano())/1e9, 'f', -1, 64))
	return data.MetadataScan, err
}

// pendingAutomatic is an automatic evaluation that waited for the files.
type pendingAutomatic struct {
	Trigger           *string  `json:"trigger"`
	AutomationTrigger string   `json:"automationTrigger,omitempty"`
	RuleIDs           []string `json:"ruleIds,omitempty"`
	Scenes            []int64  `json:"scenes,omitzero"`
}

// queueWaitingAutomatic queues the automatic evaluations that waited for a run to finish.
func (s encodingStore) queueWaitingAutomatic() error {
	var rules []encodingRule
	loaded := false
	for _, key := range []string{"pending", "pending:scan", "pending:identify", "pending:schedule"} {
		var waiting pendingAutomatic
		revision, err := getRecord(s.conn, recordControl, key, &waiting)
		if err != nil {
			return err
		}
		if revision < 0 || waiting.Trigger == nil || *waiting.Trigger == "" {
			continue
		}
		if !loaded {
			rules, err = readEncodingRules(s.conn)
			if err != nil {
				return err
			}
			loaded = true
		}
		kind := cmp.Or(waiting.AutomationTrigger, "scan")
		if len(automaticRules(rules, kind, waiting.RuleIDs)) > 0 {
			args := map[string]any{"mode": "pendingAutomatic", "trigger": *waiting.Trigger, "automationTrigger": kind}
			if kind == "schedule" {
				args["ruleIds"] = waiting.RuleIDs
			} else {
				args["scenes"] = waiting.Scenes
			}
			if err := s.queue("pending automatic evaluation", args); err != nil {
				return err
			}
		}
		// A trigger that arrived during the queue call stays pending. Continue
		// with the other triggers instead of failing the completed task.
		if _, err := putRecord(s.conn, recordControl, key, pendingAutomatic{}, revision); err != nil && !errors.Is(err, errChangedElsewhere) {
			return err
		}
	}
	return nil
}

// automaticRules are the enabled rules of an automatic trigger; a schedule names
// the rules whose slot is due.
func automaticRules(rules []encodingRule, kind string, ruleIDs []string) []encodingRule {
	var result []encodingRule
	for _, rule := range rules {
		if rule.Enabled && rule.Trigger == kind && (kind != "schedule" || slices.Contains(ruleIDs, rule.ID)) {
			result = append(result, rule)
		}
	}
	return result
}

// readEncodingSettings is the encoding section as previews and runs snapshot
// it: each rule carries the trigger execution assigns it.
func readEncodingSettings(conn *sql.Conn) (encodingSettingsValue, error) {
	var settings encodingSettingsValue
	stored, err := readSection(conn, "encoding")
	if err != nil {
		return settings, err
	}
	execution, err := readSection(conn, "execution")
	if err != nil {
		return settings, err
	}
	projected, err := projectEncoding(stored, execution)
	if err != nil {
		return settings, err
	}
	validated, err := encodingSettings(projected)
	if err != nil {
		return settings, err
	}
	err = decodeArgument(map[string]any{"schemaVersion": 1, "rules": projected["rules"],
		"automationPaused": projected["automationPaused"], "performance": validated["performance"]}, &settings)
	return settings, err
}

func readEncodingRules(conn *sql.Conn) ([]encodingRule, error) {
	settings, err := readEncodingSettings(conn)
	return settings.Rules, err
}
