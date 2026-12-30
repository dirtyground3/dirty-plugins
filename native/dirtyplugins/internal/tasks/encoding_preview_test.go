package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

func syntheticEncodingMedia(t *testing.T) (ffmpeg, ffprobe, source string) {
	t.Helper()
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("FFmpeg is unavailable")
	}
	ffprobe, err = exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("ffprobe is unavailable")
	}
	dir := realTempDir(t)
	source = filepath.Join(dir, "test pattern.mp4")
	if out, err := exec.Command(ffmpeg, "-hide_banner", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
		"-t", "1", "-c:v", "mpeg4", "-threads", "1", source).CombinedOutput(); err != nil {
		t.Fatalf("make test media: %v: %s", err, out)
	}
	return ffmpeg, ffprobe, source
}

func TestEncodingPreviewWithSyntheticMedia(t *testing.T) {
	ffmpeg, ffprobe, source := syntheticEncodingMedia(t)
	dir := filepath.Dir(source)
	original, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	scenes := []encodingScene{
		{ID: "1", Title: "Test pattern", Files: []encodingFile{{ID: "10", Path: source}}},
		{ID: "2", Files: []encodingFile{{ID: "20", Path: filepath.Join(dir, "missing-shared.mp4")}}},
		{ID: "3", Files: []encodingFile{{ID: "20", Path: filepath.Join(dir, "missing-shared.mp4")}}},
		{ID: "4", Files: []encodingFile{{ID: "40", Path: filepath.Join(dir, "missing-generated.mp4")}}},
	}
	previous := call
	t.Cleanup(func() { call = previous })
	var queued string
	destination := ""
	var queuedModes []string
	attached := false
	var selectors []string
	call = func(_ *stash.Connection, query string, args map[string]any, target any) error {
		var data any
		switch {
		case strings.Contains(query, "runPluginTask"):
			values := args["args"].(map[string]any)
			if values["task"] != "encoding" {
				t.Fatalf("wrong encoding task: %v", values)
			}
			queuedModes = append(queuedModes, values["mode"].(string))
			queued = values["id"].(string)
			data = map[string]string{"runPluginTask": "99"}
		case strings.Contains(query, "metadataScan"):
			input := args["input"].(map[string]any)
			destination = input["paths"].([]string)[0]
			output, err := os.Stat(destination)
			if err != nil {
				t.Fatal("Scan requested before publication:", err)
			}
			if output.Size() <= 0 {
				t.Fatal("Published output is empty")
			}
			data = map[string]string{"metadataScan": "100"}
		case strings.Contains(query, "sceneMerge"):
			input := args["input"].(map[string]any)
			if input["destination"] != "1" || !slices.Equal(input["source"].([]string), []string{"9"}) {
				t.Fatalf("unexpected merge: %v", input)
			}
			attached = true
			data = map[string]any{"sceneMerge": map[string]string{"id": "1"}}
		case strings.Contains(query, "scene_filter:$scene,filter:{per_page:2}"):
			info, err := os.Stat(destination)
			if err != nil {
				t.Fatal(err)
			}
			file := encodingFile{ID: "90", Path: destination, Size: info.Size(), Width: 160, Height: 120}
			data = map[string]any{"findScenes": map[string]any{"count": 1, "scenes": []encodingScene{{ID: "9", Files: []encodingFile{file}}}}}
		case strings.Contains(query, "DirtyTasksSharedFiles"):
			data = map[string]any{"findScenes": map[string]any{"scenes": scenes[1:3]}}
		case strings.Contains(query, "s1:findScene(id:1)"):
			data = map[string]any{"s1": scenes[0]}
		case strings.Contains(query, "findScene(id:"):
			files := []encodingFile{{ID: "10", Path: source, Size: int64(len(original)), Width: 320, Height: 240}}
			if attached {
				info, err := os.Stat(destination)
				if err != nil {
					t.Fatal(err)
				}
				files = append(files, encodingFile{ID: "90", Path: destination, Size: info.Size(), Width: 160, Height: 120})
			}
			data = map[string]any{"findScene": encodingScene{ID: "1", Files: files}, "findScenes": map[string]int{"count": 0}}
		case strings.Contains(query, "findScenes") && strings.Contains(query, "{count}"):
			data = map[string]any{"findScenes": map[string]int{"count": 1}}
		case strings.Contains(query, "findScenes"):
			filter := args["filter"].(map[string]any)
			if filter["per_page"] != 100 || filter["page"] != 1 || filter["sort"] != "id" {
				t.Fatalf("wrong paging: %v", filter)
			}
			selector, _ := filter["q"].(string)
			selectors = append(selectors, selector)
			data = map[string]any{"findScenes": map[string]any{"scenes": scenes}}
		case strings.Contains(query, "configuration"):
			data = map[string]any{"configuration": map[string]any{"general": map[string]string{"ffmpegPath": ffmpeg, "ffprobePath": ffprobe}}}
		default:
			t.Fatalf("unexpected GraphQL request: %s", query)
		}
		return json.Unmarshal(mustJSON(data), target)
	}
	database(t, func(conn *sql.Conn) {
		rule := func(id string, width int) map[string]any {
			return map[string]any{"id": id, "name": id, "enabled": true, "action": "resize", "width": width, "height": 120,
				"format": "keep", "codec": "h264", "encoder": "cpu", "quality": "balanced",
				"condition": map[string]any{"find": map[string]any{"q": id}}}
		}
		save(t, conn, map[string]any{"encoding": map[string]any{"rules": []any{rule("first", 160), rule("second", 120)}}})
		if _, err := putRecord(conn, recordGenerated, "40", map[string]string{"runId": "earlier"}, -1); err != nil {
			t.Fatal(err)
		}
		operation := func(mode, id string) any {
			t.Helper()
			result, err := runEncoding(conn, nil, request(map[string]any{"mode": mode, "id": id}), io.Discard)
			if err != nil {
				t.Fatal(mode, err)
			}
			return result
		}
		id := operation("preview", "").(map[string]string)["id"]
		if id == "" || id != queued {
			t.Fatalf("wrong preview ID: %q, task %q", id, queued)
		}
		operation("plan", id)
		view := operation("getPreview", id).(*recordView)
		if view.Status != "ready" || view.Total != 3 || view.Counts["ready"] != 1 || view.Counts["blocked"] != 1 || view.Counts["unchanged"] != 1 {
			t.Fatalf("unexpected preview: %+v", view)
		}
		ready := view.Operations[0]
		if ready.Rule.ID != "first" || !slices.Equal(ready.Dimensions, []int{160, 120}) ||
			ready.Media.Width != 320 || ready.Media.Height != 240 || ready.Media.Bitrate <= 0 ||
			ready.Destination == nil || !strings.HasSuffix(*ready.Destination, ".mp4") ||
			*view.Operations[1].Reason != "Scene has files shared with another scene" {
			t.Fatalf("wrong operations: %+v", view.Operations)
		}
		if !slices.Equal(selectors, []string{"first", "second"}) {
			t.Fatalf("a preview must ask only for each rule's scenes, in order: %v", selectors)
		}
		if _, err := os.Stat(*ready.Destination); !os.IsNotExist(err) {
			t.Fatalf("preview created output: %v", err)
		}
		if contents, err := os.ReadFile(source); err != nil || !slices.Equal(contents, original) {
			t.Fatal("preview changed the original", err)
		}

		s := encodingStore{conn: conn}
		preview, err := s.preview(id)
		if err != nil {
			t.Fatal(err)
		}
		op := preview.Operations[0]
		previous := completedEncoding{ActionKey: op.ActionKey, QuickHash: op.QuickHash, NotSmaller: true}
		if _, err := putRecord(conn, recordCompleted, op.completedKey(), previous, -1); err != nil {
			t.Fatal(err)
		}
		id = operation("preview", "").(map[string]string)["id"]
		operation("plan", id)
		view = operation("getPreview", id).(*recordView)
		if view.Status != "ready" || *view.Operations[0].Reason != "Would not get smaller with these settings" {
			t.Fatalf("preview ignored prior outcome: %+v", view)
		}

		id = operation("preview", "").(map[string]string)["id"]
		operation("cancelPreview", id)
		operation("plan", id)
		if view := operation("getPreview", id); view != nil {
			t.Fatalf("a cancelled preview stays: %+v", view)
		}

		// Complete the earlier approved resize. The completed cache entry
		// above exercised preview deduplication and is replaced on attachment.
		preview.revision = -1
		if err := s.savePreview(preview); err != nil {
			t.Fatal(err)
		}
		runID := operation("startRun", preview.ID).(map[string]string)["id"]
		if view := operation("worker", runID).(*recordView); view.Status != runReconciling {
			t.Fatalf("worker stopped before attachment: %+v, operations %+v", view, view.Operations)
		}
		if destination != op.Destination {
			t.Fatalf("Scan did not receive the journaled output: %q, want %q", destination, op.Destination)
		}
		output, err := probeFile(context.Background(), ffprobe, destination, "normal", true)
		if err != nil || output.Width != 160 || output.Height != 120 {
			t.Fatalf("published output: %+v, %v", output, err)
		}
		if view := operation("finalize", runID).(*recordView); view.Status != runQueued || view.Counts["completed"] != 1 || !attached {
			t.Fatalf("attachment: %+v", view)
		}
		if view := operation("worker", runID).(*recordView); view.Status != runCompleted || view.AddedBytes <= 0 {
			t.Fatalf("completed run: %+v", view)
		}
		if expected := []string{"worker", "finalize", "worker"}; !slices.Equal(queuedModes[len(queuedModes)-3:], expected) {
			t.Fatalf("wrong worker handoff: %v", queuedModes)
		}
		if stored, err := s.run(runID); err != nil || stored.Operations[0].OutputFileID != "90" || !missingPath(stored.Operations[0].Output) {
			t.Fatalf("run journal or temporary cleanup incomplete: %+v, %v", stored, err)
		}
		if contents, err := os.ReadFile(source); err != nil || !slices.Equal(contents, original) {
			t.Fatal("encoding changed the original", err)
		}
	})
}

