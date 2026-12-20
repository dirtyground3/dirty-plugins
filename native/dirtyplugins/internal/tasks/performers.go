package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const remotePerformerFields = "id name aliases gender urls { url } birth_date death_date ethnicity country " +
	"eye_color hair_color height cup_size band_size waist_size hip_size breast_type career_start_year " +
	"career_end_year tattoos { location description } piercings { location description } deleted " +
	"merged_into_id"

// Names and disambiguations stay local: together they must be unique in Stash.
// Every detail is a String in Stash except height_cm, an Int.
var performerTextFields = []string{"gender", "birthdate", "death_date", "ethnicity", "country", "eye_color",
	"hair_color", "height_cm", "measurements", "fake_tits", "tattoos", "piercings"}

var performerListFields = []string{"alias_list", "urls"}

// stashBoxPerformer is a performer as a stash-box source returns it.
type stashBoxPerformer struct {
	ID              string              `json:"id"`
	Aliases         []*string           `json:"aliases"`
	Gender          string              `json:"gender"`
	URLs            []*stashBoxURL      `json:"urls"`
	BirthDate       string              `json:"birth_date"`
	DeathDate       string              `json:"death_date"`
	Ethnicity       string              `json:"ethnicity"`
	Country         string              `json:"country"`
	EyeColor        string              `json:"eye_color"`
	HairColor       string              `json:"hair_color"`
	Height          int                 `json:"height"`
	CupSize         string              `json:"cup_size"`
	BandSize        int                 `json:"band_size"`
	WaistSize       int                 `json:"waist_size"`
	HipSize         int                 `json:"hip_size"`
	BreastType      string              `json:"breast_type"`
	CareerStartYear *int                `json:"career_start_year"`
	CareerEndYear   *int                `json:"career_end_year"`
	Tattoos         []*bodyModification `json:"tattoos"`
	Piercings       []*bodyModification `json:"piercings"`
	Deleted         bool                `json:"deleted"`
	MergedIntoID    string              `json:"merged_into_id"`
}

// hasNullItems tells whether a list holds null, which the source schema forbids.
func (p *stashBoxPerformer) hasNullItems() bool {
	return slices.Contains(p.Aliases, nil) || slices.Contains(p.URLs, nil) ||
		slices.Contains(p.Tattoos, nil) || slices.Contains(p.Piercings, nil)
}

type stashBoxURL struct {
	URL string `json:"url"`
}

type bodyModification struct {
	Location    string `json:"location"`
	Description string `json:"description"`
}

// performerDetails are the Stash performer fields an update compares, by input
// field name. An empty text or a zero height means no value.
type performerDetails struct {
	text   map[string]string
	height int
	lists  map[string][]string
}

// titleCase is Stash's enumToStringPtr(value, true): underscores become spaces,
// then title case. NA is no value.
func titleCase(text string) string {
	if text == "NA" {
		return ""
	}
	words := strings.Fields(strings.ToLower(strings.ReplaceAll(text, "_", " ")))
	for i, word := range words {
		runes := []rune(word)
		words[i] = strings.ToUpper(string(runes[0])) + string(runes[1:])
	}
	return strings.Join(words, " ")
}

func modifications(items []*bodyModification) string {
	var parts []string
	for _, item := range items {
		if item.Location == "" {
			continue
		}
		if item.Description != "" {
			parts = append(parts, item.Location+", "+item.Description)
		} else {
			parts = append(parts, item.Location)
		}
	}
	return strings.Join(parts, "; ")
}

func year(value *int) string {
	if value == nil {
		return ""
	}
	return strconv.Itoa(*value)
}

