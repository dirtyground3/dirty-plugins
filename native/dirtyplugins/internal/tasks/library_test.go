package tasks

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// plugin runs DirtyTasks operations as Stash does, on a database of its own.
type plugin struct {
	*testing.T
	root string
	log  bytes.Buffer // of the latest operation
}

func newPlugin(t *testing.T) *plugin {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	return &plugin{T: t, root: t.TempDir()}
}

// run decodes an operation's answer into target.
func (p *plugin) run(mode string, args map[string]any, target any) error {
	p.Helper()
	p.log.Reset()
	output, err := Run(mode, request(args), p.root, &p.log)
	if err == nil {
		err = json.Unmarshal(mustJSON(output), target)
	}
	return err
}

func (p *plugin) must(mode string, args map[string]any, target any) {
	p.Helper()
	if err := p.run(mode, args, target); err != nil {
		p.Fatalf("%s: %v\n%s", mode, err, p.log.String())
	}
}

func (p *plugin) store(organization, triggers map[string]any) {
	p.Helper()
	if _, err := storage.WithDatabase(p.root, func(conn *sql.Conn, _ string) (any, error) {
		save(p.T, conn, map[string]any{"organization": organization, "execution": triggers})
		return nil, nil
	}); err != nil {
		p.Fatal(err)
	}
}

type libraryFile struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Basename string `json:"basename"`
}

type libraryScene struct {
	ID        string            `json:"id"`
	Title     string            `json:"title"`
	Date      string            `json:"date"`
	Organized bool              `json:"organized"`
	Studio    map[string]string `json:"studio"`
	Files     []*libraryFile    `json:"files"`
}

// library is a Stash whose video files are on disk, so its moves are real ones.
type library struct {
	fakeStash // its job queue
	base      string
	scenes    []*libraryScene
	moved     []string            // file IDs, in order
	checking  func(fileID string) // runs right before a file is checked for its move
}

func (l *library) source(name string) string { return filepath.Join(l.base, "library", name) }

// newLibrary has one scene for each thing that can happen to a file.
func newLibrary(t *testing.T) *library {
	l := &library{base: realTempDir(t)}
	add := func(id, title string, files map[string]string) *libraryScene {
		scene := &libraryScene{ID: id, Title: title, Date: "2021-05-01", Studio: map[string]string{"name": "Studio"}}
		for _, fileID := range slices.Sorted(maps.Keys(files)) {
			path := filepath.Join(l.base, filepath.FromSlash(files[fileID]))
			l.write(t, path, fileID)
			scene.Files = append(scene.Files, &libraryFile{fileID, path, filepath.Base(path)})
		}
		l.scenes = append(l.scenes, scene)
		return scene
	}
	if err := os.MkdirAll(l.source("b"), 0o755); err != nil {
		t.Fatal(err)
	}
	add("1", "Morning", map[string]string{"11": "library/a/in/first.mp4", "12": "library/a/in/second.mkv"})
	gone := add("2", "Gone", map[string]string{"21": "library/a/in/gone.mp4"})
	if err := os.Remove(gone.Files[0].Path); err != nil {
		t.Fatal(err)
	}
	add("3", "Outside", map[string]string{"31": "elsewhere/outside.mp4"})
	add("4", "Twin", map[string]string{"41": "library/a/x/twin.mp4"})
	add("5", "Twin", map[string]string{"51": "library/a/y/twin.mp4"})
	add("6", "Placed", map[string]string{"61": "library/a/Studio/2021/2021-05-01 - Placed.mp4"})
	add("7", "Taken", map[string]string{"71": "library/a/in/taken.mp4"})
	l.write(t, filepath.Join(l.source("a"), "Studio", "2021", "2021-05-01 - Taken.mp4"), "unknown to Stash")
	add("8", "CON", map[string]string{"81": "library/a/in/con.mp4"}).Date = ""
	far := add("9", "Travel far", map[string]string{"91": "library/a/in/travel.mp4"})
	far.Studio, far.Organized = nil, true

	l.install(t)
	jobs := call
	t.Cleanup(func() { call = jobs })
	call = func(connection *stash.Connection, query string, variables map[string]any, target any) error {
		if answer := l.answer(t, query, variables); answer != nil {
			return json.Unmarshal(mustJSON(answer), target)
		}
		return jobs(connection, query, variables, target)
	}
	return l
}

