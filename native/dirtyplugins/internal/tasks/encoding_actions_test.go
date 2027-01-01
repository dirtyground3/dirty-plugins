package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// Delete all old files leaves an original that its repair may lack parts of, and takes the others.
func TestDeletingOldFilesKeepsWhatARepairMayLack(t *testing.T) {
	dir := realTempDir(t)
	scenes, files := map[string]string{}, map[string]string{}
	operation := func(id string, keep bool) *encodingOperation {
		original, repaired := filepath.Join(dir, id+".mkv"), filepath.Join(dir, id+"-repaired.mkv")
		for _, path := range []string{original, repaired} {
			if err := os.WriteFile(path, []byte(filepath.Base(path)), 0600); err != nil {
				t.Fatal(err)
			}
		}
		identity, err := identifyFile(original)
		if err != nil {
			t.Fatal(err)
		}
		hash := func(path string) string {
			value, err := hashFile(path, func(float64) error { return nil })
			if err != nil {
				t.Fatal(err)
			}
			return value
		}
		files[id+"0"] = original
		scenes[id] = string(mustJSON(map[string]any{"id": id, "files": []any{
			map[string]any{"id": id + "1", "path": repaired}, map[string]any{"id": id + "0", "path": original}}}))
		return &encodingOperation{ID: id, SceneID: id, FileID: id + "0", OutputFileID: id + "1", Status: "completed", Source: original,
			Rule: encodingRule{Action: "repair"}, KeepOriginal: keep, Media: &mediaInfo{Duration: 100}, Identity: &identity,
			SourceHash: hash(original), OutputHash: hash(repaired), OutputSize: int64(len(filepath.Base(repaired)))}
	}
	protected, eligible := operation("1", true), operation("2", false)
	var deleted []string
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, variables map[string]any, target any) error {
		answer := `{"findJob":null,"jobQueue":[],"runPluginTask":"1"}`
		id, _ := variables["id"].(string)
		switch {
		case strings.Contains(query, "deleteFiles"):
			deleted = append(deleted, variables["ids"].([]string)...)
			answer = `{"deleteFiles":true}`
		case strings.Contains(query, "findScenes("):
			answer = `{"findScene":` + scenes[id] + `,"findScenes":{"count":0}}`
		case strings.Contains(query, "s1:") || strings.Contains(query, "s2:"):
			var found []string
			for id, scene := range scenes {
				if strings.Contains(query, "s"+id+":") {
					found = append(found, fmt.Sprintf("%q:%s", "s"+id, scene))
				}
			}
			answer = "{" + strings.Join(found, ",") + "}"
		case strings.Contains(query, "findScene("):
			answer = `{"findScene":` + scenes[id] + `}`
		}
		return json.Unmarshal([]byte(answer), target)
	}
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		for _, test := range []struct {
			operations []*encodingOperation
			offered    bool
		}{{[]*encodingOperation{protected}, false}, {[]*encodingOperation{protected, eligible}, true}} {
			available, err := s.availableActions(&encodingRun{Status: runCompleted, Operations: test.operations})
			if err != nil || available.DeleteOriginals != test.offered {
				t.Errorf("%d files: offered %v, %v", len(test.operations), available.DeleteOriginals, err)
			}
		}
		run := &encodingRun{ID: "run", Status: runCompleted, Operations: []*encodingOperation{protected, eligible},
			FileAction: &fileAction{ID: "delete", Mode: "deleteOriginals"}, revision: -1}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		// Only what the finished run keeps of its files counts.
		run, err := s.run("run")
		if err != nil {
			t.Fatal(err)
		}
		if err := s.applyFileAction(run, io.Discard); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(deleted, []string{"20"}) || run.FileAction.Changed != 1 || run.FileAction.Skipped != 1 || run.FileAction.Failed != 0 {
			t.Errorf("deleted %v: %+v", deleted, run.FileAction)
		}
	})
}

// A repair that adds a copy judges what it may lack like one that replaces the original.
func TestAddedRepairTellsWhatItMayLack(t *testing.T) {
	ffmpeg, ffprobe, picture := syntheticEncodingMedia(t)
	dir := filepath.Dir(picture)
	whole, hole := filepath.Join(dir, "whole.mkv"), filepath.Join(dir, "hole.mkv")
	if out, err := exec.Command(ffmpeg, "-y", "-v", "error", "-nostdin", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-t", "8",
		"-c:v", "libx264", "-preset", "veryfast", "-g", "50", whole).CombinedOutput(); err != nil {
		t.Skipf("make test media: %v: %s", err, out)
	}
	data, err := os.ReadFile(whole)
	if err != nil {
		t.Fatal(err)
	}
	clear(data[len(data)*2/3:]) // as large as before, but its last third cannot be read
	if err := os.WriteFile(hole, data, 0600); err != nil {
		t.Fatal(err)
	}
	limits, err := loadEncodingLimits(encodingSection{})
	if err != nil {
		t.Fatal(err)
	}
	for _, replace := range []bool{false, true} {
		info, err := probeFile(context.Background(), ffprobe, hole, "normal", true)
		if err != nil {
			t.Fatal(err)
		}
		identity, err := identifyFile(hole)
		if err != nil {
			t.Fatal(err)
		}
		op := &encodingOperation{ID: fmt.Sprint("hole-", replace), Status: "ready", Media: info, Source: hole, Identity: &identity}
		if err := decodeJSON([]byte(fmt.Sprintf(`{"action":"repair","replace":%v,"format":"allow","codec":"h264","encoder":"cpu","quality":"balanced"}`, replace)), &op.Rule); err != nil {
			t.Fatal(err)
		}
		if err := op.setRecipe(); err != nil || op.Status != "ready" {
			t.Fatalf("recipe: %+v, %v", op, err)
		}
		op.Output = op.temporaryOutput()
		work := &encodingWork{op: op, batch: &encodingBatch{tools: encodingTools{ffmpeg, ffprobe}, limits: limits,
			budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}}
		if err := work.prepareFile(context.Background()); err != nil {
			t.Fatal(err)
		}
		if op.Status != "validated" || !op.KeepOriginal {
			t.Errorf("replace %v: %s, keeps the original: %v", replace, op.Status, op.KeepOriginal)
		}
	}
}
