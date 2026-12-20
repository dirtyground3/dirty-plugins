package tasks

import (
	"errors"
	"io"
	"os"
	"slices"
	"strconv"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

type activeEncoding struct {
	ID string `json:"id"`
}

func (s encodingStore) startRun(id string, excluded []string, triggerID string) (any, error) {
	run := &encodingRun{ID: newOwner(), Status: runQueued, Created: seconds(now()), Operations: []*encodingOperation{}}
	err := storage.Write(s.conn, func() error {
		if triggerID != "" {
			var triggered activeEncoding
			if _, err := getRecord(s.conn, recordTrigger, triggerID, &triggered); err != nil {
				return err
			}
			if triggered.ID != "" {
				run = nil
				return nil
			}
		}
		preview, err := s.preview(id)
		if err != nil {
			return err
		}
		if preview.RunID != "" {
			return encodingError("This preview was already used. Run Preview again.")
		}
		if triggerID != "" && preview.Status == runFailed && preview.Error != "" {
			return encodingError(preview.Error)
		}
		settings, err := readEncodingSettings(s.conn)
		if err != nil {
			return err
		}
		currentDigest := rulesDigest(settings.Rules)
		if preview.Status != "ready" || currentDigest != rulesDigest(preview.Settings.Rules) {
			return encodingError("Preview is not ready or rules changed")
		}
		var current *reservation
		if err := storage.Metadata(s.conn, workNamespace, "active", &current); err != nil {
			return err
		}
		if current != nil {
			return errFileTaskActive
		}
		var active activeEncoding
		if _, err := getRecord(s.conn, recordControl, "active", &active); err != nil {
			return err
		}
		if active.ID != "" {
			var existing encodingRun
			revision, err := getRecord(s.conn, recordRun, active.ID, &existing)
			if err != nil {
				return err
			}
			if revision >= 0 && !terminal(existing.Status) {
				return errActiveEncodingRun
			}
		}
		rules := map[string]encodingRule{}
		for _, rule := range settings.Rules {
			rules[rule.ID] = rule
		}
		run.Settings, run.RulesDigest = settings, currentDigest
		run.Automatic = triggerID != ""
		run.AutomationTrigger = optional(preview.AutomationTrigger)
		for _, op := range preview.Operations {
			if op.Status == "ready" && !slices.Contains(excluded, op.SceneID) {
				rule, found := rules[op.Rule.ID]
				if !found {
					return encodingError("Preview contains a rule that no longer exists")
				}
				op.Rule = rule
				run.Operations = append(run.Operations, op)
			}
		}
		preview.RunID = run.ID
		run.revision, err = writeRecord(s.conn, recordRun, run.ID, run, -1)
		if err != nil {
			return err
		}
		if _, err := writeRecord(s.conn, recordPreview, preview.ID, preview, preview.revision); err != nil {
			return err
		}
		if _, err := writeRecord(s.conn, recordControl, "active", activeEncoding{run.ID}, anyRevision); err != nil {
			return err
		}
		if triggerID != "" {
			if _, err := writeRecord(s.conn, recordTrigger, triggerID, map[string]string{"id": run.ID}, anyRevision); err != nil {
				return err
			}
		}
		return storage.PutMetadata(s.conn, workNamespace, "active", reservation{"encoding", run.ID})
	})
	if err != nil {
		return nil, err
	}
	if run == nil {
		return map[string]bool{"duplicate": true}, nil
	}
	if err := s.queue("apply rules", map[string]any{"mode": "worker", "id": run.ID}); err != nil {
		return nil, errors.Join(err, s.finishRun(run, runFailed, err.Error()))
	}
	return map[string]string{"id": run.ID}, nil
}

type indexedEncodingFile struct {
	ID     string `json:"id"`
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type encodingSceneFiles struct {
	ID    string                `json:"id"`
	Files []indexedEncodingFile `json:"files"`
}

func (s encodingStore) sceneFiles(id string) (*encodingSceneFiles, error) {
	var data struct{ FindScene *encodingSceneFiles }
	err := call(s.connection, "query($id:ID!){findScene(id:$id){id files{id path size width height}}}", map[string]any{"id": id}, &data)
	return data.FindScene, err
}

func (scene *encodingSceneFiles) fileIDs() []string {
	ids := make([]string, len(scene.Files))
	for i, file := range scene.Files {
		ids[i] = file.ID
	}
	slices.Sort(ids)
	return ids
}

func indexedOutputMatches(file indexedEncodingFile, op *encodingOperation) bool {
	return file.ID != "" && file.ID != op.FileID && len(op.Dimensions) == 2 &&
		file.Size == op.OutputSize && file.Width == op.Dimensions[0] && file.Height == op.Dimensions[1]
}

func (s encodingStore) attachOutput(scene *encodingSceneFiles, op *encodingOperation) (string, error) {
	for _, file := range scene.Files {
		if file.Path == op.Destination {
			if !indexedOutputMatches(file, op) {
				return "", encodingError("Stash has not indexed the expected encoded file")
			}
			return file.ID, nil
		}
	}
	var data struct {
		FindScenes struct {
			Count  int
			Scenes []encodingSceneFiles
		}
	}
	err := call(s.connection, "query($scene:SceneFilterType!){findScenes(scene_filter:$scene,filter:{per_page:2}){count scenes{id files{id path size width height}}}}",
		map[string]any{"scene": map[string]any{"files_filter": map[string]any{"path": map[string]any{"value": op.Destination, "modifier": "EQUALS"}}}}, &data)
	if err != nil {
		return "", err
	}
	owners := data.FindScenes.Scenes
	if data.FindScenes.Count != 1 || len(owners) != 1 || owners[0].ID == "" || owners[0].ID == scene.ID ||
		len(owners[0].Files) != 1 || owners[0].Files[0].Path != op.Destination || !indexedOutputMatches(owners[0].Files[0], op) {
		return "", encodingError("Encoded file has unexpected scene associations; retry attachment after checking it")
	}
	var result struct {
		SceneMerge struct{ ID string }
	}
	err = call(s.connection, "mutation($input:SceneMergeInput!){sceneMerge(input:$input){id}}",
		map[string]any{"input": map[string]any{"source": []string{owners[0].ID}, "destination": scene.ID}}, &result)
	if err != nil {
		return "", err
	}
	after, err := s.sceneFiles(scene.ID)
	if err != nil {
		return "", err
	}
	if after != nil {
		for _, file := range after.Files {
			if file.Path == op.Destination && indexedOutputMatches(file, op) {
				return file.ID, nil
			}
		}
	}
	return "", encodingError("Stash did not attach the encoded file")
}

func (s encodingStore) finalize(id string, log io.Writer) (*recordView, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	applied, err := run.transition(s.saveRun, runFinalizing, runReconciling)
	if err != nil || !applied {
		if err != nil {
			return nil, err
		}
		return runView(s.conn, run, 1)
	}
	index := slices.IndexFunc(run.Operations, publishing)
	if index < 0 {
		run.Error = "The encoded output is missing from the journal"
		_, err := run.transition(s.saveRun, runRecovery)
		if err != nil {
			return nil, err
		}
		return runView(s.conn, run, 1)
	}
	op := run.Operations[index]
	if err := s.finalizeOutput(run, op, log); err != nil {
		run.Operations[index].Reason = err.Error()
		if _, err := run.transition(s.saveRun, runRecovery); err != nil {
			return nil, err
		}
	}
	return runView(s.conn, run, 1)
}

func (s encodingStore) finalizeOutput(run *encodingRun, op *encodingOperation, log io.Writer) error {
	info, err := identifyFile(op.Destination)
	if err != nil || info.Size != op.OutputSize {
		return encodingError("Encoded file changed before attachment; original retained")
	}
	hash, err := hashFile(op.Destination, nil)
	if err != nil || hash != op.OutputHash {
		return encodingError("Encoded file changed before attachment; original retained")
	}
	scene, err := s.sceneFiles(op.SceneID)
	if err != nil {
		return err
	}
	if scene == nil {
		return encodingError("Original scene no longer exists")
	}
	ids := scene.fileIDs()
	for _, id := range op.SceneFiles {
		if !slices.Contains(ids, id) {
			return encodingError("Original scene associations changed before attachment")
		}
	}
	op.Status = "attaching"
	if err := s.saveRun(run); err != nil {
		return err
	}
	if err := s.reportEncoding(run.ID, "Attaching encoded file", nil, log); err != nil {
		return err
	}
	fileID, err := s.attachOutput(scene, op)
	if err != nil {
		return err
	}
	err = storage.Write(s.conn, func() error {
		generated := map[string]string{"sourceFileId": op.FileID, "actionKey": op.ActionKey, "outputHash": op.OutputHash}
		if _, err := writeRecord(s.conn, recordGenerated, fileID, generated, anyRevision); err != nil {
			return err
		}
		completed := completedEncoding{ActionKey: op.ActionKey, QuickHash: op.QuickHash, OutputFileID: fileID, Hash: op.SourceHash}
		if _, err := writeRecord(s.conn, recordCompleted, op.completedKey(), completed, anyRevision); err != nil {
			return err
		}
		actual := int64(0)
		op.Status, op.OutputFileID, op.AddedBytes, op.ActualSavings, op.Reason = "completed", fileID, op.OutputSize, &actual, ""
		for _, other := range run.Operations {
			if other.SceneID == op.SceneID {
				other.SceneFiles = union(other.SceneFiles, []string{fileID})
			}
		}
		run.Status = runQueued
		run.revision, err = writeRecord(s.conn, recordRun, run.ID, run, run.revision)
		return err
	})
	if err != nil {
		// The merge may already have succeeded. Recover from the committed
		// journal, which still records the pending attachment.
		stored, readErr := s.run(run.ID)
		if readErr != nil {
			return errors.Join(err, readErr)
		}
		*run = *stored
		return err
	}
	return s.queue("next file", map[string]any{"mode": "worker", "id": run.ID})
}

func (s encodingStore) reportEncoding(id, stage string, fraction *float64, log io.Writer) error {
	progress := progressRecord{ID: id, Stage: stage, Progress: fraction, Heartbeat: seconds(now()), PID: os.Getpid()}
	_, err := putRecord(s.conn, recordProgress, id, progress, anyRevision)
	if fraction != nil {
		reportProgress(log, *fraction)
	}
	return err
}

func (s encodingStore) currentRules(run *encodingRun) error {
	rules, err := readEncodingRules(s.conn)
	if err != nil {
		return err
	}
	digest := rulesDigest(rules)
	if digest != run.RulesDigest && digest != rulesDigest(run.Settings.Rules) {
		return encodingError("Rules changed. Discard this output and generate a new preview.")
	}
	return nil
}

func (s encodingStore) matchesScene(id string, condition ruleCondition) (bool, error) {
	sceneID, err := parseSceneID(id)
	if err != nil {
		return false, err
	}
	scene := map[string]any{"id": map[string]any{"value": sceneID, "modifier": "EQUALS"}}
	if len(condition.Scene) != 0 {
		scene["AND"] = condition.Scene
	}
	find := map[string]any{}
	for key, value := range condition.Find {
		find[key] = value
	}
	find["per_page"] = 1
	var data struct{ FindScenes struct{ Count int } }
	err = call(s.connection, "query($filter:FindFilterType,$scene:SceneFilterType!){findScenes(filter:$filter,scene_filter:$scene){count}}",
		map[string]any{"filter": find, "scene": scene}, &data)
	return data.FindScenes.Count > 0, err
}

func parseSceneID(id string) (int64, error) {
	value, err := strconv.ParseInt(id, 10, 64)
	if err != nil || value <= 0 {
		return 0, encodingError("Invalid scene ID")
	}
	return value, nil
}
