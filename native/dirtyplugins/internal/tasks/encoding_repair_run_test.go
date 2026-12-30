package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// A check comes first; its repair takes only what it found, leaves out what is excluded and never repeats a file.
func TestRepairStartsFromACheck(t *testing.T) {
	stash := &fakeStash{}
	stash.install(t)
	database(t, func(conn *sql.Conn) {
		settings := repairRule(t, conn)
		s := encodingStore{conn: conn}
		start := func(mode, id string, more map[string]any) (string, error) {
			args := map[string]any{"mode": mode, "id": id}
			for key, value := range more {
				args[key] = value
			}
			result, err := runEncoding(conn, nil, request(args), io.Discard)
			if err != nil {
				return "", err
			}
			return result.(map[string]string)["id"], nil
		}
		finish := func(id string, statuses ...string) {
			t.Helper()
			run, err := s.run(id)
			if err != nil {
				t.Fatal(err)
			}
			if len(run.Operations) != len(statuses) {
				t.Fatalf("%d files, want %d", len(run.Operations), len(statuses))
			}
			for i, status := range statuses {
				run.Operations[i].Status = status
			}
			if _, err := run.transition(s.saveRun, runRunning); err != nil {
				t.Fatal(err)
			}
			if err := s.finishRun(run, runCompleted, ""); err != nil {
				t.Fatal(err)
			}
		}
		left := func(id string) int {
			t.Helper()
			result, err := runEncoding(conn, nil, request(map[string]any{"mode": "getRun", "id": id}), io.Discard)
			if err != nil {
				t.Fatal(err)
			}
			return result.(*recordView).Repairable
		}
		preview := &encodingPreview{ID: "list", Status: "ready", Settings: settings, revision: -1}
		for _, id := range []string{"1", "2", "3", "4"} {
			preview.Operations = append(preview.Operations, &encodingOperation{ID: "file-" + id, SceneID: id, FileID: id, Status: "ready", Rule: settings.Rules[0]})
		}
		if err := s.savePreview(preview); err != nil {
			t.Fatal(err)
		}
		if _, err := start("startRun", "list", nil); err == nil {
			t.Fatal("a repair starts without a check")
		}
		check, err := start("startRun", "list", map[string]any{"checkOnly": true})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := start("startRepair", check, nil); err == nil {
			t.Fatal("a repair starts while its check runs")
		}
		finish(check, "found", "found", "unchanged", "found")
		if left(check) != 3 {
			t.Fatalf("%d files to repair, want 3", left(check))
		}
		if _, err := start("startRepair", check, map[string]any{"expected": 2}); err == nil {
			t.Fatal("a repair takes files that the page did not list")
		}

		repair, err := start("startRepair", check, map[string]any{"excludedScenes": []string{"4"}, "expected": 3})
		if err != nil {
			t.Fatal(err)
		}
		run, err := s.run(repair)
		if err != nil || run.checkOnly() || !slices.EqualFunc(run.Operations, []string{"1", "2"}, func(op *encodingOperation, scene string) bool {
			return op.SceneID == scene && op.Status == "ready" && op.RepairID == ""
		}) {
			t.Fatalf("repair: %+v, %v", run, err)
		}
		if left(check) != 1 {
			t.Fatalf("files being repaired are offered again: %d", left(check))
		}
		if _, err := start("startRepair", check, nil); err == nil {
			t.Fatal("two repairs run at once")
		}
		finish(repair, "completed", runFailed)
		if left(check) != 2 {
			t.Fatalf("%d files left, want the failed and the excluded one", left(check))
		}
		if repair, err = start("startRepair", check, nil); err != nil {
			t.Fatal(err)
		}
		finish(repair, "completed", "unchanged")
		view, err := runEncoding(conn, nil, request(map[string]any{"mode": "getRun", "id": check}), io.Discard)
		if err != nil {
			t.Fatal(err)
		}
		if counts := view.(*recordView).Counts; counts["repaired"] != 2 || counts["unchanged"] != 2 || counts["found"] != 0 {
			t.Fatalf("a finished check shows what was repaired since: %v", counts)
		}
		if _, err := start("startRepair", check, nil); err == nil || left(check) != 0 {
			t.Fatalf("a repaired file is repaired again: %v", err)
		}
	})
	if !slices.ContainsFunc(stash.queued, func(task map[string]any) bool { return strings.Contains(string(mustJSON(task)), "worker") }) {
		t.Fatal("no work was queued")
	}
}

