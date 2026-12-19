package tasks

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
)

func TestDeferredSceneUnion(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		stash := new(fakeStash)
		stash.install(t)
		for _, ids := range [][]int64{{}, {3, 8}, {3, 4}, {}} {
			if err := deferOrganization(conn, map[string]any{"automationTrigger": "scan", "scenes": ids}); err != nil {
				t.Fatal(err)
			}
		}
		if err := queuePending(conn, nil); err != nil {
			t.Fatal(err)
		}
		if len(stash.queued) != 1 {
			t.Fatalf("queued %v", stash.queued)
		}
		args := stash.queued[0]["args"].(map[string]any)
		if got := sceneIDs(args); !slices.Equal(got, []int64{3, 4, 8}) {
			t.Fatalf("merged scenes: %v", got)
		}
	})
}

func TestFingerprintKeepsExactIntegers(t *testing.T) {
	original := []any{json.Number("1"), json.Number("18446744073709551614"), json.Number("5"), json.Number("1797600000000000000")}
	op := map[string]any{"source_fingerprint": original}
	if !sameFingerprint(slices.Clone(original), op) {
		t.Fatal("matching file rejected")
	}
	for index, value := range map[int]string{1: "18446744073709551615", 3: "1797600000000000100"} {
		changed := slices.Clone(original)
		changed[index] = json.Number(value)
		if sameFingerprint(changed, op) {
			t.Errorf("accepted changed fingerprint %v", changed)
		}
	}
}

func TestEmptyHierarchyCleansRoot(t *testing.T) {
	root := t.TempDir()
	if got := renderFolder(root+string(filepath.Separator), nil, nil).value; got != root {
		t.Fatalf("got %q, want %q", got, root)
	}
}
