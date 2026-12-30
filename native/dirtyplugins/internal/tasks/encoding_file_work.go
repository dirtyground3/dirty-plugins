package tasks

import (
	"cmp"
	"errors"
	"io"
	"slices"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// deletes tells whether the action deletes original files: all of the run's, or
// only those of repairs that replace them.
func (a *fileAction) deletes() bool { return a.Mode != "makePrimary" }

func (s encodingStore) queueFileAction(id, mode string, confirmed, retry bool) (*recordView, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	if !terminal(run.Status) {
		return nil, encodingError("Finish or cancel this run before managing its files")
	}
	if mode == "deleteOriginals" && !confirmed {
		return nil, encodingError("Confirm deletion of this run's original files first")
	}
	previous := run.FileAction
	interrupted := previous != nil && (previous.Status == "queued" || previous.Status == "running")
	if mode == "replaceOriginals" && !interrupted {
		return nil, encodingError("This run has no interrupted file action")
	}
	recoverOwner := ""
	if previous != nil {
		active, err := s.tasksActive()
		if err != nil {
			return nil, err
		}
		if interrupted && (!retry || active) {
			return nil, encodingError("This run's file action is still active; recover it only if its Stash task has stopped")
		}
		if !active {
			recoverOwner = run.ID + ":" + previous.ID
		}
	}
	ids, _ := actionGroups(run)
	if len(ids) == 0 {
		return nil, encodingError("This run has no completed encoded files")
	}
	if !interrupted {
		available, err := s.availableActions(run)
		if err != nil {
			return nil, err
		}
		if (mode == "makePrimary" && !available.MakePrimary) || (mode == "deleteOriginals" && !available.DeleteOriginals) {
			return nil, encodingError("No eligible files remain for this action")
		}
	}
	action := &fileAction{ID: newOwner(), Mode: mode, Status: "queued", Reasons: [][]any{}}
	run.FileAction = action
	owner := run.ID + ":" + action.ID
	var stored func()
	err = storage.Write(s.conn, func() error {
		var current *reservation
		if err := storage.Metadata(s.conn, workNamespace, "active", &current); err != nil {
			return err
		}
		if current != nil && (recoverOwner == "" || *current != (reservation{"encoding", recoverOwner})) {
			return errFileTaskActive
		}
		if stored, err = writeRun(s.conn, run); err != nil {
			return err
		}
		return storage.PutMetadata(s.conn, workNamespace, "active", reservation{"encoding", owner})
	})
	if err != nil {
		return nil, err
	}
	stored()
	if err := s.queueFileTask(run); err != nil {
		return nil, err
	}
	return runView(s.conn, run, 1)
}

// queueFileTask queues the run's saved file action, which already holds the files.
func (s encodingStore) queueFileTask(run *encodingRun) error {
	action := run.FileAction
	label := map[string]string{"makePrimary": "make new files primary", "deleteOriginals": "delete old files",
		"replaceOriginals": "replace repaired originals"}[action.Mode]
	err := s.queue(label, map[string]any{"mode": "runFileAction", "id": run.ID, "actionId": action.ID})
	if err != nil {
		return errors.Join(err, s.finishFileAction(run, run.ID+":"+action.ID, "failed"))
	}
	return nil
}

func (s encodingStore) actionScene(id string) (encodingScene, error) {
	scene, err := s.sceneFiles(id)
	if err != nil {
		return encodingScene{}, err
	}
	if scene == nil || len(scene.Files) == 0 {
		return encodingScene{}, encodingError("Scene no longer exists or has no files")
	}
	return *scene, nil
}

func (s encodingStore) setPrimary(sceneID, fileID string) error {
	var data struct {
		SceneUpdate struct {
			Files []struct{ ID string }
		}
	}
	err := call(s.connection, "mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){files{id}}}",
		map[string]any{"input": map[string]string{"id": sceneID, "primary_file_id": fileID}}, &data)
	if err == nil && (len(data.SceneUpdate.Files) == 0 || data.SceneUpdate.Files[0].ID != fileID) {
		return encodingError("Stash did not make the encoded file primary")
	}
	return err
}

func (s encodingStore) runFileAction(id, actionID string, log io.Writer) (*recordView, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	if run.FileAction == nil || run.FileAction.ID != actionID || run.FileAction.Status != "queued" {
		return runView(s.conn, run, 1)
	}
	owner := run.ID + ":" + actionID
	action := run.FileAction
	action.Status = "running"
	if err := s.saveReservedRun(run, owner, false); err != nil {
		return nil, err
	}
	if err := s.applyFileAction(run, log); err != nil {
		return nil, errors.Join(err, s.finishFileAction(run, owner, "failed"))
	}
	if err := s.finishFileAction(run, owner, "completed"); err != nil {
		return nil, err
	}
	if action.deletes() {
		reportProgress(log, 1)
	}
	return runView(s.conn, run, 1)
}

func (s encodingStore) finishFileAction(run *encodingRun, owner, status string) error {
	run.FileAction.Status = status
	if err := s.saveRunAnd(run, func() error {
		if err := deleteRecords(s.conn, run.ID, recordFileActionProgress); err != nil {
			return err
		}
		return deleteReservation(s.conn, reservation{"encoding", owner})
	}); err != nil {
		return err
	}
	return queuePending(s.conn, s.connection)
}

func (s encodingStore) applyFileAction(run *encodingRun, log io.Writer) error {
	action := run.FileAction
	ids, groups := actionGroups(run)
	reasons := map[string]int{}
	note := func(err error, failure string) {
		var skipped encodingError
		switch {
		case err == nil:
			action.Changed++
		case errors.As(err, &skipped):
			action.Skipped++
			reasons[skipped.Error()]++
		default:
			action.Failed++
			reasons[failure]++
		}
	}
	keeps := func(op *encodingOperation) bool { return action.Mode == "replaceOriginals" && !op.replacesOriginal() }
	total := 0
	for _, list := range groups {
		for _, op := range list {
			if !keeps(op) {
				total++
			}
		}
	}
	for _, id := range ids {
		operations := groups[id]
		if action.deletes() {
			for _, op := range operations {
				if keeps(op) {
					continue
				}
				progress := func(stage string, fraction *float64, within float64) error {
					return s.reportDeletion(run, total, stage, fraction, within, log)
				}
				note(s.deleteOriginal(op, outputIDs(operations), progress), "Could not delete an original; check Stash and retry")
			}
		} else {
			scene, err := s.actionScene(id)
			if err == nil {
				replacement := primaryCandidate(scene, operations)
				if replacement == nil {
					err = encodingError("No new file needs to become primary or its replacement is unavailable")
				} else {
					err = s.setPrimary(id, replacement.ID)
				}
			}
			note(err, "Could not update a scene; check Stash and retry")
		}
		action.Reasons = make([][]any, 0, len(reasons))
		for reason, count := range reasons {
			action.Reasons = append(action.Reasons, []any{reason, count})
		}
		slices.SortFunc(action.Reasons, func(a, b []any) int {
			return cmp.Or(cmp.Compare(b[1].(int), a[1].(int)), cmp.Compare(a[0].(string), b[0].(string)))
		})
		if err := s.saveRun(run); err != nil {
			return err
		}
	}
	return nil
}

type deletionProgress func(stage string, fraction *float64, withinFile float64) error

func (s encodingStore) reportDeletion(run *encodingRun, total int, stage string, fraction *float64, within float64, log io.Writer) error {
	action := run.FileAction
	processed := action.Changed + action.Skipped + action.Failed
	detail := map[string]any{"current": processed + 1, "total": total, "stage": stage, "progress": fraction}
	_, err := putRecord(s.conn, recordFileActionProgress, run.ID, map[string]any{"actionId": action.ID, "detail": detail}, anyRevision)
	if err == nil {
		reportProgress(log, (float64(processed)+within)/float64(total))
	}
	return err
}

func (s encodingStore) deleteOriginal(op *encodingOperation, outputIDs []string, progress deletionProgress) error {
	if err := progress("Checking scene files", nil, 0); err != nil {
		return err
	}
	scene, err := s.actionScene(op.SceneID)
	if err != nil {
		return err
	}
	source, err := originalFile(scene, op, outputIDs)
	if err != nil {
		return err
	}
	verify := func(path, stage string, offset float64) (string, error) {
		var last time.Time
		return hashFile(path, func(fraction float64) error {
			if time.Since(last) >= progressEvery || fraction >= 1 {
				last = time.Now()
				return progress(stage, &fraction, offset+0.45*fraction)
			}
			return nil
		})
	}
	var checkedOutput sourceIdentity
	replacement, err := encodedFile(scene, op, func(path string) (string, error) {
		var err error
		checkedOutput, err = identifyFile(path)
		if err != nil {
			return "", err
		}
		return verify(path, "Checking encoded replacement", 0)
	})
	if err != nil {
		return err
	}
	checkedSource, err := identifyFile(source.Path)
	if err != nil {
		return encodingError("Original could not be read; retained")
	}
	hash, err := verify(source.Path, "Checking original file", 0.45)
	if err != nil {
		return encodingError("Original could not be read; retained")
	}
	if checkedSource.Size != op.Identity.Size || hash != op.SourceHash {
		op.InvalidSourceIdentity = &checkedSource
		return encodingError("Original is missing or changed; retained")
	}
	if err := progress("Finishing deletion in Stash", nil, 0.9); err != nil {
		return err
	}
	shared, err := s.hasSharedFiles(scene.ID, scene.fileIDs())
	if err != nil {
		return err
	}
	if shared {
		return encodingError("Scene has shared files; originals retained")
	}
	if scene.Files[0].ID == source.ID {
		if err := s.setPrimary(scene.ID, replacement.ID); err != nil {
			return err
		}
	}
	current, err := s.actionScene(scene.ID)
	if err != nil {
		return err
	}
	for _, expected := range []*encodingFile{source, replacement} {
		if file := current.file(expected.ID); file == nil || file.Path != expected.Path {
			return encodingError("Scene files changed since preview")
		}
	}
	if identity, err := identifyFile(source.Path); err != nil || identity != checkedSource {
		return encodingError("Original is missing or changed; retained")
	}
	if identity, err := identifyFile(replacement.Path); err != nil || identity != checkedOutput {
		return encodingError("Encoded replacement is missing or changed")
	}
	var data struct{ DeleteFiles bool }
	err = call(s.connection, "mutation($ids:[ID!]!){deleteFiles(ids:$ids)}", map[string]any{"ids": []string{source.ID}}, &data)
	if err == nil && !data.DeleteFiles {
		return encodingError("Stash did not delete the original file")
	}
	return err
}
