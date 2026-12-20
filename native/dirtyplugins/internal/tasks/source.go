package tasks

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// sourceError is a failure the user may read: source URLs and keys never appear in it.
type sourceError string

func (e sourceError) Error() string { return string(e) }

const remoteSceneFields = "id tags { id name }"

// tagSource sends bounded GraphQL requests to one stash-box endpoint, no faster
// than the rate Stash is configured to use with it.
type tagSource struct {
	endpoint string
	apiKey   string
	interval time.Duration
	requests int
	client   *http.Client
}

// sourceClient follows no redirects, which could carry the API key to another host.
var sourceClient = func() *http.Client {
	return &http.Client{Timeout: 120 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}

// sleep waits between source requests; tests replace it.
var sleep = time.Sleep

// nextRequest is each endpoint's earliest next request, shared by every action in
// this call, so tags and performers from one source keep its configured rate together.
var nextRequest = map[string]time.Time{}

// loadSource reads the selected stash-box and Stash's tag exclusion patterns.
func loadSource(connection *stash.Connection, endpoint string) (*tagSource, []string, error) {
	var data struct {
		Configuration struct {
			General struct {
				StashBoxes []struct {
					Endpoint             string `json:"endpoint"`
					APIKey               string `json:"api_key"`
					MaxRequestsPerMinute int    `json:"max_requests_per_minute"`
				} `json:"stashBoxes"`
			} `json:"general"`
			Scraping struct {
				ExcludeTagPatterns []string `json:"excludeTagPatterns"`
			} `json:"scraping"`
		} `json:"configuration"`
	}
	err := call(connection, `query DirtyTasksTagSource { configuration {
        general { stashBoxes { endpoint api_key max_requests_per_minute } }
        scraping { excludeTagPatterns }
    } }`, nil, &data)
	if err != nil {
		return nil, nil, err
	}
	for _, box := range data.Configuration.General.StashBoxes {
		if box.Endpoint != endpoint {
			continue
		}
		rate := box.MaxRequestsPerMinute
		if rate == 0 {
			rate = 240
		}
		source := &tagSource{endpoint: box.Endpoint, apiKey: box.APIKey, client: sourceClient(),
			interval: time.Duration(float64(time.Minute) / float64(max(1, rate)))}
		return source, nonNil(data.Configuration.Scraping.ExcludeTagPatterns), nil
	}
	return nil, nil, sourceError("The selected tagger source is no longer configured in Stash.")
}

func nonNil[T any](values []T) []T {
	if values == nil {
		return []T{}
	}
	return values
}

type sourceResponse struct {
	Data   map[string]json.RawMessage `json:"data"`
	Errors []struct {
		Path []any `json:"path"`
	} `json:"errors"`
}

// failedFields names the aliases that failed; all is true for an error without a path.
func (r sourceResponse) failedFields() (failed map[string]bool, all bool) {
	failed = map[string]bool{}
	for _, e := range r.Errors {
		if len(e.Path) == 0 {
			all = true
		} else if key, ok := e.Path[0].(string); ok {
			failed[key] = true
		}
	}
	return failed, all
}

func (s *tagSource) call(query string, variables map[string]any) (sourceResponse, error) {
	if wait := time.Until(nextRequest[s.endpoint]); wait > 0 {
		sleep(wait)
	}
	nextRequest[s.endpoint] = time.Now().Add(s.interval)
	s.requests++
	body, err := json.Marshal(map[string]any{"query": query, "variables": variables})
	if err != nil {
		return sourceResponse{}, err
	}
	request, err := http.NewRequest(http.MethodPost, s.endpoint, bytes.NewReader(body))
	if err != nil {
		return sourceResponse{}, sourceError("Could not fetch data from the selected source.")
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "DirtyTasks")
	if s.apiKey != "" {
		request.Header.Set("ApiKey", s.apiKey)
	}
	response, err := s.client.Do(request)
	if err != nil {
		// Transport errors can contain credential-bearing URLs. Keep them private.
		return sourceResponse{}, sourceError("Could not fetch data from the selected source.")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return sourceResponse{}, sourceError("Could not fetch data from the selected source.")
	}
	var result sourceResponse
	decoder := json.NewDecoder(io.LimitReader(response.Body, 64<<20))
	decoder.UseNumber()
	if err := decodeAll(decoder, &result); err != nil {
		return sourceResponse{}, sourceError("Could not fetch data from the selected source.")
	}
	if result.Data == nil {
		return sourceResponse{}, sourceError("The tagger returned an invalid or unsuccessful response.")
	}
	return result, nil
}

// remoteMatch is one source answer: a list of matching scenes, or an error.
type remoteMatch struct {
	scenes []any
	list   bool
	err    error
}

// aliased asks for each ID as its own aliased field, in batches. A request that
// fails gives every ID in its batch that error; a failed field gives failed.
func (s *tagSource) aliased(ids []string, prefix, field, fields string, each func(id string, value json.RawMessage, err error, failed bool)) {
	for start := 0; start < len(ids); start += tagBatchSize {
		batch := ids[start:min(start+tagBatchSize, len(ids))]
		definitions := make([]string, len(batch))
		selections := make([]string, len(batch))
		variables := map[string]any{}
		for i, id := range batch {
			definitions[i] = fmt.Sprintf("$id%d:ID!", i)
			selections[i] = fmt.Sprintf("%s%d:%s(id:$id%d) { %s }", prefix, i, field, i, fields)
			variables[fmt.Sprintf("id%d", i)] = id
		}
		name := "DirtyTasksRemoteTags"
		if prefix == "p" {
			name = "DirtyTasksRemotePerformers"
		}
		result, err := s.call(fmt.Sprintf("query %s(%s) { %s }", name, strings.Join(definitions, ","), strings.Join(selections, " ")), variables)
		failed, all := result.failedFields()
		for i, id := range batch {
			key := fmt.Sprintf("%s%d", prefix, i)
			value, present := result.Data[key]
			each(id, value, err, all || failed[key] || !present)
		}
	}
}

// byIDs finds scenes by their stash-box IDs: each gives zero or one scene, or an error.
func (s *tagSource) byIDs(ids []string) map[string]remoteMatch {
	results := map[string]remoteMatch{}
	s.aliased(ids, "scene", "findScene", remoteSceneFields, func(id string, raw json.RawMessage, err error, failed bool) {
		if err != nil {
			results[id] = remoteMatch{err: err}
			return
		}
		if failed {
			results[id] = remoteMatch{err: sourceError("The tagger could not fetch this scene's tags.")}
			return
		}
		value := decodeValue(raw)
		if value == nil {
			results[id] = remoteMatch{scenes: []any{}, list: true}
			return
		}
		scene, ok := value.(map[string]any)
		if !ok || pythonString(scene["id"]) != id {
			results[id] = remoteMatch{err: sourceError("The tagger returned an unexpected scene identity.")}
			return
		}
		results[id] = remoteMatch{scenes: []any{scene}, list: true}
	})
	return results
}

// byFingerprints matches each scene's fingerprints; an answer can hold several scenes.
func (s *tagSource) byFingerprints(fingerprints [][]fingerprint) []remoteMatch {
	results := make([]remoteMatch, 0, len(fingerprints))
	for start := 0; start < len(fingerprints); start += tagBatchSize {
		batch := fingerprints[start:min(start+tagBatchSize, len(fingerprints))]
		result, err := s.call("query DirtyTasksFingerprintTags($fingerprints:[[FingerprintQueryInput!]!]!) { "+
			"matches:findScenesBySceneFingerprints(fingerprints:$fingerprints) { "+remoteSceneFields+" } }",
			map[string]any{"fingerprints": batch})
		var matches []any
		if err == nil {
			matches, _ = decodeValue(result.Data["matches"]).([]any)
			if len(result.Errors) > 0 || matches == nil || len(matches) != len(batch) {
				err = sourceError("The tagger could not match this batch of scene fingerprints.")
			}
		}
		for i := range batch {
			if err != nil {
				results = append(results, remoteMatch{err: err})
				continue
			}
			list, ok := matches[i].([]any)
			results = append(results, remoteMatch{scenes: list, list: ok})
		}
	}
	return results
}

// decodeAll decodes one JSON value and refuses anything after it, as Python's json.load does.
func decodeAll(decoder *json.Decoder, target any) error {
	if err := decoder.Decode(target); err != nil {
		return err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errors.New("unexpected data after the JSON value")
	}
	return nil
}

func decodeValue(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	decoder.Decode(&value)
	return value
}

// pythonString formats a decoded JSON value like Python's str() for IDs: strings
// as they are and numbers by their literal.
func pythonString(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case json.Number:
		return v.String()
	case nil:
		return "None"
	case bool:
		if v {
			return "True"
		}
		return "False"
	default:
		return fmt.Sprint(v)
	}
}