func TestEncodingVisualQualitySearch(t *testing.T) {
	ffmpeg, ffprobe, source := syntheticEncodingMedia(t)
	filters, err := exec.Command(ffmpeg, "-hide_banner", "-filters").CombinedOutput()
	if err != nil || !strings.Contains(string(filters), "libvmaf") {
		t.Skip("FFmpeg does not provide libvmaf")
	}
	info, err := probeFile(context.Background(), ffprobe, source, "normal", true)
	if err != nil {
		t.Fatal(err)
	}
	var rule encodingRule
	if err := decodeJSON([]byte(`{"codec":"h264","encoder":"cpu","quality":"visual","vmaf":90}`), &rule); err != nil {
		t.Fatal(err)
	}
	op := &encodingOperation{ID: "sample", Rule: rule, Encoder: "libx264", Media: info, Source: source, Dimensions: []int{160, 120}}
	op.Output = op.temporaryOutput()
	limits, err := loadEncodingLimits(encodingSection{})
	if err != nil {
		t.Fatal(err)
	}
	work := encodingWork{op: op, batch: &encodingBatch{tools: encodingTools{ffmpeg, ffprobe}, limits: limits,
		budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}}
	result, err := work.searchQuality(context.Background())
	if err != nil || !result.Reached || result.VMAF < 90 || result.Mbps <= 0 {
		t.Fatalf("visual quality: %+v, %v", result, err)
	}
	if !missingPath(op.Output + ".quality") {
		t.Fatal("quality search left temporary clips behind")
	}
}

