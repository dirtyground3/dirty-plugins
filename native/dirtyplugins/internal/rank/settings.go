package rank

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

type bounds struct{ Fallback, Min, Max float64 }

type fitSettings struct {
	InitialRating, InitialDeviation, EvidenceWeight, DeviationFloor float64
}

type settings struct {
	fitSettings
	// A category can be read/reset even when disabled. Only recording needs an enabled box.
	boxes      map[string]bool
	categories map[string]map[string]bool
}

var constants = func() (value struct {
	Numbers           map[string]bounds
	DefaultCohort     string
	DefaultCategories []any
	BoxPresets        []struct{ ID string }
	VerdictThresholds [3]float64
	LevelOffsets      []float64
	LevelDeviation    float64
}) {
	if err := json.Unmarshal([]byte(settingsJSON), &value); err != nil {
		panic(err)
	}
	return
}()

var (
	standardCohorts = []string{"FEMALE", "MALE", "TRANSGENDER_FEMALE", "TRANSGENDER_MALE", "INTERSEX", "NON_BINARY"}
	customCohort    = regexp.MustCompile("^BOX-[A-Z0-9-]{1,60}$")
	slugSeparators  = regexp.MustCompile("[^a-z0-9]+")
)

var slugRunes = func() map[rune]string {
	runes := make(map[rune]string)
	for _, group := range slugGroups {
		for _, r := range group.runes {
			runes[r] = group.replacement
		}
	}
	return runes
}()

func validCohort(cohort string) bool {
	return slices.Contains(standardCohorts, cohort) || customCohort.MatchString(cohort)
}

func limitRunes(text string, limit int) string {
	for i := range text {
		if limit == 0 {
			return text[:i]
		}
		limit--
	}
	return text
}

func cleanText(value any) string { return trimSpace(protocol.Text(value)) }

func trimSpace(value string) string {
	return strings.TrimFunc(value, func(r rune) bool { return unicode.IsSpace(r) || r >= 0x1c && r <= 0x1f })
}

func slug(value string) string {
	var result strings.Builder
	for _, rune := range strings.ToLower(value) {
		if rune < 128 {
			result.WriteRune(rune)
		} else if replacement, ok := slugRunes[rune]; ok {
			result.WriteString(replacement)
		} else {
			result.WriteByte('-')
		}
	}
	id := strings.Trim(slugSeparators.ReplaceAllString(result.String(), "-"), "-")
	if id == "" {
		return "category"
	}
	return id[:min(len(id), 64)]
}

func uniqueCategoryID(name string, used map[string]bool) string {
	base := slug(name)
	id := base
	for suffix := 1; used[id]; suffix++ {
		ending := "-" + strconv.Itoa(suffix)
		id = strings.TrimRight(base[:min(len(base), 64-len(ending))], "-") + ending
	}
	used[id] = true
	return id
}

func decode(value string) any {
	decoder := json.NewDecoder(strings.NewReader(value))
	decoder.UseNumber()
	var decoded any
	if !json.Valid([]byte(value)) || decoder.Decode(&decoded) != nil {
		return nil
	}
	return decoded
}

func maybeJSON(value any) any {
	if text, ok := value.(string); ok {
		return decode(text)
	}
	return value
}

func boolSetting(value any, fallback bool) bool {
	switch value := value.(type) {
	case bool:
		return value
	case string:
		switch strings.ToLower(trimSpace(value)) {
		case "true":
			return true
		case "false":
			return false
		}
	}
	return fallback
}

func bounded(raw any, limits bounds) float64 {
	var number float64
	switch value := raw.(type) {
	case json.Number:
		number, _ = value.Float64()
	case string:
		var err error
		number, err = strconv.ParseFloat(trimSpace(value), 64)
		if err != nil {
			return limits.Fallback
		}
	case bool:
		if value {
			number = 1
		}
	default:
		return limits.Fallback
	}
	if math.IsNaN(number) || math.IsInf(number, 0) {
		return limits.Fallback
	}
	return min(max(number, limits.Min), limits.Max)
}

func normalizeFit(raw map[string]any) fitSettings {
	number := func(key string) float64 { return bounded(raw[key], constants.Numbers[key]) }
	deviation := number("initialDeviation")
	floor := constants.Numbers["deviationFloor"]
	floor.Max = deviation
	return fitSettings{number("initialRating"), deviation, number("evidenceWeight"), bounded(raw["deviationFloor"], floor)}
}

