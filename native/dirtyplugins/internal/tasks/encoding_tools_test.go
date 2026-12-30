package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const (
	fakeToolLog    = "DIRTY_TASKS_FAKE_TOOL_LOG"
	fakeToolDamage = "DIRTY_TASKS_FAKE_TOOL_DAMAGE"
)

// With a log file named, the test program stands in for FFmpeg and ffprobe.
func TestMain(m *testing.M) {
	if log := os.Getenv(fakeToolLog); log != "" {
		os.Exit(fakeTool(log, strings.Join(os.Args[1:], " ")))
	}
	os.Exit(m.Run())
}

// fakeTool notes what it is asked. It reads every file, encodes none and answers no quick question.
func fakeTool(log, args string) int {
	file, err := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return 2
	}
	fmt.Fprintln(file, args)
	file.Close()
	if !strings.Contains(args, "-f null") {
		return 1
	}
	fmt.Print("frame=1500\nout_time_us=60000000\n")
	if os.Getenv(fakeToolDamage) != "" {
		fmt.Fprintln(os.Stderr, "[h264 @ 0000] [error] broken")
	}
	return 0
}

// fakeRepair prepares the repair of a file with picture and sound, and tells which of its tracks were read.
func fakeRepair(t *testing.T, rule encodingRule) (work *encodingWork, reads func() []string) {
	t.Helper()
	dir := realTempDir(t)
	log, source := filepath.Join(dir, "log"), filepath.Join(dir, "video.mkv")
	t.Setenv(fakeToolLog, log)
	if err := os.WriteFile(source, []byte("video"), 0o600); err != nil {
		t.Fatal(err)
	}
	identity, err := identifyFile(source)
	if err != nil {
		t.Fatal(err)
	}
	limits, err := loadEncodingLimits(encodingSection{})
	if err != nil {
		t.Fatal(err)
	}
	rule.Action, rule.Format, rule.Codec, rule.Encoder, rule.Quality = "repair", "allow", "h264", "cpu", "balanced"
	op := &encodingOperation{ID: "file", Rule: rule, Status: "ready", Source: source, Identity: &identity,
		Media: &mediaInfo{Width: 640, Height: 360, Duration: 60, Codec: "h264", Bitrate: 8000000, Streams: []mediaStream{
			{CodecType: "video", CodecName: "h264"}, {CodecType: "audio", CodecName: "aac", Index: 1}}}}
	if err := op.setRecipe(); err != nil {
		t.Fatal(err)
	}
	op.Output = op.temporaryOutput()
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	work = &encodingWork{op: op, batch: &encodingBatch{tools: encodingTools{program, program}, limits: limits,
		budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}}
	return work, func() (found []string) {
		lines, err := os.ReadFile(log)
		if err != nil {
			t.Fatal(err)
		}
		for line := range strings.Lines(string(lines)) {
			if match := regexp.MustCompile(`-map (\S+) -progress`).FindStringSubmatch(line); match != nil && strings.Contains(line, "-f null") {
				if strings.Contains(line, "-skip_frame nokey") {
					match[1] = "quick " + match[1]
				}
				found = append(found, match[1])
			}
		}
		return found
	}
}

// A long video takes as long to read as to watch parts of it, so a repair reads again only what the check left out.
func TestRepairReadsEachPartOnce(t *testing.T) {
	t.Setenv(fakeToolDamage, "1")
	for name, test := range map[string]struct {
		rule encodingRule
		want []string
	}{
		"both already read":           {encodingRule{Skip: []string{"jumps"}}, []string{"0:v", "0:a"}},
		"sound left out":              {encodingRule{Skip: []string{"audio"}}, []string{"0:v", "0:a"}},
		"picture left out":            {encodingRule{Skip: []string{"picture"}}, []string{"0:a", "quick 0:v"}},
		"quick, sound left out":       {encodingRule{Check: "quick", Skip: []string{"audio"}}, []string{"quick 0:v", "0:a"}},
		"quick, original is deleted":  {encodingRule{Check: "quick", Replace: true}, []string{"quick 0:v", "0:a", "0:v"}},
		"no picture, original leaves": {encodingRule{Replace: true, Skip: []string{"picture"}}, []string{"0:a", "0:v"}},
		"all read, original leaves":   {encodingRule{Replace: true, Skip: []string{"ending"}}, []string{"0:v", "0:a"}},
	} {
		t.Run(name, func(t *testing.T) {
			work, reads := fakeRepair(t, test.rule)
			work.op.Playable = true // the quick checks were done before
			if err := work.repair(context.Background()); err == nil {
				t.Fatal("the stand-in cannot encode")
			}
			if got := reads(); !slices.Equal(got, test.want) {
				t.Errorf("read %q, want %q", got, test.want)
			}
		})
	}
}

