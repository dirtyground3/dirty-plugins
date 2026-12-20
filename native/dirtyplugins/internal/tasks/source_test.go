package tasks

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// A malformed source answer fails its scene or performer instead of counting as checked.
func TestMalformedSourceAnswersFail(t *testing.T) {
	var scene stashBoxScene
	if err := json.Unmarshal([]byte(`{"id":"s1","tags":null}`), &scene); err != nil {
		t.Fatal(err)
	}
	if got := sceneResult([]remoteMatch{{scenes: []stashBoxScene{scene}}}); got.err == nil {
		t.Fatalf("a missing tag list was accepted: %+v", got)
	}
	if got := sceneResult([]remoteMatch{{scenes: []stashBoxScene{{ID: "s1", Tags: &[]stashBoxTag{{ID: "t", Name: " "}}}}}}); got.err == nil {
		t.Fatal("a tag without a name was accepted")
	}
	var performer stashBoxPerformer
	if err := json.Unmarshal([]byte(`{"id":"p1","aliases":[null,"Fine"]}`), &performer); err != nil || !slices.Contains(performer.Aliases, nil) {
		t.Fatalf("a null alias must stay detectable: %+v, %v", performer, err)
	}
}

// stubSource answers every stash-box request with reply.
func stubSource(t *testing.T, reply string) *tagSource {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(reply)) }))
	t.Cleanup(server.Close)
	return &tagSource{endpoint: server.URL, client: server.Client()}
}

func TestNullSourceItemsFail(t *testing.T) {
	matches := stubSource(t, `{"data":{"matches":[null,[]]}}`).byFingerprints([][]fingerprint{{{"MD5", "a"}}, {{"MD5", "b"}}})
	if matches[0].err == nil || matches[1].err != nil || matches[1].scenes == nil {
		t.Fatalf("a null match must fail and an empty one must not: %+v", matches)
	}
	for _, performer := range []string{`{"id":"r1","urls":[null]}`, `{"id":"r1","tattoos":[null]}`,
		`{"id":"r1","piercings":[null]}`, `{"id":"r1","aliases":[null]}`, `{"id":"r1","height":"tall"}`} {
		found := fetchPerformers(stubSource(t, `{"data":{"p0":`+performer+`}}`), []string{"r1"})["r1"]
		if found.err == nil || found.err.Error() != "The source returned an invalid performer." {
			t.Errorf("%s: %+v", performer, found)
		}
	}
	found := fetchPerformers(stubSource(t, `{"data":{"p0":{"id":"r2"}}}`), []string{"r1"})["r1"]
	if found.err == nil || !strings.Contains(found.err.Error(), "identity") {
		t.Fatalf("another performer's answer must fail: %+v", found)
	}
}

func TestPerformerMergeAndReplace(t *testing.T) {
	local := localPerformer{id: "1", name: "Jane", details: performerDetails{
		text:   map[string]string{"country": "US", "eye_color": ""},
		height: 160,
		lists:  map[string][]string{"alias_list": {"Janie"}},
	}}
	start := 2010
	remote := convertPerformer(stashBoxPerformer{Country: "CA", EyeColor: "BLUE", Height: 170,
		Aliases: []*string{ptr("jane"), ptr("Jane D")}, CareerStartYear: &start}, true)
	merged := performerChanges(local, remote, "merge")
	want := map[string]any{"eye_color": "Blue", "career_start": "2010", "alias_list": []string{"Janie", "Jane D"}}
	if !reflect.DeepEqual(merged, want) {
		t.Fatalf("merge = %v, want %v", merged, want)
	}
	replaced := performerChanges(local, remote, "replace")
	if replaced["country"] != "CA" || replaced["height_cm"] != 170 || !slices.Equal(replaced["alias_list"].([]string), []string{"Jane D"}) {
		t.Fatalf("replace = %v", replaced)
	}
	if got := performerChanges(local, convertPerformer(stashBoxPerformer{}, false), "replace"); len(got) != 0 {
		t.Fatalf("an empty source must change nothing: %v", got)
	}
}

func ptr[T any](value T) *T { return &value }

func TestExitCodeFailsOnlyRunsWithoutSuccess(t *testing.T) {
	for _, c := range []struct {
		output map[string]any
		want   int
	}{
		{map[string]any{"failed": 2, "completed": 0}, 1},
		{map[string]any{"failed": 2, "completed": 1}, 0},
		{map[string]any{"tags": map[string]any{"failed": 1, "completed": 0}, "backup": map[string]any{}}, 1},
		{map[string]any{"skipped": true}, 0},
	} {
		if got := ExitCode(c.output); got != c.want {
			t.Errorf("ExitCode(%v) = %d, want %d", c.output, got, c.want)
		}
	}
}

func TestSceneByIDAnswers(t *testing.T) {
	for reply, want := range map[string]string{
		`{"data":{"scene0":{"id":"s1","tags":"bad"}}}`: "invalid scene match",
		`{"data":{"scene0":{"id":"s2","tags":[]}}}`:    "identity",
		`{"data":{"scene0":null}}`:                     "",
	} {
		found := stubSource(t, reply).byIDs([]string{"s1"})["s1"]
		if want == "" && (found.err != nil || found.scenes == nil || len(found.scenes) != 0) ||
			want != "" && (found.err == nil || !strings.Contains(found.err.Error(), want)) {
			t.Errorf("%s: %+v", reply, found)
		}
	}
}
