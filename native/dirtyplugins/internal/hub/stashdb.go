package hub

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	stashDBEndpoint  = "https://stashdb.org/graphql"
	stashDBNamespace = "stashDb"
	stashDBListed    = 100
	// StashDB is run by volunteers, so the same question is asked once a day.
	stashDBMaxAge = 24 * time.Hour
	stashDBMostID = 50
	// Careers go back this many years.
	stashDBYears    = 30
	stashDBSuggests = 21
)

var stashDBID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type stashDBRequest struct {
	Performers []string `json:"performers"`
	Studios    []string `json:"studios"`
	Refresh    bool     `json:"refresh"`
	// Performers and genders for suggestions.
	Exclude []string `json:"exclude"`
	Genders []string `json:"genders"`
	Year    int      `json:"year"`
}

type stashDBScene struct {
	ID         string   `json:"id"`
	Title      string   `json:"title"`
	Date       string   `json:"date"`
	Studio     string   `json:"studio"`
	Image      string   `json:"image"`
	Performers []string `json:"performers"`
}

// stashDBAnswer counts the scenes of each performer and studio in the order they
// were asked for, with the newest and most collected scenes of those performers.
type stashDBAnswer struct {
	Total      int            `json:"total"`
	Newest     []stashDBScene `json:"newest"`
	Popular    []stashDBScene `json:"popular"`
	Performers []int          `json:"performers"`
	Studios    []int          `json:"studios"`
}

// stashDBCareers counts the scenes each performer released per year, from From on.
type stashDBCareers struct {
	From       int     `json:"from"`
	Performers [][]int `json:"performers"`
}

// stashDBCostar has worked with the performers in With.
type stashDBCostar struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	With   []string `json:"with"`
	Scenes int      `json:"scenes"`
	Since  int      `json:"since"`
	Until  int      `json:"until"`
	Image  string   `json:"image"`
	shared int
}

type stashDBSaved struct {
	Time   int64           `json:"time"`
	Answer json.RawMessage `json:"answer"`
}

type stashDBImage struct {
	URL           string
	Width, Height int
}

// stashDBPicture prefers the shape it will be shown in.
func stashDBPicture(images []stashDBImage, wide bool) string {
	picture := ""
	for _, image := range images {
		if !strings.HasPrefix(image.URL, "https://") {
			continue
		}
		if image.Width > image.Height == wide {
			return image.URL
		}
		if picture == "" {
			picture = image.URL
		}
	}
	return picture
}

type stashDBList struct {
	Count  int
	Scenes []struct {
		ID          string
		Title       string
		ReleaseDate string `json:"release_date"`
		Deleted     bool
		Studio      struct{ Name string }
		Images      []stashDBImage
		Performers  []struct{ Performer struct{ ID string } }
	}
}

func (list stashDBList) scenes() []stashDBScene {
	scenes := []stashDBScene{}
	for _, found := range list.Scenes {
		if found.Deleted {
			continue
		}
		scene := stashDBScene{found.ID, found.Title, found.ReleaseDate, found.Studio.Name, stashDBPicture(found.Images, true), []string{}}
		for _, performer := range found.Performers {
			scene.Performers = append(scene.Performers, performer.Performer.ID)
		}
		scenes = append(scenes, scene)
	}
	return scenes
}

// stashDBModes answer the questions DirtyStats has about someone's favorites. The
// key stays on the server, and StashDB receives only its own IDs.
var stashDBModes = map[string]func(stashDBAsk, stashDBRequest) (any, error){
	"stashDbScenes":  stashDBScenes,
	"stashDbCareers": stashDBCareerYears,
	"stashDbYear":    stashDBYear,
	"stashDbCostars": stashDBCostars,
}

// stashDBAsk sends one query and returns its fields.
type stashDBAsk func(query string, performers []string) (map[string]json.RawMessage, error)

func runStashDB(mode string, request protocol.Request, root, endpoint string) (any, error) {
	var args stashDBRequest
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	invalid := func(ids []string) bool {
		return slices.ContainsFunc(ids, func(id string) bool { return !stashDBID.MatchString(id) })
	}
	if len(args.Performers) == 0 || len(args.Performers) > stashDBMostID || len(args.Studios) > stashDBMostID ||
		invalid(args.Performers) || invalid(args.Studios) || invalid(args.Exclude) {
		return nil, errors.New("Choose up to 50 StashDB performers and studios")
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	refresh := args.Refresh
	args.Refresh = false
	question, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	key := fmt.Sprintf("%x", sha256.Sum256(append([]byte(mode), question...)))
	if !refresh {
		var saved stashDBSaved
		_, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
			return nil, storage.Metadata(conn, stashDBNamespace, key, &saved)
		})
		if err != nil {
			return nil, err
		}
		if age := time.Since(time.Unix(saved.Time, 0)); age >= 0 && age < stashDBMaxAge {
			return saved.Answer, nil
		}
	}
	ctx := context.Background()
	apiKey, err := stashDBKey(ctx, request, endpoint)
	if err != nil {
		return nil, err
	}
	answer, err := stashDBModes[mode](func(query string, performers []string) (map[string]json.RawMessage, error) {
		return askStashDB(ctx, endpoint, apiKey, query, performers)
	}, args)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(answer)
	if err != nil {
		return nil, err
	}
	return storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		now := time.Now()
		return json.RawMessage(raw), storage.Write(conn, func() error {
			_, err := conn.ExecContext(ctx, "DELETE FROM dirty_metadata WHERE namespace=? AND COALESCE(json_extract(value,'$.time'),0)<?",
				stashDBNamespace, now.Add(-stashDBMaxAge).Unix())
			if err != nil {
				return err
			}
			return storage.PutMetadata(conn, stashDBNamespace, key, stashDBSaved{now.Unix(), raw})
		})
	})
}

