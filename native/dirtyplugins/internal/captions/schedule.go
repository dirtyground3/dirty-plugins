package captions

import (
	"crypto/rand"
	"encoding/json"
	"slices"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func (s service) recover() error {
	state, err := s.state()
	if err != nil || state.Token == "" || state.JobID == nil || nowSeconds()-state.Queued < 30 {
		return err
	}
	found, err := s.hasJob(*state.JobID)
	if err != nil || found {
		return err
	}
	_, err = s.change(func(current *indexState) error {
		if current.Token == state.Token {
			current.Token, current.Expires, current.Status = "", 0, pointer("Interrupted")
			current.Full = true
			current.Force = current.Force || current.ForceRun != nil && *current.ForceRun
		}
		return nil
	})
	return err
}

func (s service) schedule() (indexStatus, error) {
	token := rand.Text()
	state, err := s.change(func(snap *indexState) error {
		now := nowSeconds()
		if snap.Paused || snap.Token != "" && snap.Expires > now {
			return nil
		}
		if snap.Scanning {
			snap.Full = true
			snap.Force = snap.Force || snap.ForceRun != nil && *snap.ForceRun
		}
		if !snap.Full {
			pending, err := s.hasPending()
			if err != nil || !pending {
				return err
			}
		}
		snap.Token, snap.Expires, snap.Status = token, now+leaseSeconds, pointer("Queued")
		snap.Cancel, snap.Scanning, snap.Queued, snap.JobID, snap.Total, snap.ForceRun = false, false, now, nil, nil, pointer(false)
		snap.count(indexCounts{})
		return nil
	})
	if err != nil || state.Token != token {
		return state.public(), err
	}
	id, queueErr := s.queue(token)
	state, err = s.change(func(snap *indexState) error {
		if snap.Token != token {
			return nil
		}
		if queueErr != nil {
			snap.Token, snap.Expires, snap.Status = "", 0, pointer("Interrupted")
		} else {
			snap.JobID = &id
		}
		return nil
	})
	if queueErr != nil {
		return state.public(), queueErr
	}
	return state.public(), err
}

func (s service) refresh(force bool) (indexStatus, error) {
	if err := s.recover(); err != nil {
		return indexStatus{}, err
	}
	if _, err := s.change(func(state *indexState) error {
		state.Full, state.Paused, state.Force = true, false, force || state.Force
		return nil
	}); err != nil {
		return indexStatus{}, err
	}
	return s.schedule()
}

func (s service) bootstrap() (indexStatus, error) {
	settings, err := s.settings()
	if err != nil {
		return indexStatus{}, err
	}
	if !settings.enabled {
		return s.status()
	}
	if err := s.recover(); err != nil {
		return indexStatus{}, err
	}
	state, err := s.change(func(snap *indexState) error {
		if !snap.Paused && snap.LastFullScan == nil && !snap.Scanning {
			snap.Full = true
		}
		return nil
	})
	if err != nil || state.Paused {
		return state.public(), err
	}
	return s.schedule()
}

func (s service) skipScan(reason string) (indexStatus, error) {
	status, err := s.status()
	status.Skipped = reason
	return status, err
}

func (s service) afterScan(args map[string]any) (indexStatus, error) {
	settings, err := s.settings()
	if err != nil {
		return indexStatus{}, err
	}
	if !settings.enabled || !settings.afterScan {
		return s.skipScan("disabled")
	}
	jobID := protocol.Text(args["jobId"])
	start, _ := args["startTime"].(string)
	if !digits(jobID) || start == "" {
		return indexStatus{}, captionError("The completed Scan's job ID and start time are required.")
	}
	internal, err := storage.IsInternalScan(s.conn, jobID, start)
	if err != nil {
		return indexStatus{}, err
	}
	if internal {
		return s.skipScan("internal")
	}
	if err := s.recover(); err != nil {
		return indexStatus{}, err
	}
	if _, err := s.change(func(snap *indexState) error {
		if snap.Paused {
			return nil
		}
		if slices.ContainsFunc(snap.HandledScans, func(key string) bool {
			var pair [2]string
			return json.Unmarshal([]byte(key), &pair) == nil && pair == [2]string{jobID, start}
		}) {
			return nil
		}
		snap.HandledScans = append(snap.HandledScans, scanKey(jobID, start))
		snap.HandledScans = snap.HandledScans[max(0, len(snap.HandledScans)-50):]
		snap.Full = true
		return nil
	}); err != nil {
		return indexStatus{}, err
	}
	// A replay can retry a failed queue request, without requesting another scan.
	return s.schedule()
}

// scanKey writes the same text as the Python key, json.dumps([jobID, start]).
func scanKey(jobID, start string) string {
	id, _ := json.Marshal(jobID)
	at, _ := json.Marshal(start)
	return "[" + string(id) + ", " + string(at) + "]"
}

var metadataOnlyFields = []string{
	"id", "clientMutationId", "title", "code", "details", "director", "url", "urls", "date", "production_date", "rating100",
	"organized", "studio_id", "gallery_ids", "performer_ids", "groups", "movies", "tag_ids", "cover_image", "stash_ids",
	"resume_time", "play_count", "play_duration", "o_counter", "ids", "group_ids", "movie_ids",
}

func (s service) hook(hook map[string]any) (indexStatus, error) {
	id := protocol.Text(hook["id"])
	if !digits(id) {
		return s.status()
	}
	switch hook["type"] {
	case "Scene.Destroy.Post":
		err := storage.Write(s.conn, func() error {
			if err := s.delete(scenesNamespace, id); err != nil {
				return err
			}
			return s.delete(pendingNamespace, id)
		})
		if err != nil {
			return indexStatus{}, err
		}
		return s.status()
	case "Scene.Update.Post":
		fields, _ := hook["inputFields"].([]any)
		if len(fields) > 0 && !slices.ContainsFunc(fields, func(value any) bool {
			name, ok := value.(string)
			return !ok || !slices.Contains(metadataOnlyFields, name)
		}) {
			return s.status()
		}
	}
	input, _ := hook["input"].(map[string]any)
	if input["clientMutationId"] == mutationID {
		return s.status()
	}
	settings, err := s.settings()
	if err != nil {
		return indexStatus{}, err
	}
	if !settings.enabled {
		return s.status()
	}
	if err := s.enqueue(id); err != nil {
		return indexStatus{}, err
	}
	return s.schedule()
}
