package tasks

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

// recordKeys lists the stored records of some kinds, with their revision.
func recordKeys(t *testing.T, conn *sql.Conn, kinds ...string) map[string]int64 {
	t.Helper()
	rows, err := conn.QueryContext(ctx(), "SELECT kind, id, revision FROM dirty_tasks_encoding_records")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := map[string]int64{}
	for rows.Next() {
		var kind, id string
		var revision int64
		if err := rows.Scan(&kind, &id, &revision); err != nil {
			t.Fatal(err)
		}
		if len(kinds) == 0 || slices.Contains(kinds, kind) {
			found[kind+" "+id] = revision
		}
	}
	return found
}

// plannedFile is an operation with all that a preview found out about its file.
func plannedFile(id int, rule encodingRule) *encodingOperation {
	return &encodingOperation{ID: digest(id)[:32], SceneID: fmt.Sprint(id), FileID: fmt.Sprint(id), Title: "Scene " + digest(id)[:9], Rule: rule,
		Source: "/library/studio/" + digest(id)[:20] + ".mp4", Destination: "/library/studio/" + digest(id)[:20] + "-repaired.mp4", Status: "ready",
		SceneFiles: []string{fmt.Sprint(id)}, QuickHash: digest([]any{id, "quick"}), ActionKey: rule.actionKey(), Muxer: "mp4", Dimensions: []int{1920, 1080},
		Identity: &sourceIdentity{Size: int64(1e9 + id*7919), Mtime: int64(1.7e18 + id*7919), Device: "1", Inode: json.Number(fmt.Sprint(id * 104729))},
		Media: &mediaInfo{Width: 1920, Height: 1080, Duration: 1800 + float64(id), FPS: 29.97, Bitrate: 5e6, Codec: "h264", Streams: []mediaStream{
			{CodecType: "video", CodecName: "h264", CodecTagString: "avc1", Width: 1920, Height: 1080, BitRate: fmt.Sprint(5000000 + id), AvgFrameRate: "30000/1001",
				PixFmt: "yuv420p", StartTime: "0.000000", Duration: fmt.Sprintf("%d.120000", 1800+id), NbFrames: fmt.Sprint(54000 + id*30), Tags: map[string]string{"language": "und", "handler_name": "VideoHandler"}},
			{Index: 1, CodecType: "audio", CodecName: "aac", CodecTagString: "mp4a", Channels: 2, BitRate: "128000", AvgFrameRate: "0/0", StartTime: "0.000000",
				Duration: fmt.Sprintf("%d.100000", 1800+id), NbFrames: fmt.Sprint(84000 + id*43), Tags: map[string]string{"language": "und", "handler_name": "SoundHandler"}},
		}}}
}

func repairRule(t *testing.T, conn *sql.Conn) encodingSection {
	t.Helper()
	save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{map[string]any{"id": "fix", "name": "Fix", "enabled": true,
		"action": "repair", "quality": "balanced", "codec": "h264", "encoder": "cpu", "format": "allow"}}}})
	settings, err := readEncodingSettings(conn)
	if err != nil {
		t.Fatal(err)
	}
	return settings
}

// A finished file rewrites the state of its run and its own few files, nothing else.
func TestRunSavesOnlyWhatChanged(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		settings := repairRule(t, conn)
		run := &encodingRun{ID: "run", Status: runRunning, Settings: settings, revision: -1}
		for id := range 23 {
			run.Operations = append(run.Operations, plannedFile(id, settings.Rules[0]))
		}
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if parts := recordKeys(t, conn, recordRunFiles); len(parts) != 5 {
			t.Fatalf("files are stored in %d records", len(parts))
		}
		run.Operations[7].Status, run.Operations[7].Reason = "unchanged", noDamage
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		want := map[string]int64{"run run": 1, "runFiles run:000000": 0, "runFiles run:000001": 1, "runFiles run:000002": 0, "runFiles run:000003": 0, "runFiles run:000004": 0}
		if got := recordKeys(t, conn, recordRun, recordRunFiles); !reflect.DeepEqual(got, want) {
			t.Fatalf("saved %v, want %v", got, want)
		}
		again, err := s.run("run")
		if err != nil || !slices.EqualFunc(again.Operations, run.Operations, func(a, b *encodingOperation) bool { return string(mustJSON(a)) == string(mustJSON(b)) }) {
			t.Fatalf("a run is not read as it was saved: %v", err)
		}
		// The copy of another session is refused, as is the older one after it.
		again.Operations[0].Status = runFailed
		if err := s.saveRun(again); err != nil {
			t.Fatal(err)
		}
		if err := s.saveRun(run); err != errChangedElsewhere {
			t.Fatalf("an older copy overwrites a newer one: %v", err)
		}
	})
}

