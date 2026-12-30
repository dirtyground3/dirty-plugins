package tasks

import (
	"database/sql"
	"errors"
	"io"
	"slices"
	"strconv"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

var errActiveEncodingRun = encodingError("Resolve or cancel the active encoding run first.")

type activeEncoding struct {
	ID string `json:"id"`
}

// startRun applies a ready preview, which is then used up. With checkOnly it finds which of its repairs are
// needed and changes nothing: a person checks first and starts the repair of what was found.
func (s encodingStore) startRun(id string, excluded []string, checkOnly bool) (any, error) {
	run := &encodingRun{ID: newOwner(), Status: runQueued, Created: seconds(now()), Operations: []*encodingOperation{}}
	err := storage.Write(s.conn, func() error {
		preview, err := s.preview(id)
		if err != nil {
			return err
		}
		settings, err := readEncodingSettings(s.conn)
		if err != nil {
			return err
		}
		if preview.Status != "ready" || rulesDigest(settings.Rules) != rulesDigest(preview.Settings.Rules) {
			return encodingError("Preview is not ready or rules changed")
		}
		rules := map[string]encodingRule{}
		for _, rule := range settings.Rules {
			rules[rule.ID] = rule
		}
		if checkOnly { // what the preview found stays with what the check will find
			run.ReadPace = preview.ReadPace
			found, err := s.repairable(preview.Operations)
			if err != nil {
				return err
			}
			for _, op := range found {
				if !slices.Contains(excluded, op.SceneID) {
					op.CheckOnly = true
					run.Operations = append(run.Operations, op)
				}
			}
		}
		carried := len(run.Operations)
		for _, op := range preview.Operations {
			if op.Status == "ready" && !slices.Contains(excluded, op.SceneID) && op.Rule.repair() == checkOnly {
				rule, found := rules[op.Rule.ID]
				if !found {
					return encodingError("Preview contains a rule that no longer exists")
				}
				op.Rule, op.CheckOnly = rule, checkOnly
				run.Operations = append(run.Operations, op)
			}
		}
		if len(run.Operations) == carried {
			return encodingError("None of the selected files are ready for this. Reload the page if its buttons look different.")
		}
		if err := s.reserveRun(run, settings); err != nil {
			return err
		}
		return s.deletePreview(preview.ID)
	})
	if err != nil {
		return nil, err
	}
	if err := s.queue("apply rules", map[string]any{"mode": "worker", "id": run.ID}); err != nil {
		return nil, errors.Join(err, s.finishRun(run, runFailed, err.Error()))
	}
	return map[string]string{"id": run.ID}, nil
}

// reserveRun writes a new run and gives it the files, unless other work has them.
func (s encodingStore) reserveRun(run *encodingRun, settings encodingSection) error {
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
		var existing encodingRun // its state is enough
		revision, err := getRecord(s.conn, recordRun, active.ID, &existing)
		if err != nil {
			return err
		}
		if revision >= 0 && !terminal(existing.Status) {
			return errActiveEncodingRun
		}
	}
	run.Settings, run.RulesDigest = settings, rulesDigest(settings.Rules)
	run.revision = -1
	stored, err := writeRun(s.conn, run)
	if err != nil {
		return err
	}
	stored() // the run is dropped if the rest fails
	if _, err := writeRecord(s.conn, recordControl, "active", activeEncoding{run.ID}, anyRevision); err != nil {
		return err
	}
	return storage.PutMetadata(s.conn, workNamespace, "active", reservation{"encoding", run.ID})
}

// repairStates tells what later runs made of the files that a check or preview found: "repaired",
// "repairing", or "unchanged" when a closer look found nothing wrong.
func repairStates(conn *sql.Conn, operations []*encodingOperation) (map[string]string, error) {
	states, loaded := map[string]string{}, map[string]bool{}
	for _, op := range operations {
		if op.RepairID == "" || loaded[op.RepairID] {
			continue
		}
		loaded[op.RepairID] = true
		repair, err := loadRun(conn, op.RepairID)
		if err != nil {
			return nil, err
		}
		if repair == nil {
			continue
		}
		for _, done := range repair.Operations {
			switch {
			case done.Status == "completed":
				states[done.ID] = "repaired"
			case done.Status == "unchanged":
				states[done.ID] = "unchanged"
			case !terminal(repair.Status):
				states[done.ID] = "repairing"
			}
		}
	}
	return states, nil
}

// repairable lists the files found to need a repair that no run has repaired or is repairing.
func (s encodingStore) repairable(operations []*encodingOperation) (found []*encodingOperation, err error) {
	states, err := repairStates(s.conn, operations)
	for _, op := range operations {
		if op.Status == "found" && states[op.ID] == "" {
			found = append(found, op)
		}
	}
	return found, err
}

// findings are the files that a finished check or an unused preview found to need a repair,
// the rules it followed and how to save it.
func (s encodingStore) findings(id string) (found []*encodingOperation, rules []encodingRule, save func() error, err error) {
	preview, previewErr := s.preview(id)
	if previewErr == nil {
		if preview.Status != "ready" {
			return nil, nil, nil, encodingError("This preview is not ready")
		}
		found, err = s.repairable(preview.Operations)
		return found, preview.Settings.Rules, func() error {
			_, err := writeRecord(s.conn, recordPreview, preview.ID, preview, preview.revision)
			return err
		}, err
	}
	check, err := s.run(id)
	if err != nil {
		return nil, nil, nil, previewErr
	}
	if terminal(check.Status) {
		found, err = s.repairable(check.Operations)
	}
	return found, check.Settings.Rules, func() error {
		_, err := writeRun(s.conn, check)
		return err
	}, err
}

