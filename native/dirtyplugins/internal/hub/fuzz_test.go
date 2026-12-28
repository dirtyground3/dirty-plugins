package hub

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

// Whatever DirtyMultiscreen's page sends, only a named grid of a possible size with an object as its data is saved.
func FuzzMultiscreenGrids(f *testing.F) {
	modes := []string{"gridSizeGet", "gridSizeSave", "gridList", "gridGet", "gridSave", "gridRecent",
		"gridKeep", "gridRename", "gridDelete", "layoutList", "layoutSave", "layoutRename", "layoutDelete"}
	f.Add(uint8(4), `{"name":" Two  by two ","rows":2,"columns":2,"data":"{\"panes\":[]}"}`)
	// Each of these is wrong in one way only.
	f.Add(uint8(4), `{"name":"Tall","rows":7,"columns":2,"data":"{}"}`)
	f.Add(uint8(4), `{"name":"Flat","rows":2,"columns":0,"data":"{}"}`)
	f.Add(uint8(4), `{"name":"List","rows":2,"columns":2,"data":" [] "}`)
	f.Add(uint8(4), `{"name":"\u2003","rows":2,"columns":2,"data":"{}"}`)
	f.Add(uint8(10), `{"name":"L","screens":36,"data":"\t{}"}`)
	f.Add(uint8(1), `{"address":" http://localhost:9999 ","rows":1,"columns":6}`)
	f.Add(uint8(8), `{"id":null}`)
	f.Fuzz(func(t *testing.T, which uint8, args string) {
		mode := modes[int(which)%len(modes)]
		if !isGridMode(mode) {
			t.Fatalf("%s is not a grid mode", mode)
		}
		var request gridRequest
		if (protocol.Request{Args: json.RawMessage(args)}).Decode(&request) != nil || request.check(mode) != nil {
			return
		}
		saves := slices.Contains([]string{"gridSave", "gridRecent", "layoutSave"}, mode)
		if saves || strings.HasSuffix(mode, "Rename") || mode == "gridKeep" {
			if length := utf8.RuneCountInString(request.Name); length < 1 || length > maxGridName || strings.TrimSpace(request.Name) != request.Name {
				t.Errorf("%s accepts the name %q", mode, request.Name)
			}
		}
		if saves {
			var data map[string]any
			if err := json.Unmarshal([]byte(request.Data), &data); err != nil || data == nil || len(request.Data) > maxGridBytes {
				t.Errorf("%s accepts the data %q", mode, request.Data)
			}
		}
		if mode == "gridSave" || mode == "gridRecent" || mode == "gridSizeSave" {
			if request.Rows < 1 || request.Rows > maxGridRows || request.Columns < 1 || request.Columns > maxGridColumns {
				t.Errorf("%s accepts %d by %d", mode, request.Rows, request.Columns)
			}
		}
		if (strings.HasSuffix(mode, "Delete") || strings.HasSuffix(mode, "Rename") || mode == "gridGet" || mode == "gridKeep") && request.ID == nil {
			t.Errorf("%s accepts a request that names no saved grid", mode)
		}
	})
}

// Whatever StashDB answers, DirtyStats gets what it asked for or an error.
func FuzzStashDBAnswers(f *testing.F) {
	modes := []string{"stashDbScenes", "stashDbCareers", "stashDbYear", "stashDbCostars"}
	scenes := `{"count":40,"scene_count":30,"career_start_year":2015,"career_end_year":null,"images":[{"url":"http://img/plain"}],"scenes":[
		{"id":"a","title":"New","release_date":"2026-12-01","studio":{"name":"Studio"},"images":[{"url":"https://img/wide","width":2,"height":1}],
		 "performers":[{"performer":{"id":"` + firstID + `"}},{"performer":{"id":"new","name":"New","gender":"FEMALE"}},{"performer":null}]},
		{"id":"b","deleted":true},null,{"release_date":"20260"}]}`
	for mode := range modes {
		f.Add(uint8(mode), scenes)
		f.Add(uint8(mode), `null`)
		f.Add(uint8(mode), `{"count":-9223372036854775808,"scenes":null}`)
		f.Add(uint8(mode), `{"scenes":[{"performers":null,"images":null}]}`)
	}
	question := regexp.MustCompile(`(\w+):(?:queryScenes|findPerformer)\(`)
	args := stashDBRequest{Performers: []string{firstID, secondID}, Studios: []string{firstID}, Exclude: []string{"owned"}, Year: 2026}
	f.Fuzz(func(t *testing.T, which uint8, answer string) {
		if !json.Valid([]byte(answer)) {
			return // refused before any question reads its part
		}
		mode := modes[int(which)%len(modes)]
		result, err := stashDBModes[mode](func(query string, _ []string) (map[string]json.RawMessage, error) {
			data := map[string]json.RawMessage{}
			for _, name := range question.FindAllStringSubmatch(query, -1) {
				data[name[1]] = json.RawMessage(answer)
			}
			return data, nil
		}, args)
		if err != nil {
			return
		}
		if _, err := protocol.JSON(result, true); err != nil {
			t.Fatal(err)
		}
		picture := func(url string) {
			if url != "" && !strings.HasPrefix(url, "https://") {
				t.Errorf("%s shows the picture %q", mode, url)
			}
		}
		switch result := result.(type) {
		case stashDBAnswer:
			if len(result.Performers) != 2 || len(result.Studios) != 1 {
				t.Errorf("counts for %d performers and %d studios", len(result.Performers), len(result.Studios))
			}
			for _, scene := range slices.Concat(result.Newest, result.Popular) {
				picture(scene.Image)
			}
		case stashDBCareers:
			for _, years := range result.Performers {
				if len(years) != stashDBYears || slices.Min(years) < 0 {
					t.Errorf("a career of %v", years)
				}
			}
		case []stashDBScene:
			for _, scene := range result {
				picture(scene.Image)
				if !strings.HasPrefix(scene.Date, "2026") {
					t.Errorf("a scene of %q in 2026", scene.Date)
				}
			}
		case []*stashDBCostar:
			if len(result) > stashDBSuggests {
				t.Errorf("%d suggestions", len(result))
			}
			for _, costar := range result {
				picture(costar.Image)
				if slices.Contains([]string{firstID, secondID, "owned"}, costar.ID) || len(costar.With) == 0 {
					t.Errorf("suggests %+v", costar)
				}
			}
		default:
			t.Fatalf("%s answers a %T", mode, result)
		}
	})
}