// A finished run keeps what became of each file, what its file actions compare and what a repair starts from.
func TestFinishedRunKeepsOnlyResults(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		settings := repairRule(t, conn)
		run := &encodingRun{ID: "run", Status: runRunning, Settings: settings, revision: -1}
		statuses := []string{"unchanged", runFailed, "found", "completed", "ready"}
		for id, status := range statuses {
			op := plannedFile(id, settings.Rules[0])
			op.Status, op.Reason, op.CheckOnly = status, "Reason "+status, true
			run.Operations = append(run.Operations, op)
		}
		found, done := *run.Operations[2], run.Operations[3]
		done.OutputFileID, done.OutputHash, done.SourceHash, done.OutputSize, done.AddedBytes = "90", "output", "source", 9, 9
		done.Media.Streams = append(done.Media.Streams, mediaStream{CodecType: "data", CodecName: "bin_data", CodecTagString: "gpmd"})
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if err := s.request(recordPause, run.ID); err != nil {
			t.Fatal(err)
		}
		if err := s.reportEncoding(run.ID, "Preparing files"); err != nil {
			t.Fatal(err)
		}
		if err := s.finishRun(run, runCancelled, ""); err != nil {
			t.Fatal(err)
		}
		if left := recordKeys(t, conn, recordProgress, recordPause, recordCancel); len(left) != 0 {
			t.Fatalf("a finished run leaves %v", left)
		}
		stored, err := s.run(run.ID)
		if err != nil {
			t.Fatal(err)
		}
		for i, op := range stored.Operations {
			if i == 2 || i == 3 {
				continue
			}
			want := map[int]string{0: "unchanged", 1: runFailed, 4: runCancelled}[i]
			if op.Status != want || op.Reason == "" || op.Title == "" || op.Source == "" || op.Rule.Name != "Fix" {
				t.Fatalf("the result of file %d is lost: %+v", i, op)
			}
			if op.Media != nil || op.Identity != nil || op.QuickHash != "" || op.ActionKey != "" || op.Destination != "" || op.SceneFiles != nil {
				t.Fatalf("file %d keeps more than its result: %+v", i, op)
			}
		}
		if string(mustJSON(stored.Operations[2])) != string(mustJSON(&found)) {
			t.Fatalf("a repair cannot start from %+v", stored.Operations[2])
		}
		op := stored.Operations[3]
		if op.OutputFileID != "90" || op.OutputHash != "output" || op.SourceHash != "source" || op.Identity == nil || op.Media.Duration == 0 || !op.dropsData() {
			t.Fatalf("file actions miss what they compare: %+v", op)
		}
		if len(op.Media.Streams) != 1 || op.QuickHash != "" || op.ActionKey != "" {
			t.Fatalf("an encoded file keeps more than its result: %+v", op)
		}
	})
}

