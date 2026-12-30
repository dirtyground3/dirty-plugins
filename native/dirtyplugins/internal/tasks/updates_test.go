package tasks

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// catalogue is a Stash with tags, scenes and performers, and the stash-box it is linked to.
type catalogue struct {
	*testing.T
	endpoint   string
	careers    bool // Stash has career_start and career_end instead of career_length
	tags       []localTag
	scenes     []*tagScene
	performers []map[string]any
	source     map[string]string // stash-box ID or file hash to the JSON of its answer
	failing    string            // the stash-box ID its server cannot answer
	edited     map[string]any    // what somebody changes about performers during an update
	asked      int
	writes     []string
}

func newCatalogue(t *testing.T) *catalogue {
	c := &catalogue{T: t, careers: true, source: map[string]string{}}
	server := httptest.NewServer(http.HandlerFunc(c.stashBox))
	t.Cleanup(server.Close)
	c.endpoint = server.URL
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, variables map[string]any, target any) error {
		return json.Unmarshal(mustJSON(c.stash(query, variables)), target)
	}
	return c
}

func (c *catalogue) stashBox(w http.ResponseWriter, r *http.Request) {
	c.asked++
	if key := r.Header.Get("ApiKey"); key != "private-key" {
		c.Errorf("the source got the key %q", key)
	}
	var body struct {
		Query     string
		Variables map[string]json.RawMessage
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		c.Error(err)
	}
	data, errors := map[string]json.RawMessage{}, []any{}
	prefix := "scene"
	if strings.Contains(body.Query, "findPerformer(") {
		prefix = "p"
	}
	for name, raw := range body.Variables {
		var id string
		if err := json.Unmarshal(raw, &id); err != nil {
			c.Error(err)
		}
		alias := prefix + strings.TrimPrefix(name, "id")
		data[alias] = json.RawMessage("null")
		if answer, ok := c.source[id]; ok {
			data[alias] = json.RawMessage(answer)
		}
		if id == c.failing {
			errors = append(errors, map[string]any{"path": []string{alias}, "message": "failed"})
		}
	}
	w.Write(mustJSON(map[string]any{"data": data, "errors": errors}))
}

func (c *catalogue) stash(query string, variables map[string]any) any {
	input, _ := variables["input"].(map[string]any)
	write := func(kind string) {
		c.writes = append(c.writes, kind+" "+strings.ReplaceAll(string(mustJSON(input)), c.endpoint, "BOX"))
	}
	switch {
	case strings.Contains(query, "configuration"):
		return map[string]any{"configuration": map[string]any{
			"general": map[string]any{"stashBoxes": []any{
				map[string]any{"endpoint": c.endpoint, "api_key": "private-key", "max_requests_per_minute": 60000}}},
			"scraping": map[string]any{"excludeTagPatterns": []string{"^excluded", "(unclosed"}}}}
	case strings.Contains(query, "findScenes("):
		return map[string]any{"findScenes": map[string]any{"count": len(c.scenes), "scenes": c.scenes}}
	case strings.Contains(query, "findTags("):
		return map[string]any{"findTags": map[string]any{"count": len(c.tags), "tags": c.tags}}
	case strings.Contains(query, "findPerformers("):
		return map[string]any{"findPerformers": map[string]any{"count": len(c.performers), "performers": c.performers}}
	case strings.Contains(query, "findPerformer("):
		for _, performer := range c.performers {
			if performer["id"] == variables["id"] {
				current := maps.Clone(performer)
				maps.Copy(current, c.edited)
				return map[string]any{"findPerformer": current}
			}
		}
		return map[string]any{"findPerformer": nil}
	case strings.Contains(query, "__type"):
		fields := []any{map[string]string{"name": "career_length"}}
		if c.careers {
			fields = []any{map[string]string{"name": "career_start"}, map[string]string{"name": "career_end"}}
		}
		return map[string]any{"__type": map[string]any{"fields": fields}}
	case strings.Contains(query, "tagCreate"):
		write("tag")
		tag := localTag{ID: fmt.Sprintf("new-%d", len(c.tags)), Name: input["name"].(string)}
		c.tags = append(c.tags, tag)
		return map[string]any{"tagCreate": tag}
	case strings.Contains(query, "bulkSceneUpdate"):
		write("scene")
		return map[string]any{"bulkSceneUpdate": []any{map[string]any{"id": input["ids"].([]string)[0]}}}
	case strings.Contains(query, "performerUpdate"):
		write("performer")
		for _, performer := range c.performers {
			if performer["id"] == input["id"] {
				maps.Copy(performer, input)
			}
		}
		return map[string]any{"performerUpdate": map[string]any{"id": input["id"]}}
	}
	c.Errorf("unexpected query %s", query)
	return nil
}

