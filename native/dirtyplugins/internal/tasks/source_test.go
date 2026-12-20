package tasks

import (
	"encoding/json"
	"slices"
	"testing"
)

// A malformed source answer fails its scene or performer instead of counting as checked.
func TestMalformedSourceAnswersFail(t *testing.T) {
	var scene stashBoxScene
	if err := json.Unmarshal([]byte(`{"id":"s1","tags":null}`), &scene); err != nil {
		t.Fatal(err)
	}
	if got := sceneResult([]remoteMatch{{scenes: []stashBoxScene{scene}}}); got.err == nil {
		t.Fatalf("a missing tag list was accepted: %+v", got)
	}
	if got := sceneResult([]remoteMatch{{scenes: []stashBoxScene{{ID: "s1", Tags: &[]stashBoxTag{{ID: "t", Name: " "}}}}}}); got.err == nil {
		t.Fatal("a tag without a name was accepted")
	}
	var performer stashBoxPerformer
	if err := json.Unmarshal([]byte(`{"id":"p1","aliases":[null,"Fine"]}`), &performer); err != nil || !slices.Contains(performer.Aliases, nil) {
		t.Fatalf("a null alias must stay detectable: %+v, %v", performer, err)
	}
}
