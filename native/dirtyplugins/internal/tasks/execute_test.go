package tasks

import (
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

func TestDeferredSceneUnion(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		stash := new(fakeStash)
		stash.install(t)
		for _, ids := range [][]int64{{}, {3, 8}, {3, 4}, {}} {
			if err := deferOrganization(conn, organizationRun{Trigger: "scan", Actions: []string{"move"}, Scenes: ids}); err != nil {
				t.Fatal(err)
			}
		}
		if err := deferOrganization(conn, organizationRun{Trigger: "schedule", Actions: []string{"rename"}}); err != nil {
			t.Fatal(err)
		}
		if err := queuePending(conn, nil); err != nil {
			t.Fatal(err)
		}
		if len(stash.queued) != 2 {
			t.Fatalf("queued %v", stash.queued)
		}
		var scan, schedule organizationRun
		if err := json.Unmarshal(mustJSON(stash.queued[0]["args"]), &scan); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(scan.Scenes, []int64{3, 4, 8}) || !slices.Equal(scan.Actions, []string{"move"}) {
			t.Fatalf("merged scan run: %+v", scan)
		}
		if err := json.Unmarshal(mustJSON(stash.queued[1]["args"]), &schedule); err != nil || schedule.Scenes != nil {
			t.Fatalf("a schedule run must plan every scene: %+v, %v", schedule, err)
		}
	})
}

// An empty or null scene list must never widen to the whole library.
func TestEmptySceneListsStayEmpty(t *testing.T) {
	for _, raw := range []string{`{"automationTrigger":"scan","scenes":null}`, `{"automationTrigger":"scan","scenes":[]}`} {
		var run organizationRun
		if err := json.Unmarshal([]byte(raw), &run); err != nil || run.Scenes == nil {
			t.Fatalf("%s decoded to %+v, %v", raw, run, err)
		}
	}
	var all organizationRun
	if err := json.Unmarshal([]byte(`{"automationTrigger":"schedule"}`), &all); err != nil || all.Scenes != nil {
		t.Fatalf("an omitted list must plan every scene: %+v, %v", all, err)
	}
	database(t, func(conn *sql.Conn) {
		fake := new(fakeStash)
		fake.install(t)
		for range 2 {
			if err := deferOrganization(conn, organizationRun{Trigger: "scan", Scenes: []int64{}}); err != nil {
				t.Fatal(err)
			}
		}
		if err := queuePending(conn, nil); err != nil {
			t.Fatal(err)
		}
		var run organizationRun
		if err := json.Unmarshal(mustJSON(fake.queued[0]["args"]), &run); err != nil || run.Scenes == nil || len(run.Scenes) != 0 {
			t.Fatalf("merged empty lists: %+v, %v", run, err)
		}
	})
}

func TestFingerprintKeepsExactIntegers(t *testing.T) {
	const saved = `[18446744073709551615,340282366920938463463374607431768211455,5,1797600000000000000]`
	var original fileFingerprint
	if err := json.Unmarshal([]byte(saved), &original); err != nil {
		t.Fatal(err)
	}
	if got, err := json.Marshal(original); err != nil || string(got) != saved {
		t.Fatalf("round trip: %s (%v)", got, err)
	}
	for _, invalid := range []string{`[1,2,3]`, `[1,2,3,4,5]`, `[1,"2",3,4]`, `[1,2.1,3,4]`, `[1,null,3,4]`, `[1,2,3,4e2]`} {
		var f fileFingerprint
		if err := json.Unmarshal([]byte(invalid), &f); err == nil {
			t.Errorf("accepted invalid fingerprint %s", invalid)
		}
	}
}

func TestEmptyHierarchyCleansRoot(t *testing.T) {
	root := t.TempDir()
	if got := renderFolder(root+string(filepath.Separator), nil, nil).value; got != root {
		t.Fatalf("got %q, want %q", got, root)
	}
}

func TestDestinationRedirectedDuringRun(t *testing.T) {
	root := t.TempDir()
	settings := defaultOrganization()
	hash, err := strategyHash(settings)
	if err != nil {
		t.Fatal(err)
	}
	settings.ApprovedStrategyHash = hash
	plan := &organizationPlan{StrategyHash: hash, Summary: planSummary{Ready: 2}}
	for _, id := range []string{"1", "2"} {
		name := id + ".mp4"
		src := filepath.Join(root, name)
		if err := os.WriteFile(src, []byte(id), 0600); err != nil {
			t.Fatal(err)
		}
		fingerprint, err := sourceFingerprint(src)
		if err != nil {
			t.Fatal(err)
		}
		folder := filepath.Join(root, "folder-"+id)
		plan.Operations = append(plan.Operations, &fileOperation{
			FileID: id, SourcePath: src, SourceBasename: name, Fingerprint: fingerprint, Status: "ready",
			DestinationRoot: root, DestinationFolder: folder, DestinationBasename: name, DestinationPath: filepath.Join(folder, name),
		})
	}

	previous := call
	t.Cleanup(func() { call = previous })
	var moves []string
	call = func(_ *stash.Connection, query string, args map[string]any, target any) error {
		if strings.Contains(query, "findFiles") {
			id := args["ids"].([]string)[0]
			file := map[string]string{"id": id, "path": filepath.Join(root, id+".mp4")}
			return json.Unmarshal(mustJSON(map[string]any{"findFiles": map[string]any{"files": []any{file}}}), target)
		}
		if !strings.Contains(query, "moveFiles") {
			t.Fatalf("unexpected query %s", query)
		}
		id := args["input"].(map[string]any)["ids"].([]string)[0]
		moves = append(moves, id)
		if id == "1" {
			// Both paths stay inside the source. Only the original folder was approved.
			redirected := filepath.Join(root, "redirected")
			if err := os.Mkdir(redirected, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(redirected, plan.Operations[1].DestinationFolder); err != nil {
				t.Skipf("cannot create directory link: %v", err)
			}
		}
		return json.Unmarshal([]byte(`{"moveFiles":true}`), target)
	}
	result, err := executePlan(nil, nil, settings, hash, "", plan, true, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(moves, []string{"1"}) || result["failed"] != 1 || result["completed"] != 1 {
		t.Fatalf("moves %v, result %v", moves, result)
	}
}

func TestRuleSelectionPerFile(t *testing.T) {
	set := ruleSet{
		rules:      []organizationRule{{required: []string{"height"}}, {}},
		candidates: map[string][]int{"scene": {1, 2}},
	}
	for value, want := range map[string]int{"1080": 1, unknownValue: 2} {
		if got := set.match("scene", map[string]string{"height": value}); got != want {
			t.Errorf("height %q matched rule %d, want %d", value, got, want)
		}
	}
	if got := set.match("other", nil); got != 0 {
		t.Errorf("unmatched scene got rule %d", got)
	}
}

// Two scenes with one file would each move it to its own place.
func TestSharedFilesAreNotMoved(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, _ map[string]any, target any) error {
		answer := `{"findScenes":{"count":0,"scenes":[{"files":[{"id":"7"},{"id":"8"}]},{"files":[{"id":"7"}]}]}}`
		if !strings.Contains(query, "DirtyTasksSharedFiles") {
			t.Fatalf("unexpected query %s", query)
		}
		return json.Unmarshal([]byte(answer), target)
	}
	shared, err := sharedFiles(nil)
	if err != nil || !shared["7"] || shared["8"] {
		t.Fatalf("%v, %v", shared, err)
	}
}