// convertPerformer gives the Stash performer fields of a stash-box performer.
func convertPerformer(remote stashBoxPerformer, careers bool) performerDetails {
	measurements := ""
	if remote.BandSize != 0 && remote.CupSize != "" && remote.WaistSize != 0 && remote.HipSize != 0 {
		measurements = fmt.Sprintf("%d%s-%d-%d", remote.BandSize, remote.CupSize, remote.WaistSize, remote.HipSize)
	}
	aliases := []string{}
	for _, alias := range remote.Aliases {
		aliases = append(aliases, *alias)
	}
	urls := []string{}
	for _, item := range remote.URLs {
		if item.URL != "" {
			urls = append(urls, item.URL)
		}
	}
	details := performerDetails{
		text: map[string]string{
			"gender":       remote.Gender,
			"birthdate":    remote.BirthDate,
			"death_date":   remote.DeathDate,
			"ethnicity":    titleCase(remote.Ethnicity),
			"country":      remote.Country,
			"eye_color":    titleCase(remote.EyeColor),
			"hair_color":   titleCase(remote.HairColor),
			"measurements": measurements,
			"fake_tits":    titleCase(remote.BreastType),
			"tattoos":      modifications(remote.Tattoos),
			"piercings":    modifications(remote.Piercings),
		},
		height: max(0, remote.Height),
		lists:  map[string][]string{"alias_list": aliases, "urls": urls},
	}
	start, end := year(remote.CareerStartYear), year(remote.CareerEndYear)
	switch {
	case careers:
		details.text["career_start"], details.text["career_end"] = start, end
	case start != "" && end == "":
		details.text["career_length"] = start + " -"
	case start == "" && end != "":
		details.text["career_length"] = "- " + end
	case start != "":
		details.text["career_length"] = start + " - " + end
	}
	return details
}

// uniqueFold keeps values without repeats or the name; aliases compare without case, URLs exactly.
func uniqueFold(values []string, name string, folded bool) []string {
	key := pyStrip
	if folded {
		key = fold
	}
	seen := map[string]bool{}
	if name != "" {
		seen[key(name)] = true
	}
	result := []string{}
	for _, value := range values {
		if pyStrip(value) != "" && !seen[key(value)] {
			seen[key(value)] = true
			result = append(result, pyStrip(value))
		}
	}
	return result
}

// performerChanges gives the PerformerUpdateInput fields that differ. Merge only
// fills empty details; Replace lets the source win where it has a value. Lists
// are never sent empty.
func performerChanges(local localPerformer, remote performerDetails, mode string) map[string]any {
	update := map[string]any{}
	for key, wanted := range remote.text {
		if current := local.details.text[key]; wanted != "" && current != wanted && (mode == "replace" || current == "") {
			update[key] = wanted
		}
	}
	if current := local.details.height; remote.height > 0 && current != remote.height && (mode == "replace" || current == 0) {
		update["height_cm"] = remote.height
	}
	for _, key := range performerListFields {
		wanted, current := remote.lists[key], local.details.lists[key]
		if len(wanted) == 0 {
			continue
		}
		values := wanted
		if mode != "replace" {
			values = append(slices.Clone(current), wanted...)
		}
		// Aliases never repeat the local name, which this update keeps.
		name := ""
		if key == "alias_list" {
			name = local.name
		}
		values = uniqueFold(values, name, key == "alias_list")
		if len(values) > 0 && !slices.Equal(values, nonNil(current)) {
			update[key] = values
		}
	}
	return update
}

type localPerformer struct {
	id, name string
	details  performerDetails
	links    []string
}

