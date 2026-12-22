package tasks

import (
	"bytes"
	"context"
	"encoding/binary"
	"math"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestNextRepair(t *testing.T) {
	bad := trackHealth{damaged: true}
	for _, test := range []struct {
		remade string
		health mediaHealth
		audio  bool
		next   string
		more   bool
	}{
		{"", mediaHealth{audio: bad}, true, "audio", true},
		{"", mediaHealth{video: bad}, true, "video", true},
		{"", mediaHealth{video: bad, audio: bad}, true, "both", true},
		{"audio", mediaHealth{video: bad}, true, "both", true},
		{"audio", mediaHealth{audio: bad}, true, "both", true},
		{"", mediaHealth{}, true, "both", true},
		{"both", mediaHealth{video: bad}, true, "both", false},
		{"", mediaHealth{video: bad}, false, "video", true},
		{"video", mediaHealth{video: bad}, false, "video", false},
	} {
		if next, more := nextRepair(test.remade, test.health, test.audio); next != test.next || more != test.more {
			t.Errorf("after %q with %+v: %q %v, want %q %v", test.remade, test.health, next, more, test.next, test.more)
		}
	}
}

func TestOverstatedLength(t *testing.T) {
	video, sound := mediaStream{CodecType: "video"}, mediaStream{CodecType: "audio"}
	for _, test := range []struct {
		claimed, video, audio float64
		streams               []mediaStream
		want                  bool
	}{
		{240, 120, 120, []mediaStream{video, sound}, true},
		{240, 120, 240, []mediaStream{video, sound}, false}, // only the picture ends early
		{120, 119, 119.5, []mediaStream{video, sound}, false},
		{4, 3, 0, []mediaStream{video}, false},
		{240, 120, 120, []mediaStream{video, sound, {CodecType: "subtitle"}}, false},
	} {
		health := mediaHealth{video: trackHealth{seconds: test.video}, audio: trackHealth{seconds: test.audio}}
		if got := overstates(&mediaInfo{Duration: test.claimed, Streams: test.streams}, health); got != test.want {
			t.Errorf("%+v: overstated %v", test, got)
		}
	}
}

func TestDamageMessages(t *testing.T) {
	for message, want := range map[string]bool{
		"[h264 @ 0x1] [error] error while decoding MB 0 17, bytestream 4107\n":                                               true,
		"[vist#0:0/h264 @ 0x1] [warning] corrupt decoded frame\n":                                                            true,
		"[h264 @ 0x1] [error] mmco: unref short failure\n":                                                                   false,
		"[null @ 0x1] [error] Application provided invalid, non monotonically increasing dts to muxer in stream 0: 5 >= 5\n": false,
		"[swscaler @ 0x1] [warning] deprecated pixel format used\n":                                                          false,
	} {
		var scanner damageScanner
		for _, part := range []string{message[:9], message[9:]} {
			_, _ = scanner.Write([]byte(part))
		}
		if scanner.found != want {
			t.Errorf("%q: damage %v, want %v", message, scanner.found, want)
		}
	}
}

func TestRepairRules(t *testing.T) {
	var rule encodingRule
	text := `{"name":"Repair","action":"repair","audio":"keep","level":true,"fps":30,"options":"-bf 0","codec":"h264","encoder":"cpu","format":"allow","quality":"balanced"}`
	if err := decodeJSON([]byte(text), &rule); err != nil {
		t.Fatal(err)
	}
	if err := rule.checkProfile(); err != nil || rule.Level || rule.FPS != 0 || rule.hasExtras() || rule.Audio != "" {
		t.Errorf("a repair keeps only the settings it uses: %+v, %v", rule, err)
	}
	if rule.Direct || rule.Check != "" {
		t.Errorf("a repair checks everything and copies first unless told otherwise: %+v", rule)
	}
	op := encodingOperation{FileID: "7", Rule: rule}
	full := op.skipKey()
	if op.Rule.Check = "quick"; op.skipKey() == full || op.healthKey("") != full {
		t.Error("a quick check must not count as a full one")
	}
	var video encodingRule
	if err := decodeJSON([]byte(`{"action":"reencode","check":"quick","direct":true}`), &video); err != nil || len(video.raw) != 1 {
		t.Errorf("only repairs keep the repair settings: %+v, %v", video, err)
	}
	rule.Quality = "visual"
	if rule.checkProfile() == nil {
		t.Error("a repair without a constant quality is accepted")
	}
}

func TestRepairFilter(t *testing.T) {
	op := encodingOperation{Remade: "audio"}
	if got := op.repairFilter(mediaStream{Channels: 2}); got != "pan=stereo|c0=c0|c1=c1,aformat=sample_fmts=s16," {
		t.Errorf("stereo filter %q", got)
	}
	if got := op.repairFilter(mediaStream{Channels: 12}); got != "aformat=sample_fmts=s16," {
		t.Errorf("filter for an unusual layout %q", got)
	}
	op.Remade = "video"
	if op.repairFilter(mediaStream{Channels: 2}) != "" {
		t.Error("copied audio needs no filter")
	}
}

// Each file is damaged in its own way and gets the smallest repair that works.
func TestRepairSyntheticMedia(t *testing.T) {
	ffmpeg, ffprobe, picture := syntheticEncodingMedia(t)
	dir := filepath.Dir(picture)
	run := func(args ...string) {
		t.Helper()
		if out, err := exec.Command(ffmpeg, append([]string{"-y", "-v", "error", "-nostdin"}, args...)...).CombinedOutput(); err != nil {
			t.Skipf("make test media: %v: %s", err, out)
		}
	}
	path := func(name string) string { return filepath.Join(dir, name) }
	run("-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-f", "lavfi", "-i", "sine=frequency=370", "-t", "8",
		"-c:v", "libx264", "-preset", "veryfast", "-g", "50", "-c:a", "aac", path("good.mkv"))
	run("-i", path("good.mkv"), "-c", "copy", path("good.ts"))
	change := func(from, to string, edit func([]byte) []byte) {
		t.Helper()
		data, err := os.ReadFile(path(from))
		if err == nil {
			err = os.WriteFile(path(to), edit(data), 0o600)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	random := rand.New(rand.NewPCG(4, 4))
	change("good.mkv", "cut.mkv", func(data []byte) []byte { return data[:len(data)*2/3] })
	change("good.mkv", "bits.mkv", func(data []byte) []byte {
		for range 40 {
			data[len(data)/3+random.IntN(len(data)/3)] ^= 0xff
		}
		return data
	})
	change("good.mkv", "long.mkv", func(data []byte) []byte {
		// The Duration element holds milliseconds as a float64.
		at := bytes.Index(data, []byte{0x44, 0x89, 0x88}) + 3
		length := math.Float64frombits(binary.BigEndian.Uint64(data[at:]))
		binary.BigEndian.PutUint64(data[at:], math.Float64bits(length*2))
		return data
	})
	track := func(id int) func([]byte) []byte {
		return func(data []byte) []byte {
			seen := 0
			for at := len(data) / 188 / 3 * 188; at+188 <= len(data); at += 188 {
				if int(data[at+1]&31)<<8|int(data[at+2]) != id {
					continue
				}
				if seen++; seen%6 == 0 {
					for i := at + 20; i < at+120; i++ {
						data[i] ^= 0x5a
					}
				}
			}
			return data
		}
	}
	change("good.ts", "picture.ts", track(256))
	change("good.ts", "sound.ts", track(257))
	limits, err := loadEncodingLimits(encodingSettingsValue{})
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct{ name, choices, want string }{
		{"good.mkv", "", "healthy"}, {"good.ts", "", "healthy"}, {"cut.mkv", "", ""},
		{"long.mkv", "", ""}, {"long.mkv", `"check":"quick",`, ""},
		{"picture.ts", "", "video"}, {"sound.ts", "", "audio"}, {"bits.mkv", "", "both"},
		{"good.mkv", `"check":"quick",`, "healthy"}, {"good.ts", `"check":"quick",`, "healthy"}, {"cut.mkv", `"check":"quick",`, ""},
		{"picture.ts", `"check":"quick",`, "video"}, {"sound.ts", `"check":"quick",`, "audio"},
		{"cut.mkv", `"direct":true,`, "both"}, {"sound.ts", `"check":"quick","direct":true,`, "audio"},
	} {
		name, want := test.name, test.want
		t.Run(name+test.choices, func(t *testing.T) {
			info, err := probeMedia(context.Background(), ffprobe, path(name), "normal")
			if err != nil {
				t.Fatal(err)
			}
			var rule encodingRule
			if err := decodeJSON([]byte(`{"action":"repair",`+test.choices+`"format":"allow","codec":"h264","encoder":"cpu","quality":"balanced"}`), &rule); err != nil {
				t.Fatal(err)
			}
			op := &encodingOperation{ID: "repair-" + name, Rule: rule, Status: "ready", Media: info, Source: path(name)}
			if err := op.setRecipe(); err != nil || op.Status != "ready" {
				t.Fatalf("recipe: %+v, %v", op, err)
			}
			op.Output = op.temporaryOutput()
			_ = os.Remove(op.Output)
			work := &encodingWork{op: op, batch: &encodingBatch{tools: encodingTools{ffmpeg, ffprobe}, limits: limits,
				budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}}
			if err := work.repair(context.Background()); err != nil {
				t.Fatalf("%v after re-encoding %q", err, op.Remade)
			}
			if want == "healthy" {
				if op.Status != "unchanged" || op.Reason != noDamage || work.skip != noDamage || !missingPath(op.Output) {
					t.Fatalf("a healthy file is repaired: %+v", op)
				}
				return
			}
			if op.Remade != want || op.Status != "ready" {
				t.Fatalf("re-encoded %q, want %q", op.Remade, want)
			}
			output, err := probeMedia(context.Background(), ffprobe, op.Output, "normal")
			if err == nil {
				err = verifyEncodedMedia(op, output)
			}
			if err == nil && name == "long.mkv" && math.Abs(output.Duration-8) > 0.5 {
				t.Errorf("the repaired file still claims %v s", output.Duration)
			}
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}