// What the preview already found is repaired from there, before or after the check that reads the other files.
func TestRepairStartsFromAPreview(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		settings := repairRule(t, conn)
		s := encodingStore{conn: conn}
		preview := &encodingPreview{ID: "list", Status: "ready", Settings: settings, ReadPace: 2, revision: -1}
		for i, status := range []string{"found", "ready", "found", "ready", "unchanged"} {
			id := string(rune('1' + i))
			preview.Operations = append(preview.Operations, &encodingOperation{ID: "file-" + id, SceneID: id, FileID: id, Status: status,
				Playable: status == "ready", Identity: &sourceIdentity{Size: 100}, Rule: settings.Rules[0]})
		}
		if err := s.savePreview(preview); err != nil {
			t.Fatal(err)
		}
		do := func(args map[string]any) any {
			t.Helper()
			result, err := runEncoding(conn, nil, request(args), io.Discard)
			if err != nil {
				t.Fatal(err)
			}
			return result
		}
		listed := func(repairable int) {
			t.Helper()
			view := do(map[string]any{"mode": "getPreview", "id": "list"}).(*recordView)
			if view.Repairable != repairable || view.Counts["found"] != repairable || view.CheckSeconds == nil || *view.CheckSeconds != 400 || view.Operations[0].Status != "found" {
				t.Fatalf("want %d to repair: %+v", repairable, view)
			}
		}
		scenes := func(id string) string {
			t.Helper()
			run, err := s.run(id)
			if err != nil {
				t.Fatal(err)
			}
			result := ""
			for _, op := range run.Operations {
				result += op.SceneID + op.Status + " "
			}
			return result
		}
		listed(2)
		repair := do(map[string]any{"mode": "startRepair", "id": "list", "excludedScenes": []string{"3"}}).(map[string]string)["id"]
		if got := scenes(repair); got != "1ready " {
			t.Fatalf("repaired %s", got)
		}
		listed(1)
		run, err := s.run(repair)
		if err != nil {
			t.Fatal(err)
		}
		run.Operations[0].Status = "completed"
		if _, err := run.transition(s.saveRun, runRunning); err != nil {
			t.Fatal(err)
		}
		if err := s.finishRun(run, runCompleted, ""); err != nil {
			t.Fatal(err)
		}
		listed(1)
		if view := do(map[string]any{"mode": "getPreview", "id": "list"}).(*recordView); view.Total != 5 || view.Counts["repaired"] != 1 {
			t.Fatalf("a repaired file stays in the list: %+v", view)
		}
		check := do(map[string]any{"mode": "startRun", "id": "list", "checkOnly": true}).(map[string]string)["id"]
		if got := scenes(check); got != "3found 2ready 4ready " {
			t.Fatalf("the check has %s", got)
		}
		if run, err = s.run(check); err != nil || run.ReadPace != 2 {
			t.Fatalf("the estimate is lost: %v, %v", run, err)
		}
		if view := do(map[string]any{"mode": "getRun", "id": check}).(*recordView); view.Checked != 0 || view.ToCheck != 2 || view.Repairable != 0 {
			t.Fatalf("a check counts what it reads: %+v", view)
		}
		if _, err := runEncoding(conn, nil, request(map[string]any{"mode": "startRepair", "id": "list"}), io.Discard); err == nil {
			t.Fatal("a preview is used twice")
		}
		for _, op := range run.Operations {
			op.Status = map[string]string{"2": "unchanged", "3": "found", "4": "found"}[op.SceneID]
		}
		if _, err := run.transition(s.saveRun, runRunning); err != nil {
			t.Fatal(err)
		}
		if err := s.finishRun(run, runCompleted, ""); err != nil {
			t.Fatal(err)
		}
		if view := do(map[string]any{"mode": "getRun", "id": check}).(*recordView); view.Repairable != 2 || view.Checked != 2 {
			t.Fatalf("both findings are repaired together: %+v", view)
		}
	})
}