// decodeLocalPerformer reads a performer with the text fields this update
// requested; which ones exist depends on the Stash version.
func decodeLocalPerformer(raw json.RawMessage, endpoint string, textFields []string) (localPerformer, error) {
	var row struct {
		ID        string    `json:"id"`
		Name      string    `json:"name"`
		HeightCM  int       `json:"height_cm"`
		AliasList []string  `json:"alias_list"`
		URLs      []string  `json:"urls"`
		StashIDs  []stashID `json:"stash_ids"`
	}
	var fields map[string]json.RawMessage
	if err := errors.Join(json.Unmarshal(raw, &row), json.Unmarshal(raw, &fields)); err != nil {
		return localPerformer{}, fmt.Errorf("Stash returned an invalid performer: %w", err)
	}
	p := localPerformer{id: row.ID, name: row.Name, links: []string{}, details: performerDetails{
		text:   make(map[string]string, len(textFields)),
		height: row.HeightCM,
		lists:  map[string][]string{"alias_list": row.AliasList, "urls": row.URLs},
	}}
	for _, key := range textFields {
		var value *string
		if raw, found := fields[key]; found && json.Unmarshal(raw, &value) != nil {
			return localPerformer{}, fmt.Errorf("Stash returned an invalid performer %s", key)
		}
		if value != nil {
			p.details.text[key] = *value
		}
	}
	for _, link := range row.StashIDs {
		if link.Endpoint == endpoint && link.StashID != "" && !slices.Contains(p.links, link.StashID) {
			p.links = append(p.links, link.StashID)
		}
	}
	slices.Sort(p.links)
	return p, nil
}

// performerPages yields the performers linked to the source, in pages sorted by ID.
func performerPages(connection *stash.Connection, endpoint string, fields []string, each func([]localPerformer, int) error) error {
	var textFields []string
	for _, key := range fields {
		if key != "height_cm" && !slices.Contains(performerListFields, key) {
			textFields = append(textFields, key)
		}
	}
	for page, seen := 1, 0; ; page++ {
		var data struct {
			FindPerformers struct {
				Count      int               `json:"count"`
				Performers []json.RawMessage `json:"performers"`
			} `json:"findPerformers"`
		}
		err := call(connection, "query DirtyTasksPerformers($filter:FindFilterType!,$performer:PerformerFilterType) { "+
			"findPerformers(filter:$filter, performer_filter:$performer) { count performers { id name "+
			strings.Join(fields, " ")+" stash_ids { endpoint stash_id } } } }",
			map[string]any{"filter": map[string]any{"page": page, "per_page": tagPageSize, "sort": "id", "direction": "ASC"},
				"performer": map[string]any{"stash_id_endpoint": map[string]any{"endpoint": endpoint, "modifier": "NOT_NULL"}}}, &data)
		if err != nil {
			return err
		}
		rows := data.FindPerformers.Performers
		if len(rows) == 0 {
			return nil
		}
		performers := make([]localPerformer, len(rows))
		for i, row := range rows {
			if performers[i], err = decodeLocalPerformer(row, endpoint, textFields); err != nil {
				return err
			}
		}
		if err := each(performers, data.FindPerformers.Count); err != nil {
			return err
		}
		seen += len(rows)
		if seen >= data.FindPerformers.Count {
			return nil
		}
	}
}

// remotePerformer is one source answer: the performer, nil when it is missing, or an error.
type remotePerformer struct {
	value *stashBoxPerformer
	err   error
}

// fetchPerformers gives each stash-box ID its performer.
func fetchPerformers(source *tagSource, ids []string) map[string]remotePerformer {
	results := map[string]remotePerformer{}
	source.aliased(ids, "p", "findPerformer", remotePerformerFields, func(id string, raw json.RawMessage, err error, failed bool) {
		var performer *stashBoxPerformer
		switch {
		case err != nil:
			results[id] = remotePerformer{err: err}
		case failed:
			results[id] = remotePerformer{err: sourceError("The source could not fetch this performer.")}
		case json.Unmarshal(raw, &performer) != nil || performer != nil && performer.hasNullItems():
			results[id] = remotePerformer{err: sourceError("The source returned an invalid performer.")}
		case performer != nil && performer.ID != id:
			results[id] = remotePerformer{err: sourceError("The source returned an unexpected performer identity.")}
		default:
			results[id] = remotePerformer{value: performer}
		}
	})
	return results
}

func performerIdentity(links []string, mode string) string { return identity([]any{links, mode}) }

