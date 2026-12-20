package tasks

import (
	"errors"
	"io"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

var errActiveEncodingRun = encodingError("Resolve or cancel the active encoding run first.")

func (s encodingStore) encodingAutomation(plan Plan, ruleIDs []string, log io.Writer) (any, error) {
	var triggerID string
	if plan.Trigger == "schedule" {
		triggerID = digest([]any{plan.Trigger, plan.Slot, ruleIDs})
	} else {
		triggerID = digest([]any{plan.Trigger, plan.JobID, plan.StartTime})
	}
	return s.evaluateEncoding(triggerID, plan.Trigger, ruleIDs, plan.Scenes, log)
}

func (s encodingStore) evaluateEncoding(triggerID, kind string, ruleIDs []string, scenes []int64, log io.Writer) (any, error) {
	if triggerID == "" || !slices.Contains([]string{"scan", "identify", "schedule"}, kind) {
		return nil, encodingError("A Scan, Identify or schedule trigger is required")
	}
	if kind != "schedule" && len(scenes) == 0 {
		return map[string]string{"skipped": "no recorded scenes"}, nil
	}
	settings, err := readEncodingSettings(s.conn)
	if err != nil {
		return nil, err
	}
	if len(automaticRules(settings.Rules, kind, ruleIDs)) == 0 {
		return map[string]bool{"paused": true}, nil
	}
	var triggered activeEncoding
	if _, err := getRecord(s.conn, recordTrigger, triggerID, &triggered); err != nil {
		return nil, err
	}
	if triggered.ID != "" {
		return map[string]bool{"duplicate": true}, nil
	}
	deferWork := func() (any, error) {
		err := s.deferEncoding(pendingAutomatic{Trigger: &triggerID, AutomationTrigger: kind, RuleIDs: ruleIDs, Scenes: scenes})
		return map[string]bool{"coalesced": true}, err
	}
	blocked, err := s.encodingBusy()
	if err != nil {
		return nil, err
	}
	if blocked {
		return deferWork()
	}
	preview := &encodingPreview{ID: newOwner(), Status: "queued", Settings: settings, Automatic: true, AutomationTrigger: kind,
		RuleIDs: ruleIDs, Scenes: scenes, Created: seconds(now()), revision: -1}
	if err := s.savePreview(preview); err != nil {
		return nil, err
	}
	if _, err := s.planPreview(preview.ID, log); err != nil {
		return nil, err
	}
	result, err := s.startRun(preview.ID, nil, triggerID)
	if errors.Is(err, errFileTaskActive) || errors.Is(err, errActiveEncodingRun) {
		return deferWork()
	}
	return result, err
}

func (s encodingStore) encodingBusy() (bool, error) {
	var current *reservation
	if err := storage.Metadata(s.conn, workNamespace, "active", &current); err != nil || current != nil {
		return current != nil, err
	}
	var active activeEncoding
	if _, err := getRecord(s.conn, recordControl, "active", &active); err != nil || active.ID == "" {
		return false, err
	}
	var existing encodingRun
	revision, err := getRecord(s.conn, recordRun, active.ID, &existing)
	return revision >= 0 && !terminal(existing.Status), err
}

func (s encodingStore) deferEncoding(waiting pendingAutomatic) error {
	key := "pending:" + waiting.AutomationTrigger
	return storage.Write(s.conn, func() error {
		var previous pendingAutomatic
		revision, err := getRecord(s.conn, recordControl, key, &previous)
		if err != nil {
			return err
		}
		waiting.Scenes = union(previous.Scenes, waiting.Scenes)
		waiting.RuleIDs = union(previous.RuleIDs, waiting.RuleIDs)
		_, err = writeRecord(s.conn, recordControl, key, waiting, revision)
		return err
	})
}

func (s encodingStore) checkEncodingTrigger(run *encodingRun, op *encodingOperation) error {
	if !run.Automatic {
		return nil
	}
	execution, err := readSection(s.conn, "execution")
	if err != nil {
		return err
	}
	choices, _ := execution["encoding"].(map[string]any)
	kind := "scan"
	if run.AutomationTrigger != nil {
		kind = *run.AutomationTrigger
	}
	if trigger(choices[op.Rule.ID]) != kind {
		return errEncodingTriggerChanged
	}
	return nil
}

func encodingActionIDs(actions []string) []string {
	rules := []string{}
	for _, action := range actions {
		if id, ok := strings.CutPrefix(action, "encoding:"); ok && id != "" {
			rules = append(rules, id)
		}
	}
	slices.Sort(rules)
	return slices.Compact(rules)
}