func stashDBKey(ctx context.Context, request protocol.Request, endpoint string) (string, error) {
	var stash struct {
		Configuration struct {
			General struct {
				StashBoxes []struct {
					Endpoint string
					APIKey   string `json:"api_key"`
				}
			}
		}
	}
	const query = "query DirtyPluginsStashBoxes{configuration{general{stashBoxes{endpoint api_key}}}}"
	if err := request.ServerConnection.Call(ctx, 15*time.Second, query, nil, &stash); err != nil {
		return "", err
	}
	for _, box := range stash.Configuration.General.StashBoxes {
		if box.Endpoint == endpoint && box.APIKey != "" {
			return box.APIKey, nil
		}
	}
	return "", errors.New("Add StashDB in Stash under Settings > Metadata Providers first")
}

func askStashDB(ctx context.Context, endpoint, key, query string, performers []string) (map[string]json.RawMessage, error) {
	payload := map[string]any{"query": "{" + query + "}"}
	if performers != nil {
		payload = map[string]any{"query": "query($performers:[ID!]!){" + query + "}", "variables": map[string]any{"performers": performers}}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("ApiKey", key)
	client := http.Client{
		Timeout: 30 * time.Second,
		// A redirect would carry the key to another address.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, errors.New("StashDB could not be reached")
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return nil, errors.New("StashDB did not accept the API key saved in Stash")
	}
	var result struct {
		Errors []struct{ Message string }
		Data   map[string]json.RawMessage
	}
	if json.NewDecoder(io.LimitReader(response.Body, 32<<20)).Decode(&result) != nil {
		return nil, fmt.Errorf("StashDB answered with HTTP %d", response.StatusCode)
	}
	if len(result.Errors) > 0 {
		return nil, errors.New("StashDB answered: " + result.Errors[0].Message)
	}
	return result.Data, nil
}

const (
	stashDBSceneFields = "count scenes{id title release_date deleted studio{name} images{url width height} performers{performer{id}}}"
	stashDBCount       = "page:1,per_page:1}){count} "
)

func stashDBLists(data map[string]json.RawMessage, names ...string) ([]stashDBList, error) {
	lists := make([]stashDBList, len(names))
	for i, name := range names {
		if json.Unmarshal(data[name], &lists[i]) != nil {
			return nil, errors.New("StashDB sent an answer this version cannot read")
		}
	}
	return lists, nil
}

// stashDBScenes counts the scenes of each performer and studio and lists the
// newest and most collected ones of all these performers.
func stashDBScenes(ask stashDBAsk, args stashDBRequest) (any, error) {
	var query strings.Builder
	for _, list := range [][2]string{{"newest", "DATE"}, {"popular", "POPULARITY"}} {
		fmt.Fprintf(&query, "%s:queryScenes(input:{performers:{value:$performers,modifier:INCLUDES},page:1,per_page:%d,sort:%s,direction:DESC}){%s} ",
			list[0], stashDBListed, list[1], stashDBSceneFields)
	}
	for i, id := range args.Performers {
		fmt.Fprintf(&query, "p%d:findPerformer(id:%q){scene_count} ", i, id)
	}
	for i, id := range args.Studios {
		fmt.Fprintf(&query, "s%d:queryScenes(input:{studios:{value:[%q],modifier:INCLUDES},%s", i, id, stashDBCount)
	}
	data, err := ask(query.String(), args.Performers)
	if err != nil {
		return nil, err
	}
	lists, err := stashDBLists(data, "newest", "popular")
	if err != nil {
		return nil, err
	}
	// A performer deleted on StashDB is null, which counts as none.
	counts := func(prefix string, ids []string) []int {
		all := make([]int, len(ids))
		for i := range ids {
			var found struct {
				SceneCount int `json:"scene_count"`
				Count      int
			}
			json.Unmarshal(data[fmt.Sprint(prefix, i)], &found)
			all[i] = found.SceneCount + found.Count
		}
		return all
	}
	return stashDBAnswer{lists[0].Count, lists[0].scenes(), lists[1].scenes(), counts("p", args.Performers), counts("s", args.Studios)}, nil
}

// StashDB has no filter for a range of dates, so a year is the difference
// between the scenes released before it and before the next one.
func stashDBCareerYears(ask stashDBAsk, args stashDBRequest) (any, error) {
	careers := stashDBCareers{From: time.Now().Year() - stashDBYears + 1}
	var query strings.Builder
	for i, id := range args.Performers {
		for year := range stashDBYears + 1 {
			fmt.Fprintf(&query, "p%dy%d:queryScenes(input:{performers:{value:[%q],modifier:INCLUDES},date:{value:\"%d-01-01\",modifier:LESS_THAN},%s",
				i, year, id, careers.From+year, stashDBCount)
		}
	}
	data, err := ask(query.String(), nil)
	if err != nil {
		return nil, err
	}
	for i := range args.Performers {
		years := make([]int, stashDBYears)
		before := 0
		for year := range stashDBYears + 1 {
			lists, err := stashDBLists(data, fmt.Sprintf("p%dy%d", i, year))
			if err != nil {
				return nil, err
			}
			if year > 0 {
				years[year-1] = max(0, lists[0].Count-before)
			}
			before = lists[0].Count
		}
		careers.Performers = append(careers.Performers, years)
	}
	return careers, nil
}

// stashDBYear lists the scenes a performer released in a year, newest first.
func stashDBYear(ask stashDBAsk, args stashDBRequest) (any, error) {
	if args.Year < 1900 || args.Year > 2200 {
		return nil, errors.New("Choose a year")
	}
	data, err := ask(fmt.Sprintf("year:queryScenes(input:{performers:{value:[%q],modifier:INCLUDES},date:{value:\"%d-01-01\",modifier:LESS_THAN},page:1,per_page:%d,sort:DATE,direction:DESC}){%s}",
		args.Performers[0], args.Year+1, stashDBListed, stashDBSceneFields), nil)
	if err != nil {
		return nil, err
	}
	lists, err := stashDBLists(data, "year")
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(lists[0].scenes(), func(scene stashDBScene) bool {
		return !strings.HasPrefix(scene.Date, fmt.Sprint(args.Year))
	}), nil
}

// stashDBCostars suggests performers from the most collected scenes of each
// favorite, so a favorite with thousands of scenes counts as much as the others.
func stashDBCostars(ask stashDBAsk, args stashDBRequest) (any, error) {
	var query strings.Builder
	for i, id := range args.Performers {
		fmt.Fprintf(&query, "p%d:queryScenes(input:{performers:{value:[%q],modifier:INCLUDES},page:1,per_page:%d,sort:POPULARITY,direction:DESC}){scenes{id performers{performer{id name gender deleted}}}} ",
			i, id, stashDBListed)
	}
	data, err := ask(query.String(), nil)
	if err != nil {
		return nil, err
	}
	skip := make(map[string]bool)
	for _, id := range append(slices.Clone(args.Exclude), args.Performers...) {
		skip[id] = true
	}
	found := make(map[string]*stashDBCostar)
	seen := make(map[string]bool)
	for i, favorite := range args.Performers {
		var list struct {
			Scenes []struct {
				ID         string
				Performers []struct {
					Performer struct {
						ID, Name, Gender string
						Deleted          bool
					}
				}
			}
		}
		if json.Unmarshal(data[fmt.Sprint("p", i)], &list) != nil {
			return nil, errors.New("StashDB sent an answer this version cannot read")
		}
		for _, scene := range list.Scenes {
			for _, entry := range scene.Performers {
				performer := entry.Performer
				if skip[performer.ID] || performer.Deleted || len(args.Genders) > 0 && !slices.Contains(args.Genders, performer.Gender) {
					continue
				}
				costar := found[performer.ID]
				if costar == nil {
					costar = &stashDBCostar{ID: performer.ID, Name: performer.Name, With: []string{}}
					found[performer.ID] = costar
				}
				if !slices.Contains(costar.With, favorite) {
					costar.With = append(costar.With, favorite)
				}
				if appearance := performer.ID + scene.ID; !seen[appearance] {
					seen[appearance] = true
					costar.shared++
				}
			}
		}
	}
	costars := slices.SortedFunc(maps.Values(found), func(a, b *stashDBCostar) int {
		return cmp.Or(len(b.With)-len(a.With), b.shared-a.shared, strings.Compare(a.Name, b.Name))
	})
	costars = costars[:min(len(costars), stashDBSuggests)]
	if len(costars) == 0 {
		return []*stashDBCostar{}, nil
	}
	query.Reset()
	for i, costar := range costars {
		fmt.Fprintf(&query, "p%d:findPerformer(id:%q){scene_count career_start_year career_end_year images{url width height}} ", i, costar.ID)
	}
	if data, err = ask(query.String(), nil); err != nil {
		return nil, err
	}
	for i, costar := range costars {
		var details struct {
			SceneCount int `json:"scene_count"`
			Start      int `json:"career_start_year"`
			End        int `json:"career_end_year"`
			Images     []stashDBImage
		}
		json.Unmarshal(data[fmt.Sprint("p", i)], &details)
		costar.Scenes, costar.Since, costar.Until = details.SceneCount, details.Start, details.End
		costar.Image = stashDBPicture(details.Images, false)
	}
	return costars, nil
}
