package tasks

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const remotePerformerFields = "id name aliases gender urls { url } birth_date death_date ethnicity country " +
	"eye_color hair_color height cup_size band_size waist_size hip_size breast_type career_start_year " +
	"career_end_year tattoos { location description } piercings { location description } deleted " +
	"merged_into_id"

// Names and disambiguations stay local: together they must be unique in Stash.
var performerTextFields = []string{"gender", "birthdate", "death_date", "ethnicity", "country", "eye_color",
	"hair_color", "height_cm", "measurements", "fake_tits", "tattoos", "piercings"}

var performerListFields = []string{"alias_list", "urls"}

// titleCase is Stash's enumToStringPtr(value, true): underscores become spaces,
// then title case. NA is no value.
func titleCase(value any) any {
	text, _ := value.(string)
	if text == "" || text == "NA" {
		return nil
	}
	words := strings.Fields(strings.ToLower(strings.ReplaceAll(text, "_", " ")))
	for i, word := range words {
		runes := []rune(word)
		words[i] = strings.ToUpper(string(runes[0])) + string(runes[1:])
	}
	return strings.Join(words, " ")
}

func modifications(value any) (any, error) {
	items, _ := value.([]any)
	var parts []string
	for _, raw := range items {
		item, ok := raw.(map[string]any)
		if !ok {
			return nil, sourceError("The source returned an invalid tattoo or piercing.")
		}
		location, _ := item["location"].(string)
		if location == "" {
			continue
		}
		if description, _ := item["description"].(string); description != "" {
			location += ", " + description
		}
		parts = append(parts, location)
	}
	if len(parts) == 0 {
		return nil, nil
	}
	return strings.Join(parts, "; "), nil
}

// orNone is Python's `value or None` for a decoded JSON value.
func orNone(value any) any {
	if !truthy(value) {
		return nil
	}
	return value
}

func stringList(value any) []any {
	items, _ := value.([]any)
	if items == nil {
		return []any{}
	}
	return items
}

// performerValue is one converted field, kept in Python's order.
type performerValue struct {
	key   string
	value any
}

// convertPerformer gives Stash performer fields from a stash-box performer; nil means the source has no value.
func convertPerformer(remote map[string]any, careers bool) ([]performerValue, error) {
	var measurements any
	if !slices.ContainsFunc([]string{"band_size", "cup_size", "waist_size", "hip_size"}, func(key string) bool { return !truthy(remote[key]) }) {
		measurements = fmt.Sprintf("%s%s-%s-%s", pythonString(remote["band_size"]), pythonString(remote["cup_size"]),
			pythonString(remote["waist_size"]), pythonString(remote["hip_size"]))
	}
	var height any
	if number, ok := remote["height"].(json.Number); ok {
		if n, err := number.Int64(); err == nil && n > 0 {
			height = number
		}
	}
	urls := []any{}
	for _, raw := range stringList(remote["urls"]) {
		item, ok := raw.(map[string]any)
		if !ok {
			return nil, sourceError("The source returned an invalid URL.")
		}
		if url := item["url"]; truthy(url) {
			urls = append(urls, url)
		}
	}
	tattoos, err := modifications(remote["tattoos"])
	if err != nil {
		return nil, err
	}
	piercings, err := modifications(remote["piercings"])
	if err != nil {
		return nil, err
	}
	values := []performerValue{
		{"gender", orNone(remote["gender"])},
		{"birthdate", orNone(remote["birth_date"])},
		{"death_date", orNone(remote["death_date"])},
		{"ethnicity", titleCase(remote["ethnicity"])},
		{"country", orNone(remote["country"])},
		{"eye_color", titleCase(remote["eye_color"])},
		{"hair_color", titleCase(remote["hair_color"])},
		{"height_cm", height},
		{"measurements", measurements},
		{"fake_tits", titleCase(remote["breast_type"])},
		{"tattoos", tattoos},
		{"piercings", piercings},
		{"alias_list", stringList(orNone(remote["aliases"]))},
		{"urls", urls},
	}
	start, end := remote["career_start_year"], remote["career_end_year"]
	switch {
	case careers:
		var from, to any
		if start != nil {
			from = pythonString(start)
		}
		if end != nil {
			to = pythonString(end)
		}
		values = append(values, performerValue{"career_start", from}, performerValue{"career_end", to})
	case start != nil && end == nil:
		values = append(values, performerValue{"career_length", pythonString(start) + " -"})
	case start == nil && end != nil:
		values = append(values, performerValue{"career_length", "- " + pythonString(end)})
	case start != nil:
		values = append(values, performerValue{"career_length", pythonString(start) + " - " + pythonString(end)})
	default:
		values = append(values, performerValue{"career_length", nil})
	}
	return values, nil
}

// uniqueFold keeps values without repeats or the name; aliases compare without case, URLs exactly.
func uniqueFold(values []any, name string, folded bool) ([]any, error) {
	key := pyStrip
	if folded {
		key = fold
	}
	seen := map[string]bool{}
	if name != "" {
		seen[key(name)] = true
	}
	result := []any{}
	for _, raw := range values {
		value, ok := raw.(string)
		if !ok {
			return nil, sourceError("The source returned an invalid alias or URL.")
		}
		if pyStrip(value) != "" && !seen[key(value)] {
			seen[key(value)] = true
			result = append(result, pyStrip(value))
		}
	}
	return result, nil
}

