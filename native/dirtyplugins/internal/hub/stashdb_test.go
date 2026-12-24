package hub

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const (
	firstID  = "11111111-1111-4111-8111-111111111111"
	secondID = "22222222-2222-4222-8222-222222222222"
)

type stashDBFixture struct {
	t        *testing.T
	root     string
	box      *httptest.Server
	stash    *httptest.Server
	asked    int
	question string
	status   int
	answer   string
	key      string
}

func newStashDBFixture(t *testing.T) *stashDBFixture {
	f := &stashDBFixture{t: t, root: filepath.Join(t.TempDir(), "dirtyPlugins"), status: http.StatusOK, key: "private-key"}
	f.answer = `{"data":{"newest":{"count":40,"scenes":[
		{"id":"a","title":"New","release_date":"2026-12-01","deleted":false,"studio":{"name":"Studio"},
		 "images":[{"url":"https://img/tall","width":1,"height":2},{"url":"https://img/wide","width":2,"height":1}],
		 "performers":[{"performer":{"id":"` + firstID + `"}}]},
		{"id":"gone","deleted":true}]},
		"popular":{"count":40,"scenes":[{"id":"b","title":null,"release_date":null,"studio":null,"images":[{"url":"http://img/plain","width":2,"height":1}],"performers":[]}]},
		"p0":{"scene_count":30},"p1":null,"s0":{"count":7}}}`
	f.box = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.asked++
		if r.Header.Get("ApiKey") != "private-key" {
			t.Errorf("StashDB received the key %q", r.Header.Get("ApiKey"))
		}
		body, _ := io.ReadAll(r.Body)
		f.question = string(body)
		if f.status == http.StatusFound {
			w.Header().Set("Location", f.stash.URL)
		}
		w.WriteHeader(f.status)
		io.WriteString(w, f.answer)
	}))
	t.Cleanup(f.box.Close)
	f.stash = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("ApiKey") != "" {
			t.Error("the StashDB key followed a redirect")
		}
		fmt.Fprintf(w, `{"data":{"configuration":{"general":{"stashBoxes":[{"endpoint":"https://other.example/graphql","api_key":"other"},{"endpoint":%q,"api_key":%q}]}}}}`, f.box.URL, f.key)
	}))
	t.Cleanup(f.stash.Close)
	return f
}

func (f *stashDBFixture) run(args string) (stashDBAnswer, error) {
	var answer stashDBAnswer
	return answer, f.ask("stashDbScenes", args, &answer)
}

func (f *stashDBFixture) ask(mode, args string, target any) error {
	f.t.Helper()
	address, err := url.Parse(f.stash.URL)
	if err != nil {
		f.t.Fatal(err)
	}
	connection := &stash.Connection{Host: address.Hostname(), Port: json.Number(address.Port())}
	result, err := runStashDB(mode, protocol.Request{Args: json.RawMessage(args), ServerConnection: connection}, f.root, f.box.URL)
	if err != nil {
		return err
	}
	return json.Unmarshal(result.(json.RawMessage), target)
}

func TestStashDBAnswersAreAskedOnceADay(t *testing.T) {
	f := newStashDBFixture(t)
	args := `{"performers":["` + firstID + `","` + secondID + `"],"studios":["` + secondID + `"]`
	answer, err := f.run(args + "}")
	if err != nil {
		t.Fatal(err)
	}
	if answer.Total != 40 || !slices.Equal(answer.Performers, []int{30, 0}) || !slices.Equal(answer.Studios, []int{7}) {
		t.Fatalf("counts = %+v", answer)
	}
	if len(answer.Newest) != 1 || answer.Newest[0].Image != "https://img/wide" || !slices.Equal(answer.Newest[0].Performers, []string{firstID}) {
		t.Fatalf("newest = %+v", answer.Newest)
	}
	if len(answer.Popular) != 1 || answer.Popular[0].Image != "" {
		t.Fatalf("popular = %+v", answer.Popular)
	}
	if again, err := f.run(args + "}"); err != nil || f.asked != 1 || again.Total != 40 {
		t.Fatalf("the saved answer was not used: %d requests, %v", f.asked, err)
	}
	if _, err := f.run(args + `,"refresh":true}`); err != nil || f.asked != 2 {
		t.Fatalf("refresh asked %d times, %v", f.asked, err)
	}
	if _, err := f.run(`{"performers":["` + secondID + `"]}`); err != nil || f.asked != 3 {
		t.Fatalf("other performers asked %d times, %v", f.asked, err)
	}
}