// The preview's short trial says how long a check takes until the size of the files read does.
func TestCheckTellsTheTimeLeft(t *testing.T) {
	(&fakeStash{}).install(t)
	at := clock(t, time.Unix(1000, 0))
	database(t, func(conn *sql.Conn) {
		run := &encodingRun{ID: "check", Status: runRunning, Started: 1000, PausedSeconds: 60, ReadPace: 0.5, revision: -1}
		for _, size := range []int64{100, 300, 500, 100} {
			run.Operations = append(run.Operations, &encodingOperation{Status: "ready", CheckOnly: true, Playable: true, Identity: &sourceIdentity{Size: size}})
		}
		run.Operations[3].Status, run.Operations[3].Playable = "found", false // by the preview
		view := func(after time.Duration) *recordView {
			t.Helper()
			*at = time.Unix(1000, 0).Add(after)
			view, err := runView(conn, run, 1)
			if err != nil {
				t.Fatal(err)
			}
			return view
		}
		if early := view(90 * time.Second); early.FilesPerHour != nil || early.RemainingSeconds == nil || *early.RemainingSeconds != 420 {
			t.Fatalf("before any file was read: %v", early.RemainingSeconds)
		}
		run.ReadPace = 0
		if early := view(90 * time.Second); early.RemainingSeconds != nil {
			t.Fatalf("a guess without a trial: %d", *early.RemainingSeconds)
		}
		run.Operations[0].Status = "unchanged"
		if later := view(2 * time.Minute); later.RemainingSeconds == nil || *later.RemainingSeconds != 480 || *later.FilesPerHour != 60 {
			t.Fatalf("%v left, %v per hour", later.RemainingSeconds, later.FilesPerHour)
		} else if later.Checked != 1 || later.ToCheck != 3 {
			t.Fatalf("%d of %d checked", later.Checked, later.ToCheck)
		}
	})
}

// A preview answers the quick checks itself, and a healthy file is only skipped by later
// checks that look for nothing new.
func TestHealthyFilesAreSkippedForTheChecksTheyPassed(t *testing.T) {
	(&fakeStash{}).install(t)
	source := filepath.Join(t.TempDir(), "video.mkv")
	if err := os.WriteFile(source, []byte("video"), 0o600); err != nil {
		t.Fatal(err)
	}
	identity, err := identifyFile(source)
	if err != nil {
		t.Fatal(err)
	}
	quick, err := quickHash(source)
	if err != nil {
		t.Fatal(err)
	}
	media := &mediaInfo{Codec: "h264", Duration: 60, Streams: []mediaStream{{CodecType: "video", CodecName: "h264"}, {CodecType: "audio", CodecName: "aac"}}}
	rate := 4.0
	file := func(check string, skip ...string) *encodingOperation {
		return &encodingOperation{Status: "ready", FileID: "7", QuickHash: quick, Source: source, Identity: &identity, Media: media, Mbps: &rate,
			Rule: encodingRule{Action: "repair", Check: check, Skip: skip}}
	}
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		skipped := func(op *encodingOperation) bool {
			t.Helper()
			var healthy completedEncoding
			if _, err := getRecord(conn, recordCompleted, op.skipKey(), &healthy); err != nil {
				t.Fatal(err)
			}
			return op.recall(healthy)
		}
		look := func(op *encodingOperation) {
			t.Helper()
			planner := previewPlanner{encodingStore: s, batch: []*encodingOperation{op}}
			if err := planner.look(context.Background()); err != nil {
				t.Fatal(err)
			}
		}
		wma := file("quick", "jumps", "ending")
		wma.Media = &mediaInfo{Codec: "h264", Duration: 60, Streams: []mediaStream{{CodecType: "video", CodecName: "h264"}, {CodecType: "audio", CodecName: "wmav2"}}}
		if look(wma); wma.Status != "found" || wma.Reason != "Browsers cannot play its audio" || wma.Playable {
			t.Fatalf("a preview shows what is quick to see: %+v", wma)
		}
		sound := file("quick", "jumps", "ending", "audio", "picture")
		if look(sound); sound.Status != "unchanged" || sound.Reason != noDamage {
			t.Fatalf("one quick check: %+v", sound)
		}
		both := file("quick", "jumps", "ending", "audio")
		if skipped(file("quick", "jumps", "ending", "audio")) || !skipped(file("quick", "jumps", "ending", "audio", "picture")) {
			t.Fatal("a file must be skipped for the checks it passed, and only for them")
		}
		if skipped(both) || !both.Playable {
			t.Fatalf("a quick check it has passed is not repeated: %+v", both)
		}
		both.Playable = false
		if look(both); both.Status != "ready" || !both.Playable {
			t.Fatalf("the picture still has to be checked: %+v", both)
		}
		if skipped(file("quick", "jumps", "ending", "audio")) {
			t.Fatal("a quick look does not stand for the full read")
		}
		record, err := s.healthy(both, both.Rule.passes())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := putRecord(conn, recordCompleted, both.skipKey(), record, anyRevision); err != nil {
			t.Fatal(err)
		}
		if !skipped(file("quick", "jumps", "ending", "audio")) || skipped(file("", "jumps", "ending", "audio")) {
			t.Fatal("key pictures do not stand for every frame")
		}
		if changed := file("quick", "jumps", "ending", "audio"); skipped(func() *encodingOperation { changed.QuickHash = "other"; return changed }()) {
			t.Fatal("a changed file is skipped")
		}
		edited := file("quick", "jumps", "ending", "audio")
		edited.Identity = &sourceIdentity{Size: identity.Size, Mtime: identity.Mtime + 1}
		if skipped(edited) {
			t.Fatal("a file that was only changed in the middle is skipped")
		}
		silent := file("quick", "sound", "audio", "picture")
		silent.FileID = "8"
		if look(silent); silent.Status != "blocked" || silent.Playable || skipped(func() *encodingOperation { silent.Status = "ready"; return silent }()) {
			t.Fatalf("a check without an answer counts as passed: %+v", silent)
		}
	})
}