// pythonEqual compares decoded JSON values the way Python compares them.
func pythonEqual(a, b any) bool {
	switch x := a.(type) {
	case nil:
		return b == nil
	case json.Number:
		y, ok := b.(json.Number)
		if !ok {
			return false
		}
		fx, errX := x.Float64()
		fy, errY := y.Float64()
		return errX == nil && errY == nil && fx == fy
	case []any:
		y, ok := b.([]any)
		return ok && slices.EqualFunc(x, y, pythonEqual)
	case map[string]any:
		y, ok := b.(map[string]any)
		if !ok || len(x) != len(y) {
			return false
		}
		for key, value := range x {
			other, found := y[key]
			if !found || !pythonEqual(value, other) {
				return false
			}
		}
		return true
	default:
		return a == b
	}
}

// emptyDetail is Python's `current in (None, "", 0)`.
func emptyDetail(value any) bool {
	switch v := value.(type) {
	case nil:
		return true
	case string:
		return v == ""
	case json.Number:
		f, err := v.Float64()
		return err == nil && f == 0
	case bool:
		return !v
	}
	return false
}

// performerChanges gives the PerformerUpdateInput fields that differ; lists are never sent empty.
func performerChanges(local map[string]any, remote []performerValue, mode string) (map[string]any, error) {
	update := map[string]any{}
	for _, field := range remote {
		current := local[field.key]
		if slices.Contains(performerListFields, field.key) {
			wanted, _ := field.value.([]any)
			if len(wanted) == 0 {
				continue
			}
			currentList := stringList(current)
			// Aliases never repeat the local name, which this update keeps.
			name := ""
			if field.key == "alias_list" {
				name, _ = local["name"].(string)
			}
			values := wanted
			if mode != "replace" {
				values = append(slices.Clone(currentList), wanted...)
			}
			values, err := uniqueFold(values, name, field.key == "alias_list")
			if err != nil {
				return nil, err
			}
			if len(values) > 0 && !pythonEqual(values, currentList) {
				update[field.key] = values
			}
		} else if field.value != nil && !pythonEqual(current, field.value) && (mode == "replace" || emptyDetail(current)) {
			update[field.key] = field.value
		}
	}
	return update, nil
}

type localPerformer struct {
	id     string
	values map[string]any
	links  []string
}

// performerPages yields the performers linked to the source, in pages sorted by ID.
func performerPages(connection *stash.Connection, endpoint string, fields []string, each func([]localPerformer, int) error) error {
	for page, seen := 1, 0; ; page++ {
		var data struct {
			FindPerformers struct {
				Count      int              `json:"count"`
				Performers []map[string]any `json:"performers"`
			} `json:"findPerformers"`
		}
		err := callNumbers(connection, "query DirtyTasksPerformers($filter:FindFilterType!,$performer:PerformerFilterType) { "+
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
			links := []string{}
			for _, raw := range stringList(row["stash_ids"]) {
				link, _ := raw.(map[string]any)
				if link["endpoint"] == endpoint && truthy(link["stash_id"]) && !slices.Contains(links, pythonString(link["stash_id"])) {
					links = append(links, pythonString(link["stash_id"]))
				}
			}
			slices.Sort(links)
			performers[i] = localPerformer{pythonString(row["id"]), row, links}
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

// callNumbers is call with JSON numbers kept as written, for values compared and sent back.
func callNumbers(connection *stash.Connection, query string, variables map[string]any, target any) error {
	var raw json.RawMessage
	if err := call(connection, query, variables, &raw); err != nil {
		return err
	}
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	return decoder.Decode(target)
}

type remotePerformer struct {
	value map[string]any
	err   error
}

// fetchPerformers gives each stash-box ID its performer, nil when missing, or an error.
func fetchPerformers(source *tagSource, ids []string) map[string]remotePerformer {
	results := map[string]remotePerformer{}
	source.aliased(ids, "p", "findPerformer", remotePerformerFields, func(id string, raw json.RawMessage, err error, failed bool) {
		value := decodeValue(raw)
		performer, isPerformer := value.(map[string]any)
		switch {
		case err != nil:
			results[id] = remotePerformer{err: err}
		case failed:
			results[id] = remotePerformer{err: sourceError("The source could not fetch this performer.")}
		case value != nil && (!isPerformer || pythonString(performer["id"]) != id):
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
			if err := updatePerformer(connection, p, remote, careers, mode, result); err != nil {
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

func updatePerformer(connection *stash.Connection, p localPerformer, remote map[string]remotePerformer, careers bool, mode string, result *counters) error {
	found := remote[p.links[0]]
	if found.err != nil {
		return found.err
	}
	if found.value == nil || truthy(found.value["deleted"]) || truthy(found.value["merged_into_id"]) {
		result.add("skipped", 1) // Missing, deleted or merged on the source: relink in Stash first.
		return nil
	}
	converted, err := convertPerformer(found.value, careers)
	if err != nil {
		return err
	}
	update, err := performerChanges(p.values, converted, mode)
	if err != nil {
		return err
	}
	if len(update) == 0 {
		result.add("unchanged", 1)
		return nil
	}
	input := map[string]any{"id": p.id}
	for key, value := range update {
		input[key] = value
	}
	var data struct {
		PerformerUpdate struct {
			ID string `json:"id"`
		} `json:"performerUpdate"`
	}
	if err := call(connection, "mutation DirtyTasksPerformer($input:PerformerUpdateInput!) { performerUpdate(input:$input) { id } }",
		map[string]any{"input": input}, &data); err != nil {
		return err
	}
	if data.PerformerUpdate.ID != p.id {
		return sourceError("Stash did not confirm the performer update.")
	}
	result.add("completed", 1)
	result.add("fields_changed", len(update))
	return nil
}
