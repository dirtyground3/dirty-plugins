package tasks

import (
	"context"
	"math"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestVolumeGain(t *testing.T) {
	for loudness, want := range map[float64]float64{-30: 14, -16.9: 0, -15.2: 0, -9.5: -6.5, -45: 20, -70: 0, math.Inf(-1): 0, math.NaN(): 0} {
		if got := volumeGain(loudness); got != want {
			t.Errorf("gain at %v LUFS: %v, want %v", loudness, got, want)
		}
	}
	if gainFilter(-6.5) != ",volume=-6.5dB" || gainFilter(0) != "" {
		t.Error("lowering the volume needs no limiter")
	}
}

func TestLevelRules(t *testing.T) {
	read := func(text string) encodingRule {
		t.Helper()
		var rule encodingRule
		if err := decodeJSON([]byte(text), &rule); err != nil {
			t.Fatal(err)
		}
		return rule
	}
	plain, level := read(`{"action":"reencode","audio":"only","format":"allow"}`), read(`{"action":"reencode","audio":"only","format":"allow","level":true}`)
	if plain.actionKey() == level.actionKey() || plain.actionKey() != read(`{"action":"reencode","audio":"only","format":"allow","level":false}`).actionKey() {
		t.Error("only a leveling profile has its own key")
	}
	if read(`{"action":"reencode","audio":"keep","level":true}`).Level {
		t.Error("keeping the audio drops leveling")
	}
	for codec, want := range map[string]string{"aac": "aac", "mp3": "mp3", "opus": "opus", "ac3": "aac", "mp2": "aac", "wmav2": "aac", "flac": "aac", "": ""} {
		if got := outputCodec(mediaStream{CodecType: "audio", CodecName: codec}, plain); got != want {
			t.Errorf("%q becomes %q, want %q", codec, got, want)
		}
	}
	if outputCodec(mediaStream{CodecType: "audio", CodecName: "mp3"}, level) != "aac" || outputCodec(mediaStream{CodecType: "subtitle", CodecName: "ass"}, level) != "ass" {
		t.Error("leveling turns every audio track, and nothing else, into AAC")
	}
}

func TestLevelVolumeOfSyntheticMedia(t *testing.T) {
	ffmpeg, ffprobe, picture := syntheticEncodingMedia(t)
	limits, err := loadEncodingLimits(encodingSection{})
	if err != nil {
		t.Fatal(err)
	}
	// A quiet AC3 track, a loud AAC track and a silent one.
	source := filepath.Join(filepath.Dir(picture), "volume.mkv")
	if out, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-f", "lavfi", "-i", "sine=frequency=370",
		"-f", "lavfi", "-i", "anullsrc", "-t", "4", "-map", "0", "-map", "1", "-map", "1", "-map", "2", "-c:v", "libx264", "-c:a", "aac", "-c:a:0", "ac3",
		"-filter:a:0", "volume=-10dB", "-filter:a:1", "volume=15dB", source).CombinedOutput(); err != nil {
		t.Skipf("make test media: %v: %s", err, out)
	}
	encode := func(path string) (*encodingWork, *mediaInfo) {
		t.Helper()
		info, err := probeFile(context.Background(), ffprobe, path, "normal", true)
		if err != nil {
			t.Fatal(err)
		}
		var rule encodingRule
		if err := decodeJSON([]byte(`{"action":"reencode","audio":"only","format":"allow","codec":"h264","level":true}`), &rule); err != nil {
			t.Fatal(err)
		}
		op := &encodingOperation{ID: "level", Rule: rule, Status: "ready", Encoder: "copy", Media: info, Source: path}
		if err := op.setRecipe(); err != nil || op.Status != "ready" {
			t.Fatalf("recipe: %+v, %v", op, err)
		}
		op.Output = filepath.Join(t.TempDir(), "output"+filepath.Ext(op.Destination))
		work := &encodingWork{op: op, batch: &encodingBatch{tools: encodingTools{ffmpeg, ffprobe}, limits: limits,
			budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}}
		if err := work.runEncode(context.Background()); err != nil {
			t.Fatal(err)
		}
		return work, info
	}
	work, _ := encode(source)
	op := work.op
	if len(op.Gains) != 3 || op.Gains[0] < 5 || op.Gains[1] > -1 || op.Gains[2] != 0 {
		t.Fatalf("gains: %v", op.Gains)
	}
	output, err := probeFile(context.Background(), ffprobe, op.Output, "normal", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := verifyEncodedMedia(op, output); err != nil {
		t.Fatal(err)
	}
	again, _ := encode(op.Output)
	if again.op.Status != "unchanged" || again.op.Reason != alreadyLevel || again.skip != alreadyLevel || !missingPath(again.op.Output) {
		t.Fatalf("a level file is encoded again: %+v", again.op)
	}
}
