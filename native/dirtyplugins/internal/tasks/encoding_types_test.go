package tasks

import (
	"encoding/json"
	"os"
	"testing"
)

// testdata/encoding_digests.json holds rules hashed by the Python backend.
// Completed outputs, quality searches and runs it saved are found by these hashes.
func TestEncodingDigestsMatchSavedRecords(t *testing.T) {
	raw, err := os.ReadFile("testdata/encoding_digests.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Rules        []encodingRule `json:"rules"`
		RulesDigest  string         `json:"rulesDigest"`
		ActionKeys   []string       `json:"actionKeys"`
		CompletedKey string         `json:"completedKey"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if got := rulesDigest(fixture.Rules); got != fixture.RulesDigest {
		t.Errorf("rules digest %s, want %s", got, fixture.RulesDigest)
	}
	for i, rule := range fixture.Rules {
		if got := rule.actionKey(); got != fixture.ActionKeys[i] {
			t.Errorf("rule %s action key %s, want %s", rule.ID, got, fixture.ActionKeys[i])
		}
	}
	op := encodingOperation{FileID: "42", ActionKey: fixture.ActionKeys[0]}
	if got := op.completedKey(); got != fixture.CompletedKey {
		t.Errorf("completed key %s, want %s", got, fixture.CompletedKey)
	}
	legacy := fixture.Rules[2]
	if legacy.ID != "7" || !legacy.audioOnly() || legacy.Action != "reencode" || legacy.Mbps != 1.5 || fixture.Rules[1].Mbps != 10 {
		t.Errorf("rules read incorrectly: %+v %+v", legacy, fixture.Rules[1])
	}
	// A rule written back keeps every stored field, so later hashes stay the same.
	var again encodingRule
	if err := json.Unmarshal(mustJSON(fixture.Rules[1]), &again); err != nil || again.actionKey() != fixture.ActionKeys[1] {
		t.Errorf("round trip changed the rule: %v", err)
	}
	// Python hashes the quality sample duration as 4.0, even though its
	// numeric value is an integer.
	quality := encodingOperation{Rule: encodingRule{Codec: "h264", raw: map[string]any{"vmaf": 95}},
		QuickHash: "preview-hash", Identity: &sourceIdentity{Size: 25000000}, Dimensions: []int{1920, 1080}}
	if want := "e660a824e85a7800ab4a62621caef5f1ce410c714d21bc39ac195f44eb8b649d"; quality.searchKey("libx264") != want {
		t.Errorf("quality key %s, want %s", quality.searchKey("libx264"), want)
	}
}
