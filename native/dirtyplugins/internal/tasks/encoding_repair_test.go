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
	"slices"
	"strconv"
	"strings"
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

func TestARepairMustNotLosePartOfAVideo(t *testing.T) {
	health := func(picture float64, tracks ...float64) mediaHealth {
		return mediaHealth{video: trackHealth{amount: picture}, audio: trackHealth{amount: slices.Max(tracks), tracks: tracks}}
	}
	source := health(100, 50, 50)
	for _, test := range []struct {
		result mediaHealth
		clean  bool
	}{
		{health(99, 50, 49.5), true}, {health(90, 50, 50), false}, {health(100, 40, 40), false},
		{health(100, 50, 20), false}, // only the second track
		{health(100, 50), false},
	} {
		if got := test.result.lost(source).clean(); got != test.clean {
			t.Errorf("%+v: clean %v", test.result, got)
		}
	}
	if (mediaHealth{}).lost(mediaHealth{}).clean() {
		t.Error("a file without a picture is no repair")
	}
	op := &encodingOperation{Media: &mediaInfo{Duration: 100}, Identity: &sourceIdentity{Size: 1000}}
	for _, test := range []struct {
		remade  string
		seconds float64
		size    int64
		lacks   bool
	}{{"", 100, 1000, false}, {"video", 100, 300, false}, {"", 60, 1000, false}, {"", 60, 600, true}, {"video", 60, 1000, true}} {
		op.Remade = test.remade
		if got := op.mayLack(&mediaInfo{Duration: test.seconds}, test.size); got != test.lacks {
			t.Errorf("%+v: may lack something: %v", test, got)
		}
	}
	op.Rule = encodingRule{Action: "repair", Replace: true}
	if kept := *op; !op.replacesOriginal() || func() bool { kept.KeepOriginal = true; return kept.replacesOriginal() }() {
		t.Error("an original its repair may lack parts of is replaced")
	}
	for tag, drops := range map[string]bool{streamingHints: false, "gpmd": true, "tmcd": false} {
		op := &encodingOperation{Rule: encodingRule{Action: "repair"}, Media: &mediaInfo{Streams: []mediaStream{{CodecType: "video"}, {CodecType: "data", CodecTagString: tag}}}}
		if op.dropsData() != drops {
			t.Errorf("%q: dropped %v", tag, !drops)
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
	key := rule.actionKey()
	if err := decodeJSON([]byte(strings.Replace(text, "{", `{"skipChecks":["picture","other","sound"],`, 1)), &rule); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(rule.Skip, []string{"sound", "picture"}) || rule.checks("sound") || !rule.checks("jumps") || rule.actionKey() != key {
		t.Errorf("the checks that are off: %+v", rule)
	}
	rule.Skip = repairChecks
	if rule.checkProfile() == nil {
		t.Error("a repair without any check is accepted")
	}
	rule.Skip = nil
	var video encodingRule
	if err := decodeJSON([]byte(`{"action":"reencode","check":"quick","skipChecks":["sound"],"direct":true}`), &video); err != nil || len(video.raw) != 1 {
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
	run("-i", path("good.mkv"), "-c:a", "copy", "-c:v", "libx264", "-preset", "veryfast",
		"-x264-params", "open-gop=1:keyint=50:min-keyint=50:scenecut=0:bframes=2", path("open.mkv"))
	run("-i", path("good.mkv"), "-c:v", "copy", "-c:a", "ac3", path("dolby.mkv"))
	run("-i", path("good.mkv"), "-i", path("dolby.mkv"), "-map", "0", "-map", "1:a", "-c", "copy", path("extra.mkv"))
	run("-i", path("good.mkv"), "-c:v", "mpeg2video", "-c:a", "ac3", path("old.mkv"))
	// MP4 files carry chapters and streaming hints as extra tracks; players use neither track.
	notes := path("notes.txt")
	if err := os.WriteFile(notes, []byte(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1\nSTART=0\nEND=4\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1\nSTART=4\nEND=8\ntitle=Two\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run("-i", path("good.mkv"), "-i", notes, "-map_metadata", "1", "-c", "copy", "-movflags", "rtphint", path("tracks.mp4"))
	run("-i", path("dolby.mkv"), "-i", notes, "-map_metadata", "1", "-c", "copy", path("dolbytracks.mp4"))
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
	flip := func(data []byte) []byte {
		for range 40 {
			data[len(data)/3+random.IntN(len(data)/3)] ^= 0xff
		}
		return data
	}
	change("good.mkv", "bits.mkv", flip)
	change("good.mkv", "long.mkv", func(data []byte) []byte {
		// The Duration element holds milliseconds as a float64.
		at := bytes.Index(data, []byte{0x44, 0x89, 0x88}) + 3
		length := math.Float64frombits(binary.BigEndian.Uint64(data[at:]))
		binary.BigEndian.PutUint64(data[at:], math.Float64bits(length*2))
		return data
	})
	change("open.mkv", "stuck.mkv", func(data []byte) []byte {
		// Turns the marks that let players start at a picture (recovery point SEI) into filler.
		return bytes.ReplaceAll(data, []byte{0, 0, 0, 5, 6, 6, 1, 0xc4, 0x80}, []byte{0, 0, 0, 5, 12, 6, 1, 0xc4, 0x80})
	})
	change("tracks.mp4", "bitstracks.mp4", flip)
	run("-i", path("extra.mkv"), "-i", notes, "-map", "0", "-map_metadata", "1", "-c", "copy", path("extratracks.mp4"))
	change("extratracks.mp4", "ac3tracks.mp4", flip)
	change("dolby.mkv", "dolbycut.mkv", func(data []byte) []byte { return data[:len(data)*2/3] })
	run("-i", path("good.mkv"), "-c", "copy", "-movflags", "+faststart", path("fast.mp4"))
	change("fast.mp4", "fastcut.mp4", func(data []byte) []byte { return data[:len(data)*2/3] })
	only := func(name string) string {
		skip := slices.DeleteFunc(slices.Clone(repairChecks), func(check string) bool { return check == name })
		return `"check":"quick","skipChecks":` + string(mustJSON(skip)) + ","
	}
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
	change("good.mkv", "hole.mkv", func(data []byte) []byte { // as large as before, but its last third cannot be read
		clear(data[len(data)*2/3:])
		return data
	})
	limits, err := loadEncodingLimits(encodingSection{})
	if err != nil {
		t.Fatal(err)
	}
	for i, test := range []struct{ name, choices, want string }{
		{"good.mkv", "", "healthy"}, {"good.ts", "", "healthy"}, {"cut.mkv", "", ""},
		{"long.mkv", "", ""}, {"long.mkv", `"check":"quick",`, ""},
		{"picture.ts", "", "video"}, {"sound.ts", "", "audio"}, {"bits.mkv", "", "both"},
		{"dolby.mkv", "", "audio"}, {"dolby.mkv", `"check":"quick","direct":true,`, "audio"}, {"dolbycut.mkv", "", "audio"},
		{"tracks.mp4", "", "healthy"}, {"bitstracks.mp4", "", "both"}, {"ac3tracks.mp4", "", "both"}, {"dolbytracks.mp4", "", "audio"}, {"dolbytracks.mp4", `"replace":true,`, "audio"},
		{"extra.mkv", "", "healthy"}, {"old.mkv", "", "healthy"},
		{"open.mkv", "", "healthy"}, {"stuck.mkv", "", "video"}, {"stuck.mkv", `"check":"quick",`, "video"},
		{"good.mkv", `"check":"quick",`, "healthy"}, {"good.ts", `"check":"quick",`, "healthy"}, {"cut.mkv", `"check":"quick",`, ""},
		{"picture.ts", `"check":"quick",`, "video"}, {"sound.ts", `"check":"quick",`, "audio"},
		{"dolby.mkv", only("sound"), "audio"}, {"dolby.mkv", only("jumps"), "healthy"}, {"stuck.mkv", only("jumps"), "video"}, {"stuck.mkv", only("ending"), "healthy"},
		{"good.mkv", only("ending"), "healthy"}, {"good.ts", only("ending"), "healthy"}, {"fast.mp4", only("ending"), "healthy"}, {"tracks.mp4", only("ending"), "healthy"},
		{"cut.mkv", only("ending"), ""}, {"fastcut.mp4", only("ending"), "video"}, {"dolbycut.mkv", only("ending"), ""}, {"fastcut.mp4", only("ending") + `"replace":true,`, "video"},
		{"picture.ts", only("audio"), "healthy"}, {"sound.ts", only("audio"), "audio"}, {"picture.ts", only("picture"), "video"}, {"sound.ts", only("picture"), "healthy"},
		{"hole.mkv", `"replace":true,`, ""}, {"cut.mkv", `"replace":true,`, ""}, {"extra.mkv", `"replace":true,`, "healthy"},
		{"cut.mkv", `"direct":true,`, "both"}, {"sound.ts", `"check":"quick","direct":true,`, "audio"},
	} {
		name, want := test.name, test.want
		t.Run(name+test.choices, func(t *testing.T) {
			t.Parallel()
			info, err := probeFile(context.Background(), ffprobe, path(name), "normal", true)
			if err != nil {
				t.Fatal(err)
			}
			var rule encodingRule
			if err := decodeJSON([]byte(`{"action":"repair",`+test.choices+`"format":"allow","codec":"h264","encoder":"cpu","quality":"balanced"}`), &rule); err != nil {
				t.Fatal(err)
			}
			if strings.HasSuffix(name, "tracks.mp4") && (len(info.Chapters) != 2 || !slices.ContainsFunc(info.Streams, rule.optional)) {
				t.Fatalf("the source has no extra tracks: %+v", info)
			}
			for i, stream := range info.Streams {
				if name == "ac3tracks.mp4" && stream.CodecType == "data" {
					info.Streams[i].CodecTagString = streamingHints // FFmpeg cannot make a test file with hints for AC-3
				}
			}
			source, err := identifyFile(path(name))
			if err != nil {
				t.Fatal(err)
			}
			op := &encodingOperation{ID: strconv.Itoa(i) + "-repair-" + name, Rule: rule, Status: "ready", Media: info, Source: path(name), Identity: &source}
			if err := op.setRecipe(); err != nil || op.Status != "ready" {
				t.Fatalf("recipe: %+v, %v", op, err)
			}
			op.Output = op.temporaryOutput()
			_ = os.Remove(op.Output)
			work := &encodingWork{op: op, batch: &encodingBatch{tools: encodingTools{ffmpeg, ffprobe}, limits: limits,
				budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}}
			checked := *op
			checked.CheckOnly = true
			check := &encodingWork{op: &checked, batch: work.batch}
			if err := check.prepareFile(context.Background()); err != nil {
				t.Fatal(err)
			}
			if healthy := checked.Status == "unchanged" && check.skip == noDamage; healthy != (want == "healthy") ||
				!healthy && (checked.Status != "found" || checked.Reason == "") || !missingPath(op.Output) {
				t.Fatalf("a check says %s: %s", checked.Status, checked.Reason)
			}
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
			output, err := probeFile(context.Background(), ffprobe, op.Output, "normal", true)
			if err == nil {
				err = verifyEncodedMedia(op, output)
			}
			if hints := func(stream mediaStream) bool { return stream.CodecTagString == streamingHints }; err == nil &&
				(slices.ContainsFunc(output.Streams, hints) != (name == "bitstracks.mp4") || op.NoHints != (name == "ac3tracks.mp4")) {
				t.Errorf("wrong extra tracks: %+v", output.Streams)
			}
			if identity, sizeErr := identifyFile(op.Output); err == nil && (sizeErr != nil || op.mayLack(output, identity.Size) != (name == "hole.mkv" || op.remakes("video") && strings.Contains(name, "cut."))) {
				t.Errorf("wrong judgement of what the copy lacks: %+v", identity)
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