// scene adds one with the given tags, linked to the source or not.
func (c *catalogue) scene(id, link string, tags ...string) {
	raw := map[string]any{"id": id, "tags": []any{}, "stash_ids": []stashID{}}
	for _, tag := range tags {
		raw["tags"] = append(raw["tags"].([]any), map[string]string{"id": tag})
	}
	if link != "" {
		raw["stash_ids"] = []stashID{{c.endpoint, link}}
	}
	scene := new(tagScene)
	if err := json.Unmarshal(mustJSON(raw), scene); err != nil {
		c.Fatal(err)
	}
	c.scenes = append(c.scenes, scene)
}

func (c *catalogue) tagged() {
	c.tags = []localTag{{ID: "1", Name: "Existing"}, {ID: "2", Name: "Second", Aliases: []string{"Alias name"}},
		{ID: "3", Name: "Straße"}, {ID: "9", Name: "Local only"}}
	c.scene("1", "s1", "1", "9")
	c.scene("2", "s2")
	c.scene("3", "missing")
	c.scene("4", "broken")
	c.scene("5", "s5", "1")
	c.scene("6", "")
	c.scene("8", "s8")
	c.source = map[string]string{
		"s1":     `{"id":"s1","tags":[{"id":"t-new","name":" New tag "},{"id":"t-1","name":"existing"}]}`,
		"s5":     `{"id":"s5","tags":[{"id":"t-x","name":"Excluded thing"}]}`,
		"s8":     `{"id":"s8","tags":[{"id":"t-s","name":"STRASSE"}]}`,
		"broken": `{"id":"broken","tags":[]}`,
		"s2":     `{"id":"s2","tags":[{"id":"t-2","name":"alias name"}]}`,
	}
	c.failing = "broken"
}

func update(t *testing.T, p *plugin, mode string, args map[string]any) map[string]any {
	t.Helper()
	var result map[string]any
	all := map[string]any{"task": "organization"}
	maps.Copy(all, args)
	p.must(mode, all, &result)
	return result
}

func expect(t *testing.T, label string, got map[string]any, want map[string]any) {
	t.Helper()
	for key, value := range want {
		if string(mustJSON(got[key])) != string(mustJSON(value)) {
			t.Errorf("%s: %s = %v, want %v (%v)", label, key, got[key], value, got)
		}
	}
}

func TestSceneTagsMergeFromTheSource(t *testing.T) {
	c, p := newCatalogue(t), newPlugin(t)
	c.tagged()
	p.store(map[string]any{"tagUpdateEnabled": true, "taggerEndpoint": c.endpoint, "tagUpdateMode": "merge"}, nil)
	expect(t, "first run", update(t, p, "updateTags", nil), map[string]any{"completed": 3, "failed": 1, "skipped": 2,
		"unchanged": 1, "cached": 0, "tags_added": 3, "tags_removed": 0, "requests": 1})
	for _, want := range []string{"could not update tags for scene 4", "ignored an invalid tag-exclusion pattern"} {
		if !strings.Contains(p.log.String(), want) {
			t.Errorf("the log lacks %q:\n%s", want, p.log.String())
		}
	}
	if strings.Contains(p.log.String(), "private-key") {
		t.Error("the log shows the source's key")
	}
	want := []string{
		`tag {"name":"New tag","stash_ids":[{"endpoint":"BOX","stash_id":"t-new"}]}`,
		`scene {"ids":["1"],"tag_ids":{"ids":["new-4"],"mode":"ADD"}}`,
		`scene {"ids":["2"],"tag_ids":{"ids":["2"],"mode":"ADD"}}`,
		`scene {"ids":["8"],"tag_ids":{"ids":["3"],"mode":"ADD"}}`,
	}
	if !slices.Equal(c.writes, want) {
		t.Errorf("writes = %s\nwant %s", strings.Join(c.writes, "\n"), strings.Join(want, "\n"))
	}
	// Only the scene that failed is asked again within a day, unless the user asks for all.
	expect(t, "second run", update(t, p, "updateTags", nil), map[string]any{"cached": 6, "failed": 1, "requests": 1})
	expect(t, "forced run", update(t, p, "updateTags", map[string]any{"force": true}), map[string]any{"cached": 0, "requests": 1})
}