// A quick check without an answer says nothing, so the file is not reported as healthy.
func TestUnansweredCheckIsNotHealthy(t *testing.T) {
	for name, run := range map[string]func(*encodingWork, context.Context) error{
		"check": (*encodingWork).findDamage, "repair": (*encodingWork).repair,
	} {
		t.Run(name, func(t *testing.T) {
			work, _ := fakeRepair(t, encodingRule{})
			if err := run(work, context.Background()); err != errNoAnswer || work.op.Status == "unchanged" || work.skip != "" {
				t.Errorf("%v, %s %q", err, work.op.Status, work.skip)
			}
		})
	}
}

func TestFFmpegReasonsLeaveOutTheFolder(t *testing.T) {
	source := filepath.Join(t.TempDir(), "private", "clip.mkv")
	folder := filepath.Dir(source)
	output := "[in#0 @ 0000] Error opening input: Invalid data found when processing input\nError opening input file " + source + ".\n"
	want := "[in#0 @ 0000] Error opening input: Invalid data found when processing input\nError opening input file clip.mkv."
	if got := ffmpegFailure(output, source).Error(); got != want {
		t.Errorf("%q", got)
	}
	for length := range 200 { // wherever a long message is cut
		text := strings.Repeat("x", 1950) + "\n" + strings.Repeat("y", length) + "\n" + output
		if got := ffmpegFailure(folder[length%len(folder):]+text, source).Error(); strings.Contains(got, "private") || !strings.HasSuffix(got, want) {
			t.Fatalf("%q", got)
		}
	}
	if got := ffmpegFailure("", source).Error(); got != "FFmpeg failed" {
		t.Errorf("%q", got)
	}
}

// Only other content rules a new file out for good, not a moment in which it cannot be read.
func TestUnreadableOutputIsTriedAgain(t *testing.T) {
	path := filepath.Join(realTempDir(t), "new.mp4")
	if err := os.WriteFile(path, []byte("encoded"), 0o600); err != nil {
		t.Fatal(err)
	}
	scene := encodingScene{ID: "1", Files: []encodingFile{{ID: "2", Path: path}}}
	op := &encodingOperation{FileID: "1", OutputFileID: "2", OutputSize: 7, OutputHash: "right"}
	check := func(hash string, failure error) error {
		_, err := encodedFile(scene, op, func(string) (string, error) { return hash, failure })
		return err
	}
	if err := check("", errors.New("database is locked")); err == nil || op.InvalidOutputIdentity != nil {
		t.Fatalf("%v, %+v", err, op.InvalidOutputIdentity)
	}
	if err := check("right", nil); err != nil {
		t.Fatal(err)
	}
	if err := check("wrong", nil); err == nil || op.InvalidOutputIdentity == nil {
		t.Fatalf("other content is accepted: %v", err)
	}
	if err := check("right", nil); err == nil {
		t.Fatal("the refused file is read again")
	}
}

// Stash refuses a whole list of scenes when one is gone.
func TestDeletedSceneLeavesTheOthersTheirFileActions(t *testing.T) {
	path := filepath.Join(realTempDir(t), "new.mp4")
	if err := os.WriteFile(path, []byte("encoded"), 0o600); err != nil {
		t.Fatal(err)
	}
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, _ map[string]any, target any) error {
		if strings.Contains(query, "findScenes(") {
			return errors.New("scene with id 1 not found")
		}
		scene := map[string]any{"id": "2", "files": []encodingFile{{ID: "20", Path: "old.mp4"}, {ID: "21", Path: path}}}
		return json.Unmarshal(mustJSON(map[string]any{"s1": nil, "s2": scene}), target)
	}
	run := &encodingRun{Status: runCompleted}
	for _, id := range []string{"1", "2"} {
		run.Operations = append(run.Operations, &encodingOperation{Status: "completed", SceneID: id, FileID: id + "0", OutputFileID: id + "1", OutputSize: 7})
	}
	if available, err := (encodingStore{}).availableActions(run); err != nil || !available.MakePrimary {
		t.Fatalf("%+v, %v", available, err)
	}
}
