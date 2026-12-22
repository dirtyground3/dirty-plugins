package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// realTempDir is a test directory without links: macOS reaches its temporary folder through one.
func realTempDir(t testing.TB) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestEncodingRunPauseResumeAndCancel(t *testing.T) {
	stash := &fakeStash{jobs: []map[string]string{{"status": "RUNNING", "description": "Running plugin task: DirtyTasks: encoding: apply rules"}}}
	stash.install(t)
	at := clock(t, time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC))
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		op := &encodingOperation{ID: "one", Source: filepath.Join(realTempDir(t), "original.mp4"), Status: "encoding"}
		op.Output = op.temporaryOutput()
		if err := os.WriteFile(op.Output, []byte("unfinished"), 0600); err != nil {
			t.Fatal(err)
		}
		run := &encodingRun{ID: "run", Status: runRunning, Started: seconds(*at) - 30, Operations: []*encodingOperation{op}, revision: -1}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if err := acquire(conn, "encoding", run.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := s.pauseRun(run.ID); err != nil {
			t.Fatal(err)
		}
		view, err := s.runStatus(run.ID, 1)
		if err != nil || view.Status != runRunning || view.PauseRequested == nil || !*view.PauseRequested {
			t.Fatalf("active pause: %+v, %v", view, err)
		}
		if _, err := os.Stat(op.Output); err != nil {
			t.Fatal("an active run's temporary file disappeared:", err)
		}
		if err := acquire(conn, "organization", "org"); !errors.Is(err, errFileTaskActive) {
			t.Fatalf("expected the active encoding reservation, got %v", err)
		}

		stash.jobs = nil
		parked, err := s.releaseStranded()
		if err != nil || parked == nil || parked.Status != runPaused || parked.Operations[0].Status != "ready" {
			t.Fatalf("park stranded run: %+v, %v", parked, err)
		}
		if _, err := os.Stat(op.Output); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("stranded output remains: %v", err)
		}
		*at = at.Add(time.Minute)
		if _, err := s.resumeRun(run.ID); err != nil {
			t.Fatal(err)
		}
		resumed, err := s.run(run.ID)
		if err != nil || resumed.Status != runQueued || resumed.PausedSeconds != 60 || resumed.PausedAt != 0 {
			t.Fatalf("resumed run: %+v, %v", resumed, err)
		}
		if len(stash.queued) != 1 || stash.queued[0]["args"].(map[string]any)["mode"] != "worker" {
			t.Fatalf("queued jobs: %v", stash.queued)
		}
		if _, err := s.cancelRun(run.ID); err != nil {
			t.Fatal(err)
		}
		cancelled, err := s.run(run.ID)
		if err != nil || cancelled.Status != runCancelled || cancelled.Operations[0].Status != runCancelled {
			t.Fatalf("cancelled run: %+v, %v", cancelled, err)
		}
		if err := acquire(conn, "organization", "org"); err != nil {
			t.Fatal("cancel left a reservation:", err)
		}
	})
}

func TestEncodingRecoveryRetainsUnrelatedDestination(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		dir := realTempDir(t)
		op := &encodingOperation{ID: "one", Source: filepath.Join(dir, "source.mp4"), Destination: filepath.Join(dir, "encoded.mp4"),
			Status: "publishing", OutputHash: "previous hash"}
		op.Output = op.temporaryOutput()
		for _, path := range []string{op.Output, op.Destination} {
			if err := os.WriteFile(path, []byte("other content"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		run := &encodingRun{ID: "run", Status: runRecovery, Operations: []*encodingOperation{op}, revision: -1}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if err := acquire(conn, "encoding", run.ID); err != nil {
			t.Fatal(err)
		}
		if err := s.recover(run); err == nil {
			t.Fatal("recovery accepted a destination with different content")
		}
		if _, err := s.cancelRun(run.ID); err != nil {
			t.Fatal(err)
		}
		if data, err := os.ReadFile(op.Destination); err != nil || string(data) != "other content" {
			t.Fatalf("destination changed: %q, %v", data, err)
		}
		if _, err := os.Stat(op.Output); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("temporary output remains: %v", err)
		}
	})
}