// Sources that differ only in their extension or far into a long name need outputs of their own.
func TestOutputNamesAreDistinct(t *testing.T) {
	dir := t.TempDir()
	long := strings.Repeat("a", 200)
	seen := map[string]string{}
	for _, name := range []string{"clip.avi", "clip.wmv", "clip.mp4", long + "1.mp4", long + "2.mp4", strings.Repeat("é", 120) + ".mp4"} {
		op := &encodingOperation{Status: "ready", Source: filepath.Join(dir, name),
			Rule: encodingRule{Action: "resize", Codec: "h264", Quality: "balanced", Format: "allow", Width: 320, Height: 180},
			Media: &mediaInfo{Width: 640, Height: 360, Duration: 30, Codec: "h264", Bitrate: 8000000,
				Streams: []mediaStream{{CodecType: "video", CodecName: "h264"}}}}
		if err := op.setRecipe(); err != nil {
			t.Fatal(name, err)
		}
		if other := seen[op.Destination]; other != "" {
			t.Errorf("%s and %s would both become %s", other, name, op.Destination)
		}
		seen[op.Destination] = name
		if output := filepath.Base(op.Destination); filenameLimit(runtime.GOOS, 0, dir).fit(output, "") != output || output[:4] != name[:4] ||
			!strings.Contains(output, ".dirtytasks-h264-320x180-") {
			t.Errorf("%s becomes %s", name, op.Destination)
		}
	}
}