// Only the current preview is kept, until it is cancelled, discarded or used.
func TestOnePreviewIsKept(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		settings := repairRule(t, conn)
		do := func(args map[string]any) (any, error) { return runEncoding(conn, nil, request(args), io.Discard) }
		start := func() string {
			t.Helper()
			result, err := do(map[string]any{"mode": "preview"})
			if err != nil {
				t.Fatal(err)
			}
			return result.(map[string]string)["id"]
		}
		kept := func(want ...string) {
			t.Helper()
			got := recordKeys(t, conn, recordPreview, recordProgress, recordCancel)
			if len(got) != len(want) {
				t.Fatalf("kept %v, want %v", got, want)
			}
			for _, key := range want {
				if _, found := got[key]; !found {
					t.Fatalf("kept %v, want %v", got, want)
				}
			}
		}
		first := start()
		if err := s.reportEncoding(first, "Looking"); err != nil {
			t.Fatal(err)
		}
		second := start()
		kept("currentPreview " + second)
		if _, err := do(map[string]any{"mode": "plan", "id": first}); err != nil {
			t.Fatal("the task of a replaced preview fails:", err)
		}
		if view, err := do(map[string]any{"mode": "getPreview", "id": first}); view != nil || err != nil {
			t.Fatalf("a replaced preview is shown: %v, %v", view, err)
		}
		if err := s.checkPreviewCancellation(first); err != errPreviewCancelled {
			t.Fatal("a replaced preview goes on:", err)
		}
		if _, err := do(map[string]any{"mode": "cancelPreview", "id": second}); err != nil {
			t.Fatal(err)
		}
		if _, err := do(map[string]any{"mode": "plan", "id": second}); err != nil {
			t.Fatal(err)
		}
		kept()
		if _, err := do(map[string]any{"mode": "startRun", "id": second, "checkOnly": true}); err == nil || !strings.Contains(err.Error(), "Press Run…") {
			t.Fatal("a cancelled preview starts a run:", err)
		}

		preview := &encodingPreview{ID: "ready", Status: "ready", Settings: settings, Operations: []*encodingOperation{plannedFile(1, settings.Rules[0])}, revision: -1}
		if err := s.savePreview(preview); err != nil {
			t.Fatal(err)
		}
		if latest, err := do(map[string]any{"mode": "latestPreview"}); err != nil || latest.(map[string]string)["id"] != "ready" {
			t.Fatalf("latest: %v, %v", latest, err)
		}
		if _, err := do(map[string]any{"mode": "startRun", "id": "ready", "checkOnly": true}); err != nil {
			t.Fatal(err)
		}
		kept()
		preview.revision = -1
		if err := s.savePreview(preview); err != nil {
			t.Fatal(err)
		}
		if _, err := do(map[string]any{"mode": "discardPreview", "id": "ready"}); err != nil {
			t.Fatal(err)
		}
		kept()
	})
}

// The records of earlier versions are read as they are; the next preview deletes or reduces them and shrinks the file.
func TestEarlierRecordsAreTidied(t *testing.T) {
	(&fakeStash{}).install(t)
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		settings := repairRule(t, conn)
		put := func(kind, id string, value any, updated string) {
			t.Helper()
			if err := recordTable(conn); err != nil {
				t.Fatal(err)
			}
			if _, err := conn.ExecContext(ctx(), "INSERT INTO dirty_tasks_encoding_records VALUES (?, ?, 4, ?, ?)", kind, id, string(mustJSON(value)), updated); err != nil {
				t.Fatal(err)
			}
		}
		old := func(id, status string) map[string]any {
			var files []*encodingOperation
			for i := range 400 {
				op := plannedFile(i, settings.Rules[0])
				if op.CheckOnly = true; terminal(status) {
					op.Status, op.Reason = "unchanged", noDamage
				}
				files = append(files, op)
			}
			return map[string]any{"id": id, "status": status, "created": 5, "settings": settings, "operations": files}
		}
		put("preview", "used", old("used", "ready"), "2026-01-01")
		put("run", "newer", old("newer", runCompleted), "2026-01-03")
		put("run", "older", old("older", runCancelled), "2026-01-02")
		put("run", "paused", old("paused", runPaused), "2026-01-01")
		put("runSummary", "newer", map[string]any{"revision": 4}, "2026-01-03")
		put(recordControl, "active", activeEncoding{"paused"}, "2026-01-01")
		put(recordControl, "pending:scan", map[string]any{"trigger": "job", "scenes": []int{1}}, "2026-01-01")
		put("trigger", "job", activeEncoding{"older"}, "2026-01-01")
		put(recordCompleted, "healthy", completedEncoding{Skip: noDamage}, "2026-01-01")
		put(recordGenerated, "40", map[string]string{"runId": "older"}, "2026-01-01")
		for _, id := range []string{"newer", "paused", "used"} {
			put(recordProgress, id, progressRecord{ID: id}, "2026-01-01")
		}
		history := func() string {
			t.Helper()
			runs, err := listRuns(conn)
			if err != nil {
				t.Fatal(err)
			}
			text := ""
			for _, run := range runs {
				text += fmt.Sprintf("%s %s %v %v; ", run.ID, run.Status, run.CheckOnly, run.Created)
			}
			return text
		}
		before := history()
		if before != "newer completed true 5; older cancelled true 5; paused paused true 5; " {
			t.Fatalf("the history of an earlier version: %s", before)
		}
		size := func() (pages int64) {
			t.Helper()
			if err := conn.QueryRowContext(ctx(), "SELECT page_count FROM pragma_page_count").Scan(&pages); err != nil {
				t.Fatal(err)
			}
			return pages
		}
		large := size()

		if err := acquire(conn, "encoding", "paused"); err != nil {
			t.Fatal(err)
		}
		if err := s.tidy(); err != nil || recordKeys(t, conn)["preview used"] != 4 {
			t.Fatalf("records are deleted while a run works: %v", err)
		}
		if err := deleteReservation(conn, reservation{"encoding", "paused"}); err != nil {
			t.Fatal(err)
		}
		if err := s.tidy(); err != nil {
			t.Fatal(err)
		}
		want := map[string]int64{"run newer": 5, "run older": 5, "run paused": 4, "runFiles newer:000000": 0, "runFiles newer:000001": 0,
			"runFiles older:000000": 0, "runFiles older:000001": 0, "control active": 4, "completed healthy": 4, "generated 40": 4, "progress paused": 4}
		if got := recordKeys(t, conn); !reflect.DeepEqual(got, want) {
			t.Fatalf("left %v, want %v", got, want)
		}
		if after := history(); after != before {
			t.Fatalf("the history changed to %s", after)
		}
		if small := size(); small > large/2 {
			t.Fatalf("the file has %d pages, had %d", small, large)
		}
		run, err := s.run("newer")
		if err != nil || len(run.Operations) != 400 || run.Operations[399].Reason != noDamage {
			t.Fatalf("results are lost: %v", err)
		}
		if run, err = s.run("paused"); err != nil || len(run.Operations) != 400 || run.Operations[0].Media == nil {
			t.Fatalf("a paused run cannot go on: %v", err)
		}
		run.Operations[0].Status = "unchanged"
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		if again, err := s.run("paused"); err != nil || len(again.Operations) != 400 || again.Operations[0].Status != "unchanged" {
			t.Fatalf("a run of an earlier version is saved wrong: %v", err)
		}
	})
}

