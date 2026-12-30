package tasks

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const remotePerformerFields = "id aliases gender urls { url } birth_date death_date ethnicity country " +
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
	key := trimText
	if folded {
		key = fold
	}
	seen := map[string]bool{}
	if name != "" {
		seen[key(name)] = true
	}
	result := []string{}
	for _, value := range values {
		if trimText(value) != "" && !seen[key(value)] {
			seen[key(value)] = true
			result = append(result, trimText(value))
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
	p := localPerformer{id: row.ID, name: row.Name, links: linksOf(row.StashIDs, endpoint), details: performerDetails{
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
	return p, nil
}

func performerFields(fields []string) string {
	return "id name " + strings.Join(fields, " ") + " stash_ids { endpoint stash_id }"
}

// performerTexts are the requested fields that hold text.
func performerTexts(fields []string) (texts []string) {
	for _, key := range fields {
		if key != "height_cm" && !slices.Contains(performerListFields, key) {
			texts = append(texts, key)
		}
	}
	return texts
}

// performerPages yields the performers linked to the source, in pages sorted by ID.
func performerPages(connection *stash.Connection, endpoint string, fields []string, each func([]localPerformer, int) error) error {
	textFields := performerTexts(fields)
	return eachPage(func(filter map[string]any) (int, int, error) {
		var data struct {
			FindPerformers struct {
				Count      int               `json:"count"`
				Performers []json.RawMessage `json:"performers"`
			} `json:"findPerformers"`
		}
		err := call(connection, "query DirtyTasksPerformers($filter:FindFilterType!,$performer:PerformerFilterType) { "+
			"findPerformers(filter:$filter, performer_filter:$performer) { count performers { "+performerFields(fields)+" } } }",
			map[string]any{"filter": filter,
				"performer": map[string]any{"stash_id_endpoint": map[string]any{"endpoint": endpoint, "modifier": "NOT_NULL"}}}, &data)
		rows := data.FindPerformers.Performers
		if err != nil || len(rows) == 0 {
			return 0, 0, err
		}
		performers := make([]localPerformer, len(rows))
		for i, row := range rows {
			if performers[i], err = decodeLocalPerformer(row, endpoint, textFields); err != nil {
				return 0, 0, err
			}
		}
		return len(rows), data.FindPerformers.Count, each(performers, data.FindPerformers.Count)
	})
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
			results[id] = remotePerformer{err: errors.New("The source could not fetch this performer.")}
		case json.Unmarshal(raw, &performer) != nil || performer != nil && performer.hasNullItems():
			results[id] = remotePerformer{err: errors.New("The source returned an invalid performer.")}
		case performer != nil && performer.ID != id:
			results[id] = remotePerformer{err: errors.New("The source returned an unexpected performer identity.")}
		default:
			results[id] = remotePerformer{value: performer}
		}
	})
	return results
}

// performerIdentity changes when a saved check no longer answers the current settings.
func performerIdentity(links []string, mode string, skipped []string) string {
	key := []any{links, mode}
	if len(skipped) > 0 {
		key = append(key, skipped)
	}
	return digest(key)
}

// dropSkipped removes the fields the user left out. Career is one choice for
// the fields of every Stash version.
func dropSkipped(update map[string]any, skipped []string) {
	for _, key := range skipped {
		if key == "career" {
			delete(update, "career_start")
			delete(update, "career_end")
			key = "career_length"
		}
		delete(update, key)
	}
}

// updatePerformers updates performer details from a stash-box source, for performers linked to it.
// Merge only fills empty details and adds missing aliases and URLs; Replace lets the
// source's values win but keeps details the source leaves empty. Names and images never change.
func (u *sourceUpdate) updatePerformers() error {
	var schema struct {
		Type struct {
			Fields []struct {
				Name string `json:"name"`
			} `json:"fields"`
		} `json:"__type"`
	}
	if err := call(u.connection, `{ __type(name:"Performer") { fields { name } } }`, nil, &schema); err != nil {
		return err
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
	return performerPages(u.connection, u.source.endpoint, fields, func(performers []localPerformer, total int) error {
		items := make([]check, len(performers))
		for i, p := range performers {
			items[i] = check{id: p.id, identity: performerIdentity(p.links, u.mode, u.skipped)}
		}
		var remote map[string]remotePerformer
		return u.page(items, total, func(fresh map[string]bool) {
			var wanted []string
			for _, p := range performers {
				if len(p.links) == 1 && !fresh[p.id] {
					wanted = append(wanted, p.links[0])
				}
			}
			slices.Sort(wanted)
			remote = fetchPerformers(u.source, slices.Compact(wanted))
		}, func(i int) error {
			p := performers[i]
			if len(p.links) != 1 {
				return errAmbiguous
			}
			return u.updatePerformer(p, remote[p.links[0]], fields, careers)
		})
	})
}

// currentPerformer reads a performer again. Fetching a page of them from the source takes a while, and
// an update sends whole lists, so it must start from what is in Stash now.
func (u *sourceUpdate) currentPerformer(id string, fields []string) (localPerformer, error) {
	var data struct {
		FindPerformer json.RawMessage `json:"findPerformer"`
	}
	if err := call(u.connection, "query DirtyTasksCurrentPerformer($id:ID!) { findPerformer(id:$id) { "+performerFields(fields)+" } }",
		map[string]any{"id": id}, &data); err != nil {
		return localPerformer{}, err
	}
	return decodeLocalPerformer(data.FindPerformer, u.source.endpoint, performerTexts(fields))
}

func (u *sourceUpdate) updatePerformer(p localPerformer, found remotePerformer, fields []string, careers bool) error {
	if found.err != nil {
		return found.err
	}
	if found.value == nil || found.value.Deleted || found.value.MergedIntoID != "" {
		u.result.add("skipped", 1) // Missing, deleted or merged on the source: relink in Stash first.
		return nil
	}
	details := convertPerformer(*found.value, careers)
	update := performerChanges(p, details, u.mode)
	dropSkipped(update, u.skipped)
	if len(update) > 0 {
		current, err := u.currentPerformer(p.id, fields)
		if err != nil {
			return err
		}
		if !slices.Equal(current.links, p.links) {
			return errors.New("Its StashID was changed during the update. The next update takes the new one.")
		}
		update = performerChanges(current, details, u.mode)
		dropSkipped(update, u.skipped)
	}
	if len(update) == 0 {
		u.result.add("unchanged", 1)
		return nil
	}
	changed := len(update)
	update["id"] = p.id
	var data struct {
		PerformerUpdate struct {
			ID string `json:"id"`
		} `json:"performerUpdate"`
	}
	if err := call(u.connection, "mutation DirtyTasksPerformer($input:PerformerUpdateInput!) { performerUpdate(input:$input) { id } }",
		map[string]any{"input": update}, &data); err != nil {
		return err
	}
	if data.PerformerUpdate.ID != p.id {
		return errors.New("Stash did not confirm the performer update.")
	}
	u.result.add("completed", 1)
	u.result.add("fields_changed", changed)
	return nil
}
