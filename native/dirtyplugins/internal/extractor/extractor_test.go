package extractor

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestPlanKeepsSelectionOrderAndClipNames(t *testing.T) {
	root := t.TempDir()
	video := filepath.Join(root, "original.mp4")
	writeTestFile(t, video, "source")
	start := 4.0
	files := []sourceFile{{Path: video, Duration: 5}, {Path: filepath.Join(root, "missing.mp4")}}
	items := []item{
		{kind: "scene", id: "1", title: "  Title / group. ", folderKind: "scene", folderID: "1", files: files},
		{kind: "marker", id: "7", title: "  Title / group. ", folderKind: "scene", folderID: "1", files: files,
			clip: &marker{ID: "7", Title: "Clip: test", Seconds: &start}},
		{kind: "image", id: "2", files: []sourceFile{{Path: video}}},
	}
	dest := filepath.Join(root, "out")
	opt := options{root: dest, policy: "rename", folders: true, dry: true, defaultSeconds: 20}
	result := extractionResult{}
	plan, err := makePlan(t.Context(), items, opt, &result)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.operations) != 2 || len(result.Skipped) != 1 || result.Skipped[0]["reason"] != "duplicate selection" || len(result.Missing) != 1 {
		t.Fatalf("plan %+v result %+v", plan, result)
	}
	copy, clip := plan.operations[0], plan.operations[1]
	wantFolder := filepath.Join(dest, "Title _ group")
	if copy.kind != "scene" || copy.destination != filepath.Join(wantFolder, "original.mp4") || copy.action != "dry-run" ||
		clip.destination != filepath.Join(wantFolder, "original - Clip_ test [marker-7].mp4") || clip.start != 4 || clip.end != 5 {
		t.Fatalf("copy %+v, clip %+v", copy, clip)
	}
	if err := plan.execute(t.Context(), opt, &result, nil, io.Discard, func(float64) {}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) || len(result.Copied) != 2 {
		t.Fatalf("dry run wrote an output or omitted operations: %+v, %v", result, err)
	}
}

func TestCancellationKeepsCompletedCopy(t *testing.T) {
	root := t.TempDir()
	first, second := filepath.Join(root, "one"), filepath.Join(root, "two")
	writeTestFile(t, first, "first")
	writeTestFile(t, second, "second")
	output := filepath.Join(root, "out")
	result := extractionResult{}
	opt := options{root: output, policy: "rename"}
	plan, err := makePlan(t.Context(), []item{{kind: "scene", id: "1", files: []sourceFile{{Path: first}, {Path: second}}}}, opt, &result)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	// Stop after the second copy creates a reservation and temporary file.
	var completed bool
	logger := progressLogger{onWrite: func(line string) {
		if strings.Contains(line, "[2/2] Copying") {
			cancel()
		}
	}}
	err = plan.execute(ctx, opt, &result, nil, logger, func(progress float64) {
		if progress >= float64(len("first"))/float64(len("first")+len("second")) {
			completed = true
		}
	})
	if !completed {
		t.Fatal("first copy did not report progress")
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(output)
	if err != nil || len(entries) != 1 || entries[0].Name() != "one" {
		t.Fatalf("outputs: %v, %v", entries, err)
	}
	data, err := os.ReadFile(second)
	if err != nil || string(data) != "second" {
		t.Fatalf("source: %q, %v", data, err)
	}
}

func TestOverwriteProtectsAnotherSelectedOriginal(t *testing.T) {
	root := t.TempDir()
	input := filepath.Join(root, "input")
	if err := os.Mkdir(input, 0o700); err != nil {
		t.Fatal(err)
	}
	source, original := filepath.Join(input, "same.mp4"), filepath.Join(root, "same.mp4")
	writeTestFile(t, source, "input")
	writeTestFile(t, original, "original")
	planResult := extractionResult{}
	opt := options{root: root, policy: "overwrite"}
	plan, err := makePlan(t.Context(), []item{{kind: "scene", id: "1", files: []sourceFile{{Path: source}, {Path: original}}}}, opt, &planResult)
	if err != nil || len(plan.operations) != 0 || len(planResult.Skipped) != 2 {
		t.Fatalf("plan %+v result %+v, %v", plan, planResult, err)
	}
	alias := filepath.Join(root, "alias.mp4")
	if err := os.Link(original, alias); err != nil {
		t.Skipf("hard links unavailable in test filesystem: %v", err)
	}
	planResult = extractionResult{}
	plan, err = makePlan(t.Context(), []item{{kind: "scene", id: "1", files: []sourceFile{
		{Path: source, Basename: "alias.mp4"}, {Path: original},
	}}}, opt, &planResult)
	if err != nil || len(plan.operations) != 0 || len(planResult.Skipped) != 2 {
		t.Fatalf("alias plan %+v result %+v, %v", plan, planResult, err)
	}
}

func TestSettingsUseSchemaDefaults(t *testing.T) {
	t.Setenv("DIRTY_EXTRACT_TEST", t.TempDir())
	opt, err := readOptions(map[string]json.RawMessage{"destinationFolder": json.RawMessage(`"${DIRTY_EXTRACT_TEST}/output"`)})
	if err != nil {
		t.Fatal(err)
	}
	if opt.root != filepath.Join(os.Getenv("DIRTY_EXTRACT_TEST"), "output") || opt.policy != "rename" ||
		opt.bytesPerSecond != 20*1024*1024 || opt.defaultSeconds != 20 || opt.dry || opt.folders {
		t.Fatalf("settings: %+v", opt)
	}
}

type progressLogger struct{ onWrite func(string) }

func (w progressLogger) Write(p []byte) (int, error) {
	w.onWrite(string(p))
	return len(p), nil
}