func normalizeSettings(raw map[string]any) settings {
	result := settings{fitSettings: normalizeFit(raw), boxes: map[string]bool{}, categories: map[string]map[string]bool{}}
	boxes, _ := maybeJSON(raw["genderBoxes"]).([]any)
	var first string
	anyEnabled := false
	for _, item := range boxes[:min(len(boxes), 24)] {
		box, _ := item.(map[string]any)
		id := strings.ToUpper(cleanText(box["id"]))
		if !validCohort(id) {
			continue
		}
		if _, ok := result.boxes[id]; ok {
			continue
		}
		if first == "" {
			first = id
		}
		enabled := boolSetting(box["enabled"], true)
		result.boxes[id] = enabled
		anyEnabled = anyEnabled || enabled
	}
	if first == "" {
		cohort := protocol.Text(raw["defaultCohort"])
		if cohort == "" {
			cohort = constants.DefaultCohort
		}
		first = constants.BoxPresets[0].ID
		for _, box := range constants.BoxPresets {
			enabled := box.ID == strings.ToUpper(cohort)
			result.boxes[box.ID] = enabled
			anyEnabled = anyEnabled || enabled
		}
	}
	if !anyEnabled {
		result.boxes[first] = true
	}
	lists, _ := maybeJSON(raw["categories"]).(map[string]any)
	for id := range result.boxes {
		items, _ := lists[id].([]any)
		categories := categoryList(items)
		if len(categories) == 0 {
			categories = categoryList(constants.DefaultCategories)
		}
		result.categories[id] = categories
	}
	return result
}

func categoryList(items []any) map[string]bool {
	result := map[string]bool{}
	used := map[string]bool{"overall": true}
	for _, item := range items[:min(len(items), 24)] {
		category, _ := item.(map[string]any)
		name := limitRunes(cleanText(category["name"]), 80)
		if name != "" {
			result[uniqueCategoryID(name, used)] = boolSetting(category["enabled"], true)
		}
	}
	return result
}

type poolID struct{ category, cohort string }

func (p poolID) key() string { return slug(p.category) + "|" + strings.ToUpper(p.cohort) }

func (s settings) pool(args map[string]any, recording, requireCategoryEnabled bool) (poolID, error) {
	cohort := strings.ToUpper(cleanText(args["cohort"]))
	enabled, exists := s.boxes[cohort]
	if !exists {
		value := fmt.Sprint(args["cohort"])
		if args["cohort"] == nil {
			value = "None"
		}
		return poolID{}, fmt.Errorf("Unsupported performer cohort: %s", value)
	}
	if recording && !enabled {
		return poolID{}, fmt.Errorf("DirtyRank battles are disabled for %s", cohort)
	}
	label := protocol.Text(args["categoryId"])
	id := slug(label)
	enabled, exists = s.categories[cohort][id]
	if !exists || requireCategoryEnabled && !enabled {
		return poolID{}, fmt.Errorf("Unknown or disabled DirtyRank category for %s: %s", cohort, label)
	}
	return poolID{id, cohort}, nil
}

// Canonicalize label IDs, recording each requested rename for the database
// transaction. Preserve all other properties, including fields only the UI uses.
func canonicalizeCategories(raw map[string]any) (map[string]map[string]string, error) {
	categories, ok := maybeJSON(raw["categories"]).(map[string]any)
	if !ok {
		return nil, nil
	}
	remaps := map[string]map[string]string{}
	for cohort, value := range categories {
		if !validCohort(cohort) {
			continue
		}
		items, _ := value.([]any)
		mapping := map[string]string{}
		used := map[string]bool{"overall": true}
		for _, item := range items[:min(len(items), 24)] {
			category, _ := item.(map[string]any)
			name := limitRunes(cleanText(category["name"]), 80)
			if name == "" {
				continue
			}
			id := uniqueCategoryID(name, used)
			old := cleanText(category["id"])
			category["id"] = id
			if old != "" && old != id {
				if _, exists := mapping[old]; exists {
					return nil, fmt.Errorf("Duplicate existing category ID for %s: %s", cohort, old)
				}
				mapping[old] = id
			}
		}
		remaps[cohort] = mapping
	}
	var encoded strings.Builder
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(categories); err != nil {
		return nil, err
	}
	raw["categories"] = strings.TrimSuffix(encoded.String(), "\n")
	return remaps, nil
}

func expectedRevision(args map[string]any) (string, error) {
	number, valid := args["expectedRevision"].(json.Number)
	if !valid || strings.ContainsAny(string(number), ".eE") {
		return "", errors.New("DirtyRank settings require a revision from the latest read")
	}
	if number == "-0" {
		return "0", nil
	}
	return string(number), nil
}