func TestSceneTagsCanLeaveMissingOnesOut(t *testing.T) {
	c, p := newCatalogue(t), newPlugin(t)
	c.tagged()
	p.store(map[string]any{"tagUpdateEnabled": true, "taggerEndpoint": c.endpoint, "tagUpdateMode": "merge", "tagCreateMissing": false}, nil)
	expect(t, "without creating", update(t, p, "updateTags", nil), map[string]any{"completed": 2, "unchanged": 2, "tags_added": 2})
	if slices.ContainsFunc(c.writes, func(write string) bool { return strings.HasPrefix(write, "tag ") }) {
		t.Errorf("a missing tag was created: %v", c.writes)
	}
}

func TestSceneTagsReplaceNeverClearsAScene(t *testing.T) {
	c, p := newCatalogue(t), newPlugin(t)
	c.tagged()
	p.store(map[string]any{"tagUpdateEnabled": true, "taggerEndpoint": c.endpoint, "tagUpdateMode": "replace"}, nil)
	expect(t, "replace", update(t, p, "updateTags", nil), map[string]any{"completed": 3, "tags_added": 3, "tags_removed": 1})
	if want := `scene {"ids":["1"],"tag_ids":{"ids":["1","new-4"],"mode":"SET"}}`; !slices.Contains(c.writes, want) {
		t.Errorf("scene 1 keeps a tag the source lacks: %v", c.writes)
	}
	// All of the source's tags for scene 5 are excluded.
	if slices.ContainsFunc(c.writes, func(write string) bool { return strings.HasPrefix(write, `scene {"ids":["5"]`) }) {
		t.Errorf("a scene without source tags changed: %v", c.writes)
	}
}

func TestUpdatesThatAreOffAskNobody(t *testing.T) {
	c, p := newCatalogue(t), newPlugin(t)
	p.store(map[string]any{"taggerEndpoint": c.endpoint, "performerUpdateEnabled": true, "performerEndpoint": c.endpoint}, nil)
	expect(t, "off", update(t, p, "updateTags", nil),
		map[string]any{"skipped": true, "reason": "Tag updates are disabled or no source is selected."})
	expect(t, "another trigger", update(t, p, "updatePerformers", map[string]any{"automationTrigger": "scan"}),
		map[string]any{"skipped": true, "reason": "Running strategy changed before the task started."})
	if c.asked != 0 {
		t.Errorf("the source was asked %d times", c.asked)
	}
}

func (c *catalogue) performer(id string, links ...string) map[string]any {
	ids := []stashID{}
	for _, link := range links {
		ids = append(ids, stashID{c.endpoint, link})
	}
	performer := map[string]any{"id": id, "name": "Performer " + id, "stash_ids": ids, "alias_list": []string{}, "urls": []string{}}
	c.performers = append(c.performers, performer)
	return performer
}

func (c *catalogue) detailed() {
	maps.Copy(c.performer("1", "p1"), map[string]any{"name": "Ann", "alias_list": []string{"A"}, "country": "DE"})
	c.performer("2", "p2", "p2b") // linked twice
	c.performer("3", "deleted")
	c.performer("4", "missing")
	c.performer("5", "p5")["gender"] = "MALE"
	c.source = map[string]string{
		"p1": `{"id":"p1","name":"Ann","gender":"FEMALE","aliases":["a","B","ann"],"urls":[{"url":"https://example.test/ann"},{"url":""}],
			"height":170,"band_size":34,"cup_size":"C","waist_size":24,"hip_size":34,"ethnicity":"CAUCASIAN","eye_color":"BLUE_GREEN",
			"country":"FR","career_start_year":2010,"tattoos":[{"location":"arm","description":"rose"},{"location":"back"}],"breast_type":"NATURAL"}`,
		"deleted": `{"id":"deleted","deleted":true}`,
		"p5":      `{"id":"p5","gender":"MALE"}`,
	}
}