func TestEncodingStaleResumeLeavesFilesAvailable(t *testing.T) {
	stash := &fakeStash{}
	stash.install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		stale := &encodingRun{ID: "paused", Status: runPaused, revision: -1}
		if err := s.saveRun(stale); err != nil {
			t.Fatal(err)
		}
		if _, err := s.cancelRun(stale.ID); err != nil {
			t.Fatal(err)
		}
		if err := s.resumePausedRun(stale); !errors.Is(err, errChangedElsewhere) {
			t.Fatalf("stale resume: %v", err)
		}
		if len(stash.queued) != 0 {
			t.Fatalf("stale resume queued a worker: %v", stash.queued)
		}
		run, err := s.run(stale.ID)
		if err != nil || run.Status != runCancelled {
			t.Fatalf("cancellation was overwritten: %+v, %v", run, err)
		}
		if err := acquire(conn, "organization", "org"); err != nil {
			t.Fatal("stale resume kept a reservation:", err)
		}
	})
}

func TestEncodingPublicationStaysRecoverableIfRecoverySaveFails(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		dir := realTempDir(t)
		source, destination := filepath.Join(dir, "source.mp4"), filepath.Join(dir, "encoded.mp4")
		rule := map[string]any{"id": "resize", "name": "Resize", "enabled": true, "action": "resize",
			"codec": "h264", "encoder": "cpu", "format": "keep", "mbps": 1, "width": 320, "height": 180}
		save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{rule}}})
		settings, err := readEncodingSettings(conn)
		if err != nil {
			t.Fatal(err)
		}
		op := &encodingOperation{ID: "file", SceneID: "1", Title: "Source", FileID: "10", SceneFiles: []string{"10"},
			Source: source, Destination: destination, Rule: settings.Rules[0], Status: "validated"}
		op.Output = op.temporaryOutput()
		if err := os.WriteFile(source, []byte("original"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(op.Output, []byte("validated"), 0600); err != nil {
			t.Fatal(err)
		}
		identity, err := identifyFile(source)
		if err != nil {
			t.Fatal(err)
		}
		op.Identity, op.OutputSize = &identity, int64(len("validated"))
		op.OutputHash, err = hashFile(op.Output, nil)
		if err != nil {
			t.Fatal(err)
		}
		// The output can be published, but cleanup must preserve this
		// unrecognized entry and therefore cannot remove the directory.
		qualityDir := op.Output + ".quality"
		blocker := filepath.Join(qualityDir, "keep.txt")
		if err := os.Mkdir(qualityDir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(blocker, []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
		run := &encodingRun{ID: "run", Status: runQueued, Settings: settings, RulesDigest: rulesDigest(settings.Rules),
			Operations: []*encodingOperation{op}, revision: -1}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if _, err := conn.ExecContext(ctx(), `CREATE TEMP TRIGGER reject_recovery BEFORE UPDATE ON dirty_tasks_encoding_records
			WHEN NEW.kind = 'run' AND json_extract(NEW.value_json, '$.status') = 'recovery'
			BEGIN SELECT RAISE(ABORT, 'recovery journal write failed'); END`); err != nil {
			t.Fatal(err)
		}
		var queued string
		call = func(_ *stash.Connection, query string, args map[string]any, target any) error {
			switch {
			case strings.Contains(query, "jobQueue"):
				return json.Unmarshal(mustJSON(map[string]any{"jobQueue": []any{}}), target)
			case strings.Contains(query, "findScene("):
				return json.Unmarshal(mustJSON(map[string]any{
					"findScene":  encodingSceneFiles{ID: "1", Files: []indexedEncodingFile{{ID: "10", Path: source}}},
					"findScenes": map[string]int{"count": 0},
				}), target)
			case strings.Contains(query, "findScenes("):
				return json.Unmarshal(mustJSON(map[string]any{"findScenes": map[string]int{"count": 1}}), target)
			case strings.Contains(query, "metadataScan"):
				return json.Unmarshal(mustJSON(map[string]string{"metadataScan": "100"}), target)
			case strings.Contains(query, "runPluginTask"):
				queued = args["args"].(map[string]any)["mode"].(string)
				return json.Unmarshal(mustJSON(map[string]string{"runPluginTask": "101"}), target)
			default:
				t.Fatalf("unexpected GraphQL call: %s", query)
				return nil
			}
		}
		if _, err := s.worker(run.ID, io.Discard); err == nil || !strings.Contains(err.Error(), "recovery journal write failed") {
			t.Fatalf("worker error: %v", err)
		}
		if body, err := os.ReadFile(destination); err != nil || string(body) != "validated" {
			t.Fatalf("published output: %q, %v", body, err)
		}
		run, err = s.run(run.ID)
		if err != nil || run.Status != runRunning || run.Operations[0].Status != "publishing" {
			t.Fatalf("pending publication was lost: %+v, %v", run, err)
		}
		if err := acquire(conn, "organization", "org"); !errors.Is(err, errFileTaskActive) {
			t.Fatalf("pending publication lost its reservation: %v", err)
		}
		if err := os.Remove(blocker); err != nil {
			t.Fatal(err)
		}
		if err := s.recover(run); err != nil || queued != "finalize" || run.Status != runReconciling {
			t.Fatalf("retry attachment: %q, %+v, %v", queued, run, err)
		}
	})
}

func TestEncodingDeferredTriggerUpdateKeepsOtherTriggersMoving(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		var rules []any
		triggers := map[string]string{}
		for _, kind := range []string{"scan", "identify", "schedule"} {
			rules = append(rules, map[string]any{"id": kind, "name": kind, "enabled": true, "action": "reencode",
				"codec": "h264", "encoder": "cpu", "format": "keep", "mbps": 1})
			triggers[kind] = kind
			waiting := pendingAutomatic{Trigger: &kind, AutomationTrigger: kind, RuleIDs: []string{kind}, Scenes: []int64{1}}
			if err := s.deferEncoding(waiting); err != nil {
				t.Fatal(err)
			}
		}
		save(t, conn, map[string]any{"encoding": map[string]any{"rules": rules},
			"execution": map[string]any{"encoding": triggers}})
		var queued []string
		newScan := "new-scan"
		call = func(_ *stash.Connection, query string, variables map[string]any, target any) error {
			if !strings.Contains(query, "runPluginTask") {
				t.Fatalf("unexpected GraphQL call: %s", query)
			}
			args := variables["args"].(map[string]any)
			kind := args["automationTrigger"].(string)
			queued = append(queued, kind)
			if kind == "scan" {
				if err := s.deferEncoding(pendingAutomatic{Trigger: &newScan, AutomationTrigger: "scan", Scenes: []int64{2}}); err != nil {
					t.Fatal(err)
				}
			}
			return json.Unmarshal(mustJSON(map[string]string{"runPluginTask": "101"}), target)
		}
		if err := s.queueWaitingAutomatic(); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(queued, []string{"scan", "identify", "schedule"}) {
			t.Fatalf("queued triggers: %v", queued)
		}
		for _, kind := range queued {
			var pending pendingAutomatic
			if _, err := getRecord(conn, recordControl, "pending:"+kind, &pending); err != nil {
				t.Fatal(err)
			}
			if kind == "scan" {
				if pending.Trigger == nil || *pending.Trigger != newScan || !slices.Equal(pending.Scenes, []int64{1, 2}) {
					t.Fatalf("new Scan work was lost: %+v", pending)
				}
			} else if pending.Trigger != nil {
				t.Fatalf("%s still pending after queueing: %+v", kind, pending)
			}
		}
	})
}