// Failed files were not checked, and their speed says nothing about the others.
func TestFailedChecksDoNotCountAsChecked(t *testing.T) {
	run := &encodingRun{Status: runRunning, Started: 1000}
	for _, status := range []string{runFailed, runFailed, "unchanged", "ready"} {
		run.Operations = append(run.Operations, &encodingOperation{Status: status, CheckOnly: true, Identity: &sourceIdentity{Size: 100}})
	}
	if read, all := run.checkProgress(); read != 1 || all != 4 {
		t.Errorf("%d of %d checked", read, all)
	}
	if perHour, left := run.pace(1060); *perHour != 60 || *left != 60 {
		t.Errorf("%v files per hour, %d s left", *perHour, *left)
	}
}

// The run history is polled, so it reads the states of the runs only.
func TestRunHistoryReadsNoFiles(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		list := func() runSummary {
			t.Helper()
			runs, err := listRuns(conn)
			if err != nil || len(runs) != 1 {
				t.Fatalf("%v, %v", runs, err)
			}
			return runs[0]
		}
		run := &encodingRun{ID: "run", Status: runRunning, Operations: []*encodingOperation{{Status: "completed", AddedBytes: 5, Identity: &sourceIdentity{Size: 9}}}, revision: -1}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if got := list(); got.Status != runRunning {
			t.Fatalf("active: %+v", got)
		}
		run.Status, run.FileAction = runCompleted, &fileAction{Status: "running"}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if got := list(); !got.FileAction {
			t.Fatalf("a file action holds the files: %+v", got)
		}
		run.FileAction.Status = "completed"
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if _, err := conn.ExecContext(ctx(), "UPDATE dirty_tasks_encoding_records SET value_json='unreadable' WHERE kind=?", recordRunFiles); err != nil {
			t.Fatal(err)
		}
		if got := list(); got.ID != "run" || got.Status != runCompleted || got.FileAction || got.Counts["completed"] != 1 || got.OriginalBytes != 9 {
			t.Fatalf("finished: %+v", got)
		}
	})
}

// A scene's other file may have been repaired since the preview.
func TestRepairNeedsOnlyItsOwnFile(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, _ map[string]any, target any) error {
		scene := `{"id":"1","files":[{"id":"7","path":"a.mkv"},{"id":"9","path":"b-repaired.mkv"}]}`
		return json.Unmarshal([]byte(`{"findScene":`+scene+`,"findScenes":{"count":`+map[bool]string{true: "0", false: "1"}[strings.Contains(query, "findScene(")]+`}}`), target)
	}
	database(t, func(conn *sql.Conn) {
		for action, allowed := range map[string]bool{"repair": true, "resize": false} {
			save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{map[string]any{"id": "r", "name": "R", "enabled": true,
				"action": action, "width": 1920, "height": 1080, "quality": "balanced", "codec": "h264", "encoder": "cpu", "format": "allow"}}}})
			settings, err := readEncodingSettings(conn)
			if err != nil {
				t.Fatal(err)
			}
			run := &encodingRun{Settings: settings, RulesDigest: rulesDigest(settings.Rules)}
			op := &encodingOperation{SceneID: "1", FileID: "7", Source: "a.mkv", SceneFiles: []string{"7", "8"}, Rule: settings.Rules[0]}
			if err := (encodingStore{conn: conn}).revalidateScene(run, op); (err == nil) != allowed {
				t.Errorf("%s: %v", action, err)
			}
		}
	})
}
