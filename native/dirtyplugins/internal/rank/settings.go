package rank

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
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

func validCohort(cohort string) bool {
	return slices.Contains(standardCohorts, cohort) || customCohort.MatchString(cohort)
}

func cleanText(value any) string {
	text, _ := value.(string)
	return trimSpace(text)
}

func trimSpace(value string) string {
	return strings.TrimFunc(value, func(r rune) bool { return unicode.IsSpace(r) || r >= 0x1c && r <= 0x1f })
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
		cohort := cleanText(raw["defaultCohort"])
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
	for _, item := range items[:min(len(items), 24)] {
		category, _ := item.(map[string]any)
		id := cleanText(category["id"])
		if _, repeated := result[id]; !repeated && id != "" && id != "overall" && cleanText(category["name"]) != "" {
			result[id] = boolSetting(category["enabled"], true)
		}
	}
	return result
}

type poolID struct{ category, cohort string }

func (p poolID) key() string { return p.category + "|" + p.cohort }

func (s settings) pool(args rankRequest, recording, requireCategoryEnabled bool) (poolID, error) {
	cohort := strings.ToUpper(trimSpace(args.Cohort))
	enabled, exists := s.boxes[cohort]
	if !exists {
		return poolID{}, fmt.Errorf("Unsupported performer cohort: %s", args.Cohort)
	}
	if recording && !enabled {
		return poolID{}, fmt.Errorf("DirtyRank battles are disabled for %s", cohort)
	}
	id := trimSpace(args.CategoryID)
	enabled, exists = s.categories[cohort][id]
	if !exists || requireCategoryEnabled && !enabled {
		return poolID{}, fmt.Errorf("Unknown or disabled DirtyRank category for %s: %s", cohort, id)
	}
	return poolID{id, cohort}, nil
}