// startRepair repairs what a preview or a check found. expected is the number of files the page listed.
func (s encodingStore) startRepair(id string, excluded []string, expected *int) (any, error) {
	run := &encodingRun{ID: newOwner(), Status: runQueued, Created: seconds(now()), Operations: []*encodingOperation{}}
	err := storage.Write(s.conn, func() error {
		found, rules, save, err := s.findings(id)
		if err != nil {
			return err
		}
		settings, err := readEncodingSettings(s.conn)
		if err != nil {
			return err
		}
		if rulesDigest(settings.Rules) != rulesDigest(rules) {
			return encodingError("Rules changed since then. Press Run… again; healthy files are remembered.")
		}
		if expected != nil && *expected != len(found) {
			return encodingError("The list of files to repair has changed. Look at it again, then repair.")
		}
		for _, op := range found {
			if slices.Contains(excluded, op.SceneID) {
				continue
			}
			op.RepairID = run.ID
			repair := *op
			repair.Status, repair.RepairID, repair.CheckOnly, repair.Playable, repair.Output = "ready", "", false, false, ""
			for _, rule := range settings.Rules {
				if rule.ID == op.Rule.ID {
					repair.Rule = rule
				}
			}
			run.Operations = append(run.Operations, &repair)
		}
		if len(run.Operations) == 0 {
			return encodingError("Nothing is left to repair here")
		}
		if err := s.reserveRun(run, settings); err != nil {
			return err
		}
		return save()
	})
	if err != nil {
		return nil, err
	}
	if err := s.queue("repair files", map[string]any{"mode": "worker", "id": run.ID}); err != nil {
		return nil, errors.Join(err, s.finishRun(run, runFailed, err.Error()))
	}
	return map[string]string{"id": run.ID}, nil
}

func (s encodingStore) sceneFiles(id string) (*encodingScene, error) {
	var data struct{ FindScene *encodingScene }
	err := call(s.connection, "query($id:ID!){findScene(id:$id){id files{id path size width height}}}", map[string]any{"id": id}, &data)
	return data.FindScene, err
}

func indexedOutputMatches(file encodingFile, op *encodingOperation) bool {
	return file.ID != "" && file.ID != op.FileID && len(op.Dimensions) == 2 &&
		file.Size == op.OutputSize && file.Width == op.Dimensions[0] && file.Height == op.Dimensions[1]
}

func (s encodingStore) attachOutput(scene *encodingScene, op *encodingOperation) (string, error) {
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
			Scenes []encodingScene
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
		run.Operations[index].Reason = reasonFor(err)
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
	if err := s.reportEncoding(run.ID, "Attaching encoded file"); err != nil {
		return err
	}
	fileID, err := s.attachOutput(scene, op)
	if err != nil {
		return err
	}
	var healthy *encodingOperation // a repaired file has passed the check that would look at it next
	if op.Rule.repair() {
		if quick, err := quickHash(op.Destination); err == nil {
			healthy = &encodingOperation{FileID: fileID, Rule: op.Rule, QuickHash: quick, Identity: &info}
		}
	}
	var stored func()
	err = storage.Write(s.conn, func() error {
		generated := map[string]string{"sourceFileId": op.FileID, "actionKey": op.ActionKey, "outputHash": op.OutputHash}
		if _, err := writeRecord(s.conn, recordGenerated, fileID, generated, anyRevision); err != nil {
			return err
		}
		completed := completedEncoding{ActionKey: op.ActionKey, QuickHash: op.QuickHash, OutputFileID: fileID}
		if _, err := writeRecord(s.conn, recordCompleted, op.completedKey(), completed, anyRevision); err != nil {
			return err
		}
		if healthy != nil {
			// A repair ends with a full check of its output.
			passed := union(op.Rule.passes(), []string{"ending", "audio", "picture"})
			if op.Rule.replaces() {
				passed = union(passed, []string{"every frame"})
			}
			record, err := s.healthy(healthy, passed)
			if err != nil {
				return err
			}
			if _, err := writeRecord(s.conn, recordCompleted, healthy.skipKey(), record, anyRevision); err != nil {
				return err
			}
		}
		op.Status, op.OutputFileID, op.AddedBytes, op.Reason = "completed", fileID, op.OutputSize, ""
		if op.KeepOriginal {
			op.Reason = "The original was kept, because it should be longer than what could be read of it"
		}
		for _, other := range run.Operations {
			if other.SceneID == op.SceneID {
				other.SceneFiles = union(other.SceneFiles, []string{fileID})
			}
		}
		run.Status = runQueued
		stored, err = writeRun(s.conn, run)
		return err
	})
	if err != nil {
		// The merge may already have succeeded. Recover from the committed
		// journal, which still records the pending attachment.
		saved, readErr := s.run(run.ID)
		if readErr != nil {
			return errors.Join(err, readErr)
		}
		*run = *saved
		return err
	}
	stored()
	return s.queue("next file", map[string]any{"mode": "worker", "id": run.ID})
}

func (s encodingStore) reportEncoding(id, stage string) error {
	_, err := putRecord(s.conn, recordProgress, id, progressRecord{ID: id, Stage: stage}, anyRevision)
	return err
}

func (s encodingStore) currentRules(run *encodingRun) error {
	rules, err := readEncodingRules(s.conn)
	if err != nil {
		return err
	}
	digest := rulesDigest(rules)
	if digest != run.RulesDigest && digest != rulesDigest(run.Settings.Rules) {
		return encodingError("Rules changed. Discard this output and press Run… again.")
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