func (l *library) write(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func (l *library) file(id string) *libraryFile {
	for _, scene := range l.scenes {
		for _, file := range scene.Files {
			if file.ID == id {
				return file
			}
		}
	}
	return nil
}

func (l *library) answer(t *testing.T, query string, variables map[string]any) any {
	var asked struct {
		IDs    []string `json:"ids"`
		Filter struct {
			Page    int `json:"page"`
			PerPage int `json:"per_page"`
		} `json:"filter"`
		Scene struct {
			Title     *struct{ Value string } `json:"title"`
			Organized *bool                   `json:"organized"`
		} `json:"scene"`
		Input struct {
			IDs      []string `json:"ids"`
			Folder   string   `json:"destination_folder"`
			Basename string   `json:"destination_basename"`
		} `json:"input"`
	}
	if err := json.Unmarshal(mustJSON(variables), &asked); err != nil {
		t.Fatal(err)
	}
	switch {
	case strings.Contains(query, "configuration"):
		return map[string]any{"configuration": map[string]any{"general": map[string]any{"stashes": []any{
			map[string]any{"path": l.source("a")}, map[string]any{"path": l.source("b")},
			map[string]any{"path": filepath.Join(l.base, "images"), "excludeVideo": true}}}}}
	case strings.Contains(query, "findScenes("):
		found := []*libraryScene{}
		for _, scene := range l.scenes {
			if (asked.IDs == nil || slices.Contains(asked.IDs, scene.ID)) &&
				(asked.Scene.Title == nil || strings.Contains(scene.Title, asked.Scene.Title.Value)) &&
				(asked.Scene.Organized == nil || scene.Organized == *asked.Scene.Organized) {
				found = append(found, scene)
			}
		}
		start := min((asked.Filter.Page-1)*asked.Filter.PerPage, len(found))
		page := found[start:min(start+asked.Filter.PerPage, len(found))]
		return map[string]any{"findScenes": map[string]any{"count": len(found), "scenes": page}}
	case strings.Contains(query, "findFiles("):
		if l.checking != nil {
			l.checking(asked.IDs[0])
		}
		return map[string]any{"findFiles": map[string]any{"files": []*libraryFile{l.file(asked.IDs[0])}}}
	case strings.Contains(query, "moveFiles"):
		file := l.file(asked.Input.IDs[0])
		if asked.Input.Basename != "" {
			file.Basename = asked.Input.Basename
		}
		target := filepath.Join(asked.Input.Folder, file.Basename)
		if _, err := os.Lstat(target); err == nil {
			t.Errorf("file %s would replace %s", file.ID, target)
		}
		if err := os.MkdirAll(asked.Input.Folder, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(file.Path, target); err != nil {
			t.Fatal(err)
		}
		file.Path = target
		l.moved = append(l.moved, file.ID)
		return map[string]any{"moveFiles": true}
	}
	return nil
}

// contents maps every file on disk to what it holds.
func (l *library) contents(t *testing.T) map[string]string {
	t.Helper()
	files := map[string]string{}
	if err := filepath.WalkDir(l.base, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		relative, _ := filepath.Rel(l.base, path)
		files[filepath.ToSlash(relative)] = string(data)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return files
}

// strategy sends one scene to the other source and sorts the rest by studio and year.
func (l *library) strategy(changes map[string]any) map[string]any {
	settings := map[string]any{"moveEnabled": true, "renameEnabled": true,
		"moveRules": []any{
			map[string]any{"name": "Far", "destinationRoot": l.source("b"), "hierarchyLevels": []string{"{studio}"},
				"condition": map[string]any{"scene": map[string]any{"title": map[string]any{"value": "far", "modifier": "INCLUDES"}}}},
			map[string]any{"name": "Rest", "hierarchyLevels": []string{"{studio}", "{year}"},
				"condition": map[string]any{"scene": map[string]any{"organized": false}}},
		},
		"renameRules": []any{map[string]any{"pattern": "{date} - {title}"}}}
	maps.Copy(settings, changes)
	return settings
}

type previewed struct {
	Strategy   string `json:"strategy_hash"`
	Digest     string `json:"plan_digest"`
	Operations []struct {
		FileID string `json:"file_id"`
		Status string `json:"status"`
	} `json:"operations"`
}

func (p previewed) confirm() map[string]any {
	return map[string]any{"task": "organization", "expectedStrategyHash": p.Strategy, "expectedPlanDigest": p.Digest}
}

func (p previewed) statuses() map[string]string {
	statuses := map[string]string{}
	for _, operation := range p.Operations {
		statuses[operation.FileID] = operation.Status
	}
	return statuses
}

type applied struct {
	Completed, Failed  int
	Skipped, Coalesced bool
	Reason             string
}

var organization = map[string]any{"task": "organization"}

func TestPreviewedFilesMoveAndNoneIsLost(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	p.store(l.strategy(nil), nil)
	before := l.contents(t)
	var preview, again previewed
	p.must("preview", organization, &preview)
	want := map[string]string{"11": "ready", "12": "ready", "21": "warning", "31": "blocked", "41": "blocked",
		"51": "blocked", "61": "unchanged", "71": "blocked", "81": "blocked", "91": "ready"}
	if got := preview.statuses(); !maps.Equal(got, want) {
		t.Fatalf("statuses = %v, want %v", got, want)
	}

	var result applied
	stale := preview.confirm()
	stale["expectedPlanDigest"] = strings.Repeat("0", 64)
	if err := p.run("execute", stale, &result); err == nil || !strings.Contains(err.Error(), "preview could not be found") {
		t.Fatalf("a preview nobody confirmed ran: %+v, %v", result, err)
	}
	if len(l.moved) != 0 || !maps.Equal(l.contents(t), before) {
		t.Fatalf("files changed before the preview was confirmed: %v", l.moved)
	}

	p.must("execute", preview.confirm(), &result)
	if result.Completed != 3 || result.Failed != 0 {
		t.Fatalf("result = %+v", result)
	}
	after := maps.Clone(before)
	for from, to := range map[string]string{
		"library/a/in/first.mp4":  "library/a/Studio/2021/2021-05-01 - Morning - file-11.mp4", // two files of one scene
		"library/a/in/second.mkv": "library/a/Studio/2021/2021-05-01 - Morning - file-12.mkv",
		"library/a/in/travel.mp4": "library/b/Unknown/2021-05-01 - Travel far.mp4",
	} {
		after[to] = after[from]
		delete(after, from)
	}
	if got := l.contents(t); !maps.Equal(got, after) {
		t.Fatalf("files = %v\nwant %v", got, after)
	}

	p.must("preview", organization, &again)
	if statuses := again.statuses(); statuses["11"] != "unchanged" || statuses["91"] != "unchanged" {
		t.Fatalf("moved files would move again: %v", statuses)
	}
}

func TestOnlyThePrimaryFileMoves(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	p.store(l.strategy(map[string]any{"renameEnabled": false, "moveRules": []any{
		map[string]any{"hierarchyLevels": []string{"{studio}"}, "primaryOnly": true}}}), nil)
	var preview previewed
	p.must("preview", organization, &preview)
	if statuses := preview.statuses(); statuses["11"] != "ready" || statuses["12"] != "unchanged" {
		t.Fatalf("statuses = %v", statuses)
	}
	var result applied
	p.must("execute", preview.confirm(), &result)
	for id, want := range map[string]string{"11": "library/a/Studio/first.mp4", "12": "library/a/in/second.mkv"} {
		if want = filepath.Join(l.base, filepath.FromSlash(want)); l.file(id).Path != want {
			t.Errorf("file %s is at %s, want %s", id, l.file(id).Path, want)
		}
	}
}

// Files of one scene get a number, unless only the primary one is renamed or a name cannot be made.
func TestNamesOfSeveralFilesInOneScene(t *testing.T) {
	for _, test := range []struct {
		name, title string
		rule        map[string]any
		first       string
		second      string
	}{
		{"all files", "Morning", map[string]any{"pattern": "{title}"}, "Morning - file-11.mp4", "Morning - file-12.mkv"},
		{"only primary", "Morning", map[string]any{"pattern": "{title}", "primaryOnly": true}, "Morning.mp4", "second.mkv"},
		{"nothing to fill in", "", map[string]any{"pattern": "{title}"}, "first.mp4", "second.mkv"},
	} {
		t.Run(test.name, func(t *testing.T) {
			l, p := newLibrary(t), newPlugin(t)
			l.scenes[0].Title = test.title
			p.store(l.strategy(map[string]any{"renameRules": []any{test.rule}}), nil)
			var preview previewed
			p.must("preview", organization, &preview)
			var result applied
			p.must("execute", preview.confirm(), &result)
			got := [2]string{filepath.Base(l.file("11").Path), filepath.Base(l.file("12").Path)}
			if want := [2]string{test.first, test.second}; got != want {
				t.Fatalf("names = %q, want %q", got, want)
			}
		})
	}
}

// Recorded previews go once they have run or a newer one replaces them, but never while a confirmed run may need them.
func TestRecordedPreviewsDoNotPileUp(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	recorded := func() (digests []string) {
		t.Helper()
		if _, err := storage.WithDatabase(p.root, func(conn *sql.Conn, _ string) (_ any, err error) {
			digests, err = storage.Query(conn, func(row storage.Row, digest *string) error { return row.Scan(digest) },
				"SELECT key FROM dirty_metadata WHERE namespace=?", reviewNamespace)
			return nil, err
		}); err != nil {
			t.Fatal(err)
		}
		return digests
	}
	preview := func(pattern string) (made previewed) {
		t.Helper()
		p.store(l.strategy(map[string]any{"renameRules": []any{map[string]any{"pattern": pattern}}}), nil)
		p.must("preview", organization, &made)
		return made
	}
	preview("{title}")
	first := preview("{title} {date}")
	if got := recorded(); !slices.Equal(got, []string{first.Digest}) {
		t.Fatalf("a replaced preview stays: %v", got)
	}
	job := map[string]string{"id": "1", "status": "READY", "description": "Running plugin task: " + organizationPrefix + " apply"}
	l.jobs = []map[string]string{job}
	second := preview("{date} {title}")
	if got := recorded(); len(got) != 2 || !slices.Contains(got, first.Digest) {
		t.Fatalf("a queued run lost its preview: %v", got)
	}
	var result applied
	p.must("execute", second.confirm(), &result)
	if got := recorded(); result.Completed == 0 || !slices.Contains(got, second.Digest) {
		t.Fatalf("another queued run lost its preview: %+v, %v", result, got)
	}
	job["status"] = "RUNNING" // the run itself
	p.must("execute", second.confirm(), &result)
	if got := recorded(); !slices.Equal(got, []string{first.Digest}) {
		t.Fatalf("a used preview stays: %v", got)
	}
}

// Listing every collision for every file made a preview of 3,000 equal names half a gigabyte.
func TestCollisionsListOnlyTheFirstScenes(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	for id := 100; id < 140; id++ {
		name := strconv.Itoa(id)
		path := filepath.Join(l.source("a"), name, "twin.mp4")
		l.write(t, path, name)
		l.scenes = append(l.scenes, &libraryScene{ID: name, Title: "Twin", Date: "2021-05-01", Studio: map[string]string{"name": "Studio"},
			Files: []*libraryFile{{name, path, "twin.mp4"}}})
	}
	p.store(l.strategy(nil), nil)
	var preview struct {
		Operations []struct {
			FileID string           `json:"file_id"`
			Status string           `json:"status"`
			Scenes []map[string]any `json:"blocked_scenes"`
			Total  int              `json:"blocked_scenes_total"`
		} `json:"operations"`
	}
	p.must("preview", organization, &preview)
	twins := 0
	for _, operation := range preview.Operations {
		if operation.Total > 0 {
			twins++
			if operation.Status != "blocked" || operation.Total != 42 || len(operation.Scenes) != listedCollisions {
				t.Fatalf("%+v", operation)
			}
		}
	}
	if twins != 42 {
		t.Fatalf("%d of 42 files tell how many scenes collide", twins)
	}
}

// A file replaced after its preview stays, even with the same size and nearly the same time.
func TestFilesChangedAfterThePreviewStay(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	p.store(l.strategy(nil), nil)
	stamp := time.Unix(1797600000, 0)
	replace := func(id, contents string, at time.Time) {
		path := l.file(id).Path
		l.write(t, path, contents)
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	replace("11", "11", stamp)
	replace("12", "12", stamp)
	var preview previewed
	p.must("preview", organization, &preview)
	replace("11", "xx", stamp.Add(100))
	if info, err := os.Stat(l.file("11").Path); err != nil || info.ModTime().Equal(stamp) {
		t.Skipf("the temporary folder does not keep such times: %v", err)
	}
	l.checking = func(id string) {
		if id == "12" {
			replace("12", "yy", stamp.Add(100))
		}
	}
	var result applied
	p.must("execute", preview.confirm(), &result)
	if result.Completed != 1 || result.Failed != 1 {
		t.Fatalf("result = %+v", result)
	}
	files := l.contents(t)
	if !slices.Equal(l.moved, []string{"91"}) || files["library/a/in/first.mp4"] != "xx" || files["library/a/in/second.mkv"] != "yy" {
		t.Fatalf("moved %v: %v", l.moved, files)
	}
}

func TestAutomationMovesOnlyWhatWasApproved(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	triggers := map[string]any{"move": "scan", "rename": "scan"}
	after := func(scenes any) (result applied) {
		t.Helper()
		args := map[string]any{"task": "organization", "automationTrigger": "scan"}
		if scenes != nil {
			args["scenes"] = scenes
		}
		p.must("automation", args, &result)
		return result
	}
	p.store(l.strategy(nil), triggers)
	if result := after(nil); !result.Skipped || !strings.Contains(result.Reason, "not been approved") {
		t.Fatalf("an unapproved strategy ran: %+v", result)
	}
	var preview previewed
	p.must("preview", organization, &preview)
	p.store(l.strategy(map[string]any{"approvedStrategyHash": preview.Strategy, "maxFilenameLength": 90}), triggers)
	if result := after(nil); !result.Skipped || !strings.Contains(result.Reason, "no longer match") {
		t.Fatalf("a changed strategy ran: %+v", result)
	}
	renamed := l.strategy(map[string]any{"approvedStrategyHash": preview.Strategy})
	renamed["moveRules"].([]any)[0].(map[string]any)["name"] = "Another name" // which moves the same files
	p.store(renamed, triggers)
	if result := after([]int{}); !result.Skipped || len(l.moved) != 0 {
		t.Fatalf("a scan without scenes moved %v: %+v", l.moved, result)
	}
	if result := after([]int{9}); result.Completed != 1 || !slices.Equal(l.moved, []string{"91"}) {
		t.Fatalf("a scan of one scene moved %v: %+v", l.moved, result)
	}
	if result := after(nil); result.Completed != 2 || !slices.Equal(l.moved, []string{"91", "11", "12"}) {
		t.Fatalf("the library run moved %v: %+v", l.moved, result)
	}
}

func TestAnInterruptedRunKeepsTheFilesUntilRecovered(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	p.store(l.strategy(nil), nil)
	if _, err := storage.WithDatabase(p.root, func(conn *sql.Conn, _ string) (any, error) {
		return nil, acquire(conn, "organization", "lost")
	}); err != nil {
		t.Fatal(err)
	}
	var preview previewed
	p.must("preview", organization, &preview)
	var result applied
	if err := p.run("execute", preview.confirm(), &result); err != errFileTaskActive {
		t.Fatalf("two runs used the files: %+v, %v", result, err)
	}
	p.must("automation", map[string]any{"task": "organization", "automationTrigger": "scan"}, &result)
	if !result.Coalesced || len(l.moved) != 0 {
		t.Fatalf("an automatic run did not wait: %+v, moved %v", result, l.moved)
	}
	check := func(label string, want bool) {
		t.Helper()
		var status struct{ Required, Recovered bool }
		p.must("organizationRecoveryStatus", nil, &status)
		p.must("recoverOrganization", nil, &status)
		if status.Required != want || status.Recovered != want {
			t.Fatalf("%s: %+v", label, status)
		}
	}
	for i, label := range []string{"organization: apply", "after Scan #12", "after Identify #13", "scheduled Move into folders (Sun 2026-12-20 03:00)"} {
		l.jobs = []map[string]string{{"id": strconv.Itoa(i), "status": "RUNNING", "description": "Running plugin task: DirtyTasks: " + label}}
		check(label, false)
	}
	l.jobs[0]["status"] = "FAILED"
	check("a failed job", true)
	check("a recovered run", false)
	if len(l.queued) != 1 {
		t.Fatalf("the waiting run was queued %d times", len(l.queued))
	}
	if p.must("execute", preview.confirm(), &result); result.Completed != 3 {
		t.Fatalf("after recovery: %+v", result)
	}
}

func TestRuleSummaryCountsEachRulesScenes(t *testing.T) {
	l, p := newLibrary(t), newPlugin(t)
	var summary struct {
		Unmatched, Total int
		Rules            []struct{ Count int }
	}
	p.must("ruleSummary", map[string]any{"task": "organization", "action": "move", "seed": 4, "settings": l.strategy(nil)}, &summary)
	if summary.Total != 9 || summary.Unmatched != 0 || len(summary.Rules) != 2 || summary.Rules[0].Count != 1 || summary.Rules[1].Count != 8 {
		t.Fatalf("summary = %+v", summary)
	}
}