func TestStashDBFailuresNeverShowTheKey(t *testing.T) {
	f := newStashDBFixture(t)
	args := `{"performers":["` + firstID + `"]}`
	for status, want := range map[int]string{
		http.StatusUnauthorized: "did not accept the API key",
		http.StatusFound:        "HTTP 302",
		http.StatusBadGateway:   "HTTP 502",
	} {
		f.status, f.answer = status, "not json"
		if _, err := f.run(args); err == nil || !strings.Contains(err.Error(), want) || strings.Contains(err.Error(), "private") {
			t.Errorf("HTTP %d: %v", status, err)
		}
	}
	f.status, f.answer = http.StatusOK, `{"errors":[{"message":"too many"}]}`
	if _, err := f.run(args); err == nil || err.Error() != "StashDB answered: too many" {
		t.Errorf("GraphQL error: %v", err)
	}
	f.key = ""
	if _, err := f.run(args); err == nil || !strings.Contains(err.Error(), "Metadata Providers") {
		t.Errorf("no key: %v", err)
	}
}

func TestStashDBAcceptsOnlyItsOwnIDs(t *testing.T) {
	f := newStashDBFixture(t)
	for _, args := range []string{`{}`, `{"performers":["\"){me{id}}"]}`, `{"performers":["` + firstID + `"],"studios":["1"]}`} {
		if _, err := f.run(args); err == nil {
			t.Errorf("%s was accepted", args)
		}
	}
	if f.asked != 0 {
		t.Error("StashDB was asked")
	}
}

func TestStashDBCareersCountTheScenesOfEachYear(t *testing.T) {
	f := newStashDBFixture(t)
	fields := []string{}
	for year := range stashDBYears + 1 {
		fields = append(fields, fmt.Sprintf(`"p0y%d":{"count":%d}`, year, max(0, year-stashDBYears+2)*5))
	}
	f.answer = `{"data":{` + strings.Join(fields, ",") + `}}`
	var careers stashDBCareers
	if err := f.ask("stashDbCareers", `{"performers":["`+firstID+`"]}`, &careers); err != nil {
		t.Fatal(err)
	}
	years := careers.Performers[0]
	if careers.From != time.Now().Year()-stashDBYears+1 || len(years) != stashDBYears {
		t.Fatalf("careers = %+v", careers)
	}
	if want := []int{0, 5, 5}; !slices.Equal(years[stashDBYears-3:], want) {
		t.Fatalf("the last years = %v, want %v", years[stashDBYears-3:], want)
	}
	if !strings.Contains(f.question, fmt.Sprintf(`%d-01-01`, time.Now().Year()+1)) {
		t.Error("this year is left out")
	}
}

func TestStashDBYearKeepsOnlyThatYear(t *testing.T) {
	f := newStashDBFixture(t)
	f.answer = `{"data":{"year":{"count":3,"scenes":[{"id":"b","release_date":"2019-05-01"},{"id":"a","release_date":"2019"},{"id":"old","release_date":"2018-12-31"}]}}}`
	var scenes []stashDBScene
	if err := f.ask("stashDbYear", `{"performers":["`+firstID+`"],"year":2019}`, &scenes); err != nil {
		t.Fatal(err)
	}
	if len(scenes) != 2 || scenes[0].ID != "b" || scenes[1].ID != "a" {
		t.Fatalf("scenes = %+v", scenes)
	}
	if err := f.ask("stashDbYear", `{"performers":["`+firstID+`"]}`, &scenes); err == nil {
		t.Error("a request without a year was accepted")
	}
}

func TestStashDBCostarsWorkedWithMostFavorites(t *testing.T) {
	f := newStashDBFixture(t)
	person := func(id, gender string) string {
		return `{"performer":{"id":"` + id + `","name":"` + id + `","gender":"` + gender + `"}}`
	}
	scene := func(id string, people ...string) string {
		return `{"id":"` + id + `","performers":[` + strings.Join(people, ",") + `]}`
	}
	first, second := person(firstID, "FEMALE"), person(secondID, "MALE")
	owned := "33333333-3333-4333-8333-333333333333"
	f.answer = `{"data":{
		"p0":{"scenes":[` + scene("1", first, person("one", "FEMALE")) + "," + scene("2", first, person("one", "FEMALE")) + "," +
		scene("3", first, second, person("both", "FEMALE")) + "," + scene("4", first, person("man", "MALE"), person(owned, "FEMALE")) + `],
			"scene_count":9,"career_start_year":2015,"career_end_year":null,"images":[{"url":"https://img/wide","width":2,"height":1},{"url":"https://img/tall","width":1,"height":2}]},
		"p1":{"scenes":[` + scene("3", first, second, person("both", "FEMALE")) + `]}}}`
	var costars []stashDBCostar
	err := f.ask("stashDbCostars", `{"performers":["`+firstID+`","`+secondID+`"],"exclude":["`+owned+`"],"genders":["FEMALE"]}`, &costars)
	if err != nil {
		t.Fatal(err)
	}
	if len(costars) != 2 || costars[0].ID != "both" || !slices.Equal(costars[0].With, []string{firstID, secondID}) || costars[1].ID != "one" {
		t.Fatalf("costars = %+v", costars)
	}
	if top := costars[0]; top.Scenes != 9 || top.Since != 2015 || top.Until != 0 || top.Image != "https://img/tall" {
		t.Fatalf("details = %+v", top)
	}
}