func TestEncodingAutomaticPreviewReportsPlanningError(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, _ map[string]any, _ any) error {
		if !strings.Contains(query, "findScenes") {
			t.Fatalf("unexpected GraphQL call: %s", query)
		}
		return errors.New("Stash scene query unavailable")
	}
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		rule := map[string]any{"id": "rule", "name": "Reencode", "enabled": true, "action": "reencode",
			"codec": "h264", "encoder": "cpu", "format": "keep", "mbps": 1}
		save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{rule}},
			"execution": map[string]any{"encoding": map[string]string{"rule": "scan"}}})
		if _, err := s.evaluateEncoding("trigger", "scan", nil, []int64{1}, io.Discard); err == nil || err.Error() != "Stash scene query unavailable" {
			t.Fatalf("automatic planning hid the cause: %v", err)
		}
	})
}

func TestEncodingPreviewStatusAndPaging(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		preview := &encodingPreview{ID: "stale", Status: "planning", revision: -1}
		if err := s.savePreview(preview); err != nil {
			t.Fatal(err)
		}
		result, err := runEncoding(conn, nil, request(map[string]any{"mode": "getPreview", "id": preview.ID}), io.Discard)
		if err != nil || result.(*recordView).Status != runFailed || result.(*recordView).Error == "" {
			t.Fatalf("stale preview: %+v, %v", result, err)
		}

		preview.Status = "ready"
		for range 26 {
			preview.Operations = append(preview.Operations, &encodingOperation{Status: "ready", Savings: 10, Rule: encodingRule{Action: "resize"}})
		}
		for _, tc := range []struct{ page, length int }{{0, 25}, {2, 1}, {math.MaxInt, 0}} {
			view, err := previewView(conn, preview, tc.page)
			if err != nil || len(view.Operations) != tc.length || view.Pages != 2 || view.Total != 26 ||
				view.Counts["ready"] != 26 || view.ReadyActions["resize"] != 26 || view.EstimatedSavings != 260 {
				t.Fatalf("preview page %d: %+v, %v", tc.page, view, err)
			}
		}
	})
}
