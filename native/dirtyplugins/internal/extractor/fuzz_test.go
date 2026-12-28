package extractor

import (
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// notOnWindows matches a character Windows does not accept in a name, or a last dot or space.
var notOnWindows = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]|[. ]$|^$`)

// Whatever scenes and markers are called, each clip gets a file of its own in one valid folder below the chosen one.
func FuzzClipNames(f *testing.F) {
	root := f.TempDir()
	video := filepath.Join(root, "original.mp4")
	writeTestFile(f, video, "source")
	f.Add("Beach Day", "Best part")
	f.Add("../../Windows", "..\\..\\x")
	f.Add("NUL", "nul")
	f.Add("con.", "aux")
	f.Add(" . ", "a/b:c*d?\x1f")
	f.Add(strings.Repeat("👩‍👩‍👧", 60), strings.Repeat("long ", 80))
	f.Fuzz(func(t *testing.T, sceneTitle, clipTitle string) {
		// Stash's answers are decoded from JSON, so they are valid UTF-8.
		sceneTitle, clipTitle = strings.ToValidUTF8(sceneTitle, ""), strings.ToValidUTF8(clipTitle, "")
		start, out := 1.0, filepath.Join(root, "out")
		var items []item
		for _, id := range []string{"1", "2"} {
			items = append(items, item{kind: "marker", id: id, title: sceneTitle, folderKind: "scene", folderID: "5",
				files: []sourceFile{{Path: video, Duration: 60}}, clip: &marker{ID: id, Title: clipTitle, Seconds: &start}})
		}
		plan, err := makePlan(t.Context(), items, options{root: out, policy: "rename", folders: true, dry: true, defaultSeconds: 20}, &extractionResult{})
		if err != nil || len(plan.operations) != 2 {
			t.Fatalf("%d of 2 clips planned: %v", len(plan.operations), err)
		}
		if plan.operations[0].destination == plan.operations[1].destination {
			t.Errorf("both clips go to %q", plan.operations[0].destination)
		}
		for _, op := range plan.operations {
			folder, name := filepath.Split(op.destination)
			folder = filepath.Clean(folder)
			if filepath.Dir(folder) != out {
				t.Fatalf("%q is not one folder below %q", op.destination, out)
			}
			for _, part := range []string{filepath.Base(folder), name} {
				// IsLocal knows the names this system keeps for devices.
				if notOnWindows.MatchString(part) || !filepath.IsLocal(part) {
					t.Errorf("%q is not a valid name", part)
				}
			}
			if !strings.HasSuffix(name, ".mp4") {
				t.Errorf("%q is not an MP4 file", name)
			}
		}
	})
}
