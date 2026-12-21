package captions

import (
	"errors"
	"fmt"
	"slices"
	"strconv"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

type indexWorker struct {
	service
	token  string
	counts indexCounts
	tool   func() (string, error)
	forced map[string]bool
}

func (s service) worker(token string) (indexStatus, error) {
	if token == "" {
		return s.status()
	}
	started, released := false, false
	state, err := s.change(func(state *indexState) error {
		if state.Token != token {
			return nil
		}
		if state.Cancel {
			state.Token, state.Expires, state.Status, state.Finished = "", 0, pointer("Cancelled"), pointer(nowSeconds())
			released = true
			return nil
		}
		if state.Status != nil && *state.Status == "Running" {
			return nil
		}
		state.Status, state.Started, state.Finished = pointer("Running"), pointer(nowSeconds()), nil
		started = true
		return nil
	})
	if err == nil && released {
		// A Refresh after Cancel but before this job started kept the old
		// lease; queue its replacement now. Schedule stays idle while paused.
		return s.schedule()
	}
	if err != nil || !started {
		return state.public(), err
	}
	w := indexWorker{service: s, token: token, tool: s.probeTool()}
	if err := w.run(); err != nil {
		status, stopErr := w.stop(err)
		if stopErr != nil || w.ctx.Err() != nil {
			return status, stopErr
		}
		// A Refresh arriving while the cancelled lease was still active
		// can only queue its replacement after that lease has been released.
		return s.schedule()
	}
	settings, err := s.settings()
	if err != nil {
		return indexStatus{}, err
	}
	if settings.enabled {
		return s.schedule()
	}
	return s.status()
}

// probeTool remembers only a found path, so a transient Stash error is
// retried for the next file instead of failing the rest of the run.
func (s service) probeTool() func() (string, error) {
	var ffprobe string
	return func() (string, error) {
		if ffprobe != "" {
			return ffprobe, nil
		}
		tools, err := s.tools()
		if err != nil {
			return "", err
		}
		if ffprobe = tools.FFprobe(); ffprobe == "" {
			return "", captionError("ffprobe is unavailable. Configure its path in Stash.")
		}
		return ffprobe, nil
	}
}

func (w *indexWorker) check() error {
	if err := w.ctx.Err(); err != nil {
		return err
	}
	state, err := w.state()
	if err == nil && !state.active(w.token) {
		return errInactive
	}
	return err
}

func (w *indexWorker) stop(cause error) (indexStatus, error) {
	state, err := w.change(func(state *indexState) error {
		if state.Token != w.token {
			return nil
		}
		cancelled := state.Cancel
		status := "Interrupted"
		if cancelled {
			status = "Cancelled"
		}
		if state.Scanning && !cancelled {
			state.Force = state.Force || state.ForceRun != nil && *state.ForceRun
		}
		state.Token, state.Expires, state.Status, state.Finished = "", 0, &status, pointer(nowSeconds())
		state.Full, state.Scanning = true, false
		return nil
	})
	if errors.Is(cause, errInactive) || w.ctx.Err() != nil {
		return state.public(), err
	}
	return state.public(), errors.Join(cause, err)
}

func (w *indexWorker) run() error {
	for {
		if err := w.check(); err != nil {
			return err
		}
		state, err := w.state()
		if err != nil {
			return err
		}
		if state.Full {
			if err := w.traverse(); err != nil {
				return err
			}
			continue
		}
		batch, err := w.pending()
		if err != nil {
			return err
		}
		if len(batch) > 0 {
			if err := w.processPending(batch, false); err != nil {
				return err
			}
			continue
		}
		finished := false
		if _, err := w.touch(w.token, func(s *indexState) {
			// A concurrent full scan request stays on this lease. A concurrent hook
			// either queues the next lease or is picked up by schedule after release.
			if !s.Full {
				s.Token, s.Expires, s.Status, s.Finished = "", 0, pointer("Finished"), pointer(nowSeconds())
				s.count(w.counts)
				finished = true
			}
		}); err != nil {
			return err
		}
		if finished {
			return nil
		}
	}
}

func (w *indexWorker) processPending(batch []pendingScene, force bool) error {
	for _, entry := range batch {
		if err := w.check(); err != nil {
			return err
		}
		sc, err := w.scene(entry.id)
		if err != nil {
			return err
		}
		if sc == nil {
			if err := w.delete(scenesNamespace, entry.id); err != nil {
				return err
			}
		} else if err := w.process(*sc, force); err != nil {
			return err
		}
		if err := w.acknowledge(entry); err != nil {
			return err
		}
	}
	return nil
}

func (w *indexWorker) traverse() error {
	var force bool
	if _, err := w.touch(w.token, func(state *indexState) {
		force = state.Force
		state.Full, state.Force, state.Scanning, state.ForceRun = false, false, true, &force
	}); err != nil {
		return err
	}
	w.forced = map[string]bool{}
	batch, err := w.pending()
	if err != nil {
		return err
	}
	if err := w.processPending(batch, force); err != nil {
		return err
	}
	var cursor int64
	for {
		if err := w.check(); err != nil {
			return err
		}
		scenes, total, err := w.page(cursor)
		if err != nil {
			return err
		}
		if cursor == 0 {
			if _, err := w.touch(w.token, func(state *indexState) { state.Total = &total }); err != nil {
				return err
			}
		}
		if len(scenes) == 0 {
			break
		}
		next, err := w.processPage(scenes, cursor, force)
		if err != nil {
			return err
		}
		if next <= cursor {
			return fmt.Errorf("Stash returned an out-of-order caption index page")
		}
		cursor = next
		if len(scenes) < 100 {
			break
		}
		if _, err := w.touch(w.token, func(state *indexState) { state.count(w.counts) }); err != nil {
			return err
		}
	}
	if err := w.check(); err != nil {
		return err
	}
	_, err = w.touch(w.token, func(state *indexState) {
		state.Scanning, state.LastFullScan = false, pointer(nowSeconds())
		state.count(w.counts)
	})
	return err
}

func (w *indexWorker) processPage(scenes []scene, cursor int64, force bool) (int64, error) {
	sceneIDs := make([]string, 0, len(scenes))
	var fileIDs []string
	for _, sc := range scenes {
		sceneIDs = append(sceneIDs, sc.ID)
		for _, f := range sc.Files {
			fileIDs = append(fileIDs, f.ID)
		}
	}
	pending, err := pageRecords(w.indexStore, pendingNamespace, sceneIDs, func(raw string) (string, error) { return raw, nil })
	if err != nil {
		return cursor, err
	}
	var knownFiles map[string]*fileRecord
	var knownScenes map[string]sceneRecord
	if !force {
		knownFiles, err = pageRecords(w.indexStore, filesNamespace, fileIDs, decodeRecord[*fileRecord])
		if err != nil {
			return cursor, err
		}
		knownScenes, err = pageRecords(w.indexStore, scenesNamespace, sceneIDs, decodeRecord[sceneRecord])
		if err != nil {
			return cursor, err
		}
	}
	for _, sc := range scenes {
		if err := w.check(); err != nil {
			return cursor, err
		}
		id, err := strconv.ParseInt(sc.ID, 10, 64)
		if err != nil {
			return cursor, err
		}
		cursor = max(cursor, id)
		revision, queued := pending[sc.ID]
		if !force && !queued {
			skip, err := w.unchanged(sc, knownFiles, knownScenes[sc.ID])
			if err != nil {
				return cursor, err
			}
			if skip {
				w.counts.Skipped++
				continue
			}
		}
		if err := w.process(sc, force); err != nil {
			return cursor, err
		}
		if queued {
			if err := w.acknowledge(pendingScene{sc.ID, revision}); err != nil {
				return cursor, err
			}
		}
		if w.counts.Checked%5 == 0 {
			batch, err := w.pending()
			if err != nil {
				return cursor, err
			}
			if err := w.processPending(batch, force); err != nil {
				return cursor, err
			}
		}
	}
	return cursor, nil
}

func (w *indexWorker) unchanged(sc scene, files map[string]*fileRecord, old sceneRecord) (bool, error) {
	if old.Status == "" || !slices.Equal(old.Files, sceneFiles(sc)) {
		return false, nil
	}
	records := make([]*fileRecord, 0, len(sc.Files))
	failed := false
	for _, f := range sc.Files {
		cached, err := w.cached(f, files[f.ID])
		if err != nil || cached == nil {
			return false, err
		}
		records = append(records, cached)
		failed = failed || cached.Failed
	}
	fields, _ := captionFields(records, failed)
	partial, remove := fieldChanges(fields, sc.Fields)
	return len(partial) == 0 && len(remove) == 0, nil
}

type inspectedFile struct {
	record *fileRecord
	disk   *diskFingerprint
	probed bool
}

func (w *indexWorker) inspect(f sceneFile, force bool) (inspectedFile, error) {
	if !force {
		previous, err := w.file(f.ID)
		if err != nil {
			return inspectedFile{}, err
		}
		cached, err := w.cached(f, previous)
		if err != nil {
			return inspectedFile{}, err
		}
		if cached != nil {
			return inspectedFile{record: cached}, nil
		}
	}
	before, err := fingerprint(f.Path)
	if err == nil {
		var tool string
		tool, err = w.tool()
		if err == nil {
			var streams []subtitleStream
			streams, err = probeSubtitles(w.ctx, tool, f.Path)
			if err == nil {
				after, statErr := fingerprint(f.Path)
				if statErr != nil || after != before {
					err = captionError("The scene file changed during caption detection.")
				} else {
					result := flags(streams)
					row := &fileRecord{StreamFlags: &result, Stash: f.identity(), Fingerprint: before.json()}
					return inspectedFile{record: row, disk: &before, probed: true}, w.storeInspected(f, row)
				}
			}
		}
	}
	if err := w.check(); err != nil {
		return inspectedFile{}, err
	}
	protocol.Log(w.log, 'e', fmt.Sprintf("DirtyCaptions index: file %s: %v", f.ID, err))
	failure, err := w.failure(f)
	return inspectedFile{record: failure}, err
}

func (w *indexWorker) storeInspected(f sceneFile, row *fileRecord) error {
	return storage.Write(w.conn, func() error {
		if err := w.ctx.Err(); err != nil {
			return err
		}
		state, err := w.state()
		if err != nil {
			return err
		}
		// A completed probe is reusable after a pause. A failed or
		// unfinished probe on a cancelled lease must not become a cache entry.
		if state.Token != w.token || state.Cancel && (row == nil || row.Failed) {
			return errInactive
		}
		return w.storeFile(f, row)
	})
}

func (w *indexWorker) failure(f sceneFile) (*fileRecord, error) {
	failed := &fileRecord{Stash: f.identity(), Failed: true, Location: location(f.Path)}
	if failed.Stash == nil {
		return failed, w.storeInspected(f, nil)
	}
	return failed, w.storeInspected(f, failed)
}

func (w *indexWorker) process(sc scene, force bool) error {
	records := make([]*fileRecord, 0, len(sc.Files))
	checks := make([]*diskFingerprint, 0, len(sc.Files))
	failed := false
	for _, f := range sc.Files {
		if err := w.check(); err != nil {
			return err
		}
		reprobe := force && !w.forced[f.ID]
		if reprobe {
			w.forced[f.ID] = true
		}
		result, err := w.inspect(f, reprobe)
		if err != nil {
			return err
		}
		records, checks = append(records, result.record), append(checks, result.disk)
		failed = failed || result.record.Failed
		if result.probed {
			w.counts.Probed++
		}
		if _, err := w.touch(w.token, func(*indexState) {}); err != nil {
			return err
		}
	}
	latest, err := w.scene(sc.ID)
	if err != nil {
		return err
	}
	if err := w.check(); err != nil {
		return err
	}
	if latest == nil {
		if err := w.delete(scenesNamespace, sc.ID); err != nil {
			return err
		}
		return w.account(true)
	}
	if !sameAttachments(sc.Files, latest.Files) {
		// A concurrent hook may be superseded only by a new pending revision.
		if err := w.enqueue(sc.ID); err != nil {
			return err
		}
		records = make([]*fileRecord, len(latest.Files))
		failed = false
	} else {
		for i, check := range checks {
			if check == nil {
				continue
			}
			f := sc.Files[i]
			if now, err := fingerprint(f.Path); err != nil || now != *check {
				records[i], err = w.failure(f)
				if err != nil {
					return err
				}
				failed = true
			}
		}
	}
	fields, complete := captionFields(records, failed)
	partial, remove := fieldChanges(fields, latest.Fields)
	if err := w.check(); err != nil {
		return err
	}
	if len(partial) > 0 || len(remove) > 0 {
		if err := w.update(sc.ID, partial, remove); err != nil {
			return err
		}
	}
	if err := storage.PutMetadata(w.conn, scenesNamespace, sc.ID, sceneRecord{Files: sceneFiles(*latest), Status: fields[statusField], Checked: nowSeconds()}); err != nil {
		return err
	}
	return w.account(complete)
}

func (w *indexWorker) account(complete bool) error {
	w.counts.Checked++
	if !complete {
		w.counts.Errors++
	}
	_, err := w.touch(w.token, func(state *indexState) { state.count(w.counts) })
	return err
}