// updatePerformers updates performer details from a stash-box source, for performers linked to it.
// Merge only fills empty details and adds missing aliases and URLs; Replace lets the
// source's values win but keeps details the source leaves empty. Names and images never change.
func updatePerformers(conn *sql.Conn, connection *stash.Connection, endpoint, mode string, force bool, log io.Writer) (map[string]any, error) {
	source, _, err := loadSource(connection, endpoint)
	if err != nil {
		return nil, err
	}
	var schema struct {
		Type struct {
			Fields []struct {
				Name string `json:"name"`
			} `json:"fields"`
		} `json:"__type"`
	}
	if err := call(connection, `{ __type(name:"Performer") { fields { name } } }`, nil, &schema); err != nil {
		return nil, err
	}
	available := map[string]bool{}
	for _, field := range schema.Type.Fields {
		available[field.Name] = true
	}
	careers := available["career_start"] && available["career_end"]
	fields := append(slices.Clone(performerTextFields), performerListFields...)
	if careers {
		fields = append(fields, "career_start", "career_end")
	} else {
		fields = append(fields, "career_length")
	}
	checks, err := newCheckCache(conn, endpoint, "performer")
	if err != nil {
		return nil, err
	}
	result := newCounters("completed", "failed", "skipped", "unchanged", "cached", "fields_changed")
	processed := 0
	err = performerPages(connection, endpoint, fields, func(performers []localPerformer, total int) error {
		identities := map[string]string{}
		for _, p := range performers {
			identities[p.id] = performerIdentity(p.links, mode)
		}
		fresh := map[string]bool{}
		if !force {
			var err error
			if fresh, err = checks.fresh(identities); err != nil {
				return err
			}
		}
		var wanted []string
		for _, p := range performers {
			if len(p.links) == 1 && !fresh[p.id] && !slices.Contains(wanted, p.links[0]) {
				wanted = append(wanted, p.links[0])
			}
		}
		slices.Sort(wanted)
		remote := fetchPerformers(source, wanted)
		var successful []check
		for _, p := range performers {
			processed++
			reportProgress(log, float64(processed)/float64(max(total, processed)))
			if fresh[p.id] {
				result.add("cached", 1)
				continue
			}
			if len(p.links) != 1 {
				result.add("skipped", 1) // Several links to one source are ambiguous, and stay unchecked.
				continue
			}
			if err := updatePerformer(connection, p, remote[p.links[0]], careers, mode, result); err != nil {
				result.add("failed", 1)
				protocol.Log(log, 'e', fmt.Sprintf("DirtyTasks could not update performer %s: %v", p.id, err))
				continue
			}
			successful = append(successful, check{p.id, identities[p.id], seconds(now())})
		}
		return checks.save(successful)
	})
	if err != nil {
		return nil, err
	}
	result.set("requests", source.requests)
	reportProgress(log, 1)
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks performer %s finished: %s", mode, result))
	return result.result(), nil
}

func updatePerformer(connection *stash.Connection, p localPerformer, found remotePerformer, careers bool, mode string, result *counters) error {
	if found.err != nil {
		return found.err
	}
	if found.value == nil || found.value.Deleted || found.value.MergedIntoID != "" {
		result.add("skipped", 1) // Missing, deleted or merged on the source: relink in Stash first.
		return nil
	}
	update := performerChanges(p, convertPerformer(*found.value, careers), mode)
	if len(update) == 0 {
		result.add("unchanged", 1)
		return nil
	}
	changed := len(update)
	update["id"] = p.id
	var data struct {
		PerformerUpdate struct {
			ID string `json:"id"`
		} `json:"performerUpdate"`
	}
	if err := call(connection, "mutation DirtyTasksPerformer($input:PerformerUpdateInput!) { performerUpdate(input:$input) { id } }",
		map[string]any{"input": update}, &data); err != nil {
		return err
	}
	if data.PerformerUpdate.ID != p.id {
		return sourceError("Stash did not confirm the performer update.")
	}
	result.add("completed", 1)
	result.add("fields_changed", changed)
	return nil
}