func TestEncodingRecipeStreamCompatibility(t *testing.T) {
	dir := t.TempDir()
	video := mediaStream{CodecType: "video", CodecName: "h264", AvgFrameRate: "30000/1001", StartTime: "0.0"}
	audio := mediaStream{CodecType: "audio", CodecName: "wmav2"}
	rule := encodingRule{Action: "reencode", Audio: "only", Format: "allow"}
	info := &mediaInfo{Width: 1920, Height: 1080, Duration: 30, Codec: video.CodecName, Bitrate: 8000000, Streams: []mediaStream{video, audio}}
	op := &encodingOperation{Status: "ready", Source: filepath.Join(dir, "original.wmv"), Rule: rule, Media: info}
	if err := op.setRecipe(); err != nil || op.Status != "ready" || op.Muxer != "mp4" || *op.Mbps != 8 || outputCodec(audio, rule) != "aac" {
		t.Fatalf("WMA conversion recipe: %+v, %v", op, err)
	}
	info.Streams = append(info.Streams, mediaStream{CodecType: "subtitle", CodecName: "ass"})
	if _, muxer, err := outputContainer(op.Source, rule, info); err != nil || muxer != "matroska" {
		t.Fatalf("subtitle-compatible container: %q, %v", muxer, err)
	}
	info.Streams = append(info.Streams[:2], mediaStream{CodecType: "data", CodecTagString: "tmcd", NbFrames: "1",
		AvgFrameRate: "30000/1001", StartTime: "0", Tags: map[string]string{"timecode": "01:00:00:00"}})
	if _, muxer, err := outputContainer(filepath.Join(dir, "timecode.mp4"), rule, info); err != nil || muxer != "mp4" {
		t.Fatalf("aligned timecode: %q, %v", muxer, err)
	}
	info.Streams[2].StartTime = "1"
	if _, _, err := outputContainer(filepath.Join(dir, "timecode.mp4"), rule, info); err == nil {
		t.Fatal("misaligned timecode must block MP4")
	}
	info.Streams[2].CodecTagString = "custom"
	if _, _, err := outputContainer(filepath.Join(dir, "unknown.mkv"), rule, info); err == nil {
		t.Fatal("unknown data track must block encoding")
	}
}

func TestEncodingBatchReservesSpaceAcrossFiles(t *testing.T) {
	dir := t.TempDir()
	makeOp := func(name string, size int64) *encodingOperation {
		return &encodingOperation{ID: name, Source: filepath.Join(dir, name+".mp4"), Status: "ready",
			Rule: encodingRule{ID: "rule"}, Identity: &sourceIdentity{Device: "1", Size: size},
			Media: &mediaInfo{Duration: 10}, Dimensions: []int{160, 120}}
	}
	first, second, tooLarge := makeOp("first", 30<<20), makeOp("second", 30<<20), makeOp("third", 55<<20)
	ops := []*encodingOperation{first, second, tooLarge}
	limits := encodingLimits{Files: 3, PerDrive: 3}
	batch, blocked := selectEncodingBatch(ops, limits, func(string) (uint64, error) { return 114 << 20, nil })
	if !slices.Equal(batch, []*encodingOperation{first}) || !slices.Equal(blocked, []*encodingOperation{tooLarge}) {
		t.Fatalf("batch=%v blocked=%v", batch, blocked)
	}
	limits.Folders = []folderLimit{{Path: dir, Files: 1}}
	batch, blocked = selectEncodingBatch(ops, limits, func(string) (uint64, error) { return 1000 << 20, nil })
	if !slices.Equal(batch, []*encodingOperation{first}) || len(blocked) != 0 {
		t.Fatalf("folder limit: batch=%v blocked=%v", batch, blocked)
	}
}

func TestEncodingPacketProbeCancelsBeforeLaunching(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := probeFile(ctx, "missing-ffprobe", "test.mp4", "normal", true); err != context.Canceled {
		t.Fatalf("probe cancellation: %v", err)
	}
	var packets packetSizes
	for _, line := range []string{"123\r\n4", "56,param\n", strings.Repeat("x", 300), "\n789"} {
		if _, err := packets.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	}
	packets.addLine(packets.line)
	if packets.total != 1368 {
		t.Fatalf("packet total: %d", packets.total)
	}
}