func TestPerformerDetailsMergeFromTheSource(t *testing.T) {
	for careers, career := range map[bool]string{true: `"career_start":"2010"`, false: `"career_length":"2010 -"`} {
		c, p := newCatalogue(t), newPlugin(t)
		c.careers = careers
		c.detailed()
		p.store(map[string]any{"performerUpdateEnabled": true, "performerEndpoint": c.endpoint, "performerUpdateMode": "merge"}, nil)
		expect(t, career, update(t, p, "updatePerformers", nil), map[string]any{"completed": 1, "skipped": 3, "unchanged": 1, "failed": 0})
		// The country Stash already has stays.
		want := `performer {"alias_list":["A","B"],` + career + `,"ethnicity":"Caucasian","eye_color":"Blue Green","fake_tits":"Natural",` +
			`"gender":"FEMALE","height_cm":170,"id":"1","measurements":"34C-24-34","tattoos":"arm, rose; back","urls":["https://example.test/ann"]}`
		if !slices.Equal(c.writes, []string{want}) {
			t.Errorf("writes = %v\nwant %s", c.writes, want)
		}
		expect(t, "second run", update(t, p, "updatePerformers", nil), map[string]any{"cached": 4, "skipped": 1, "completed": 0})
	}
}

func TestPerformerUpdateKeepsEditsMadeMeanwhile(t *testing.T) {
	for name, test := range map[string]struct {
		edited map[string]any
		writes int
		result map[string]any
	}{
		"alias":       {map[string]any{"alias_list": []string{"Typed now"}, "eye_color": "Green"}, 1, map[string]any{"completed": 1, "failed": 0}},
		"other links": {map[string]any{"stash_ids": []stashID{}}, 0, map[string]any{"completed": 0, "failed": 1}},
	} {
		c, p := newCatalogue(t), newPlugin(t)
		c.detailed()
		c.edited = test.edited
		p.store(map[string]any{"performerUpdateEnabled": true, "performerEndpoint": c.endpoint, "performerUpdateMode": "merge"}, nil)
		expect(t, name, update(t, p, "updatePerformers", nil), test.result)
		if len(c.writes) != test.writes || test.writes > 0 && (!strings.Contains(c.writes[0], `"Typed now"`) || strings.Contains(c.writes[0], "eye_color")) {
			t.Errorf("%s: writes = %v", name, c.writes)
		}
	}
}

func TestPerformerDetailsLeftOutStay(t *testing.T) {
	c, p := newCatalogue(t), newPlugin(t)
	c.detailed()
	choose := func(changed ...string) {
		skipped := []string{}
		for _, field := range organizationConstants.PerformerFields {
			if !slices.Contains(changed, field[0]) {
				skipped = append(skipped, field[0])
			}
		}
		p.store(map[string]any{"performerUpdateEnabled": true, "performerEndpoint": c.endpoint, "performerUpdateMode": "replace",
			"performerSkippedFields": skipped}, nil)
	}
	choose("country", "gender")
	update(t, p, "updatePerformers", nil)
	choose("career", "height_cm") // another choice checks everyone again
	update(t, p, "updatePerformers", nil)
	want := []string{`performer {"country":"FR","gender":"FEMALE","id":"1"}`, `performer {"career_start":"2010","height_cm":170,"id":"1"}`}
	if !slices.Equal(c.writes, want) {
		t.Errorf("writes = %v, want %v", c.writes, want)
	}
	choose()
	expect(t, "nothing chosen", update(t, p, "updatePerformers", nil), map[string]any{"skipped": true, "reason": "No performer details are selected."})
}

func TestARunWithOnlyFailuresFailsItsJob(t *testing.T) {
	c, p := newCatalogue(t), newPlugin(t)
	c.performer("6", "bad")
	c.source["bad"] = `{"id":"bad","aliases":[null,"Fine"]}`
	p.store(map[string]any{"performerUpdateEnabled": true, "performerEndpoint": c.endpoint}, nil)
	output, err := Run("updatePerformers", request(organization), p.root, &p.log)
	if err != nil || ExitCode(output) != 1 || len(c.writes) != 0 {
		t.Fatalf("output %v, %v; writes %v", output, err, c.writes)
	}
	if !strings.Contains(p.log.String(), "could not update performer 6") {
		t.Errorf("log = %s", p.log.String())
	}
}