// A check of many files writes about as much as it finds out, not its whole list each time.
func TestCheckWritesLittle(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		s := encodingStore{conn: conn}
		settings := repairRule(t, conn)
		if _, err := conn.ExecContext(ctx(), "PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
			t.Fatal(err)
		}
		const files = 300
		run := &encodingRun{ID: "run", Status: runRunning, Settings: settings, revision: -1}
		for id := range files {
			op := plannedFile(id, settings.Rules[0])
			op.CheckOnly = true
			run.Operations = append(run.Operations, op)
		}
		started := time.Now()
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		written := func() int64 { // every page written since, as the write-ahead log keeps them all
			t.Helper()
			var busy, pages, moved int64
			if err := conn.QueryRowContext(ctx(), "PRAGMA wal_checkpoint(PASSIVE)").Scan(&busy, &pages, &moved); err != nil {
				t.Fatal(err)
			}
			return pages * 4096
		}
		list := written()
		batch := &encodingBatch{encodingStore: s, active: map[string]activeEncodingFile{}}
		total := list
		for id, op := range run.Operations {
			op.Status = "encoding"
			if err := s.saveRun(run); err != nil {
				t.Fatal(err)
			}
			op.Status, op.Reason = "unchanged", noDamage
			if err := s.saveRunAnd(run, func() error { return batch.remember(encodingWork{batch: batch, op: op, skip: noDamage}) }); err != nil {
				t.Fatal(err)
			}
			if id%100 == 99 { // the log starts again once all of it is in the database
				total += written()
				if _, err := conn.ExecContext(ctx(), "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
					t.Fatal(err)
				}
			}
		}
		run.Status = runCompleted
		if err := s.saveRun(run); err != nil {
			t.Fatal(err)
		}
		var kept int64
		if err := conn.QueryRowContext(ctx(), "SELECT sum(length(value_json)) FROM dirty_tasks_encoding_records WHERE kind IN (?, ?)", recordRun, recordRunFiles).Scan(&kept); err != nil {
			t.Fatal(err)
		}
		t.Logf("%d files: list %.2f MB, whole check %.1f MB written, %.0f KB kept, %v", files, float64(list)/1e6, float64(total)/1e6, float64(kept)/1e3, time.Since(started))
		if total > files*40e3 || kept > files*100 {
			t.Fatalf("a check of %d files writes %d bytes and keeps %d", files, total, kept)
		}
	})
}
