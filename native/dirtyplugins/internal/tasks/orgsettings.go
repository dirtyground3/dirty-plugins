package tasks

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

// strategyVersion changes when the same settings would plan different operations.
const strategyVersion = 7

var strategyKeys = []string{"moveEnabled", "renameEnabled", "maxFilenameLength", "multiValueSeparator"}

var organizationConstants = func() map[string]any {
	value, err := decodeSection([]byte(organizationJSON))
	if err != nil {
		panic(err)
	}
	return value
}()

func orgDefault(key string) any {
	return organizationConstants["defaultSettings"].(map[string]any)[key]
}

var (
	invalidPathChars = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)
	hexDigest        = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// settingsError is a message about the settings the user can act on.
type settingsError string

func (e settingsError) Error() string { return string(e) }

// pyInt is Python's int() for a decoded JSON value.
func pyInt(value any) (int64, bool) {
	switch v := value.(type) {
	case int:
		return int64(v), true
	case int64:
		return v, true
	case bool:
		if v {
			return 1, true
		}
		return 0, true
	case json.Number:
		if n, err := v.Int64(); err == nil {
			return n, true
		}
		f, err := v.Float64()
		if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
			return 0, false
		}
		return int64(f), true
	case string:
		text := strings.ReplaceAll(pyStrip(v), "_", "")
		n, err := strconv.ParseInt(text, 10, 64)
		return n, err == nil && text != ""
	}
	return 0, false
}

// pyStr is Python's str() for a decoded JSON value.
func pyStr(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return pythonString(value)
}

// runes slices text to at most n characters, as Python's text[:n] does.
func runes(text string, n int) string {
	r := []rune(text)
	if len(r) > n {
		return string(r[:n])
	}
	return text
}

func rootValue(value any) (string, error) {
	text, ok := value.(string)
	if !ok || strings.ContainsRune(text, 0) || text != "" && !filepath.IsAbs(text) {
		return "", settingsError("Choose a configured Stash video source.")
	}
	return text, nil
}

func hasFilter(condition map[string]any) bool {
	find, _ := condition["find"].(map[string]any)
	return truthy(condition["scene"]) || pyStrip(pyStr(orEmpty(find["q"]))) != ""
}

func orEmpty(value any) any {
	if value == nil {
		return ""
	}
	return value
}

// get is Python's dict.get(key, fallback): a key that is present keeps even a null value.
func get(m map[string]any, key string, fallback any) any {
	if value, found := m[key]; found {
		return value
	}
	return fallback
}

// ruleBase is the name and scene filter every ordered rule has; only a lone rule may match every scene.
func ruleBase(count, index int, raw any, kind string) (map[string]any, error) {
	item, ok := raw.(map[string]any)
	if !ok {
		return nil, settingsError(fmt.Sprintf("Invalid %s rule %d.", kind, index))
	}
	invalid := settingsError(fmt.Sprintf("Check the scene filter for %s rule %d.", kind, index))
	condition := map[string]any{}
	if value, found := item["condition"]; found && value != nil {
		if condition, ok = value.(map[string]any); !ok {
			return nil, invalid
		}
	}
	scene, find := condition["scene"], condition["find"]
	if !truthy(scene) {
		scene = map[string]any{}
	}
	if !truthy(find) {
		find = map[string]any{}
	}
	sceneMap, sceneOK := scene.(map[string]any)
	findMap, findOK := find.(map[string]any)
	query := get(condition, "query", "")
	_, queryOK := query.(string)
	if q, found := findMap["q"]; !sceneOK || !findOK || !queryOK || found && !isString(q) {
		return nil, invalid
	}
	condition = map[string]any{"scene": sceneMap, "find": findMap, "query": query}
	if count > 1 && !hasFilter(condition) {
		return nil, settingsError(fmt.Sprintf("Choose a scene filter for %s rule %d.", kind, index))
	}
	name := ""
	if text, ok := item["name"].(string); ok {
		name = runes(pyStrip(text), int(orgNumber("ruleNameLength")))
	}
	rule := map[string]any{"name": name, "condition": condition}
	required, found := item["requireVariables"]
	if found && !isBool(required) {
		return nil, settingsError(fmt.Sprintf("Check the variable filter for %s rule %d.", kind, index))
	}
	if required == true {
		rule["requireVariables"] = true
	}
	return rule, nil
}

func isString(value any) bool { _, ok := value.(string); return ok }
func isBool(value any) bool   { _, ok := value.(bool); return ok }

func orgNumber(key string) int64 {
	n, _ := organizationConstants[key].(json.Number).Int64()
	return n
}

// normalizeMoveRules gives the ordered move rules. Scenes that match no rule stay where they are.
func normalizeMoveRules(raw any) ([]any, error) {
	items, ok := raw.([]any)
	if !ok {
		return nil, settingsError("Destination rules must be a list.")
	}
	rules := []any{}
	for i, item := range items {
		rule, err := ruleBase(len(items), i+1, item, "destination")
		if err != nil {
			return nil, err
		}
		source := item.(map[string]any)
		levels, ok := source["hierarchyLevels"].([]any)
		check := settingsError(fmt.Sprintf("Check the folder levels for destination rule %d.", i+1))
		if !ok {
			return nil, check
		}
		for _, level := range levels {
			if !isString(level) {
				return nil, check
			}
		}
		kept := []any{}
		for _, level := range levels {
			text := level.(string)
			if invalidPathChars.MatchString(text) {
				return nil, settingsError(fmt.Sprintf("Use one valid folder name per level in destination rule %d.", i+1))
			}
			if pyStrip(text) != "" {
				kept = append(kept, pyStrip(text))
			}
		}
		root, err := rootValue(get(source, "destinationRoot", ""))
		if err != nil {
			return nil, err
		}
		rule["destinationRoot"], rule["hierarchyLevels"] = root, kept
		rules = append(rules, rule)
	}
	return rules, nil
}

// normalizeRenameRules gives the ordered filename rules. Scenes that match no rule keep their filenames.
func normalizeRenameRules(raw any) ([]any, error) {
	items, ok := raw.([]any)
	if !ok {
		return nil, settingsError("Filename rules must be a list.")
	}
	rules := []any{}
	for i, item := range items {
		rule, err := ruleBase(len(items), i+1, item, "filename")
		if err != nil {
			return nil, err
		}
		pattern, ok := get(item.(map[string]any), "pattern", "").(string)
		if !ok {
			return nil, settingsError(fmt.Sprintf("Enter a filename pattern for filename rule %d.", i+1))
		}
		// An empty pattern saves, like the former single pattern, so it never blocks other settings.
		rule["pattern"] = pyStrip(pattern)
		rules = append(rules, rule)
	}
	return rules, nil
}

// legacyStashID reads the pre-rule Stash ID requirement: words like as_bool, otherwise truth.
func legacyStashID(value any) bool {
	if text, ok := value.(string); ok {
		switch strings.ToLower(pyStrip(text)) {
		case "true", "1", "yes", "on":
			return true
		}
		return false
	}
	return truthy(value)
}

func emptyCondition() map[string]any {
	return map[string]any{"scene": map[string]any{}, "find": map[string]any{}, "query": ""}
}

func stashIDCondition() map[string]any {
	copied, _ := decodeSection(mustJSON(organizationConstants["stashIdCondition"]))
	return copied
}

func mustJSON(value any) []byte {
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return encoded
}

// legacyMoveRules reads settings saved before move rules held one destination.
func legacyMoveRules(source map[string]any) ([]any, error) {
	defaults := orgDefault("moveRules").([]any)[0].(map[string]any)["hierarchyLevels"].([]any)
	levels := append([]any{}, defaults...)
	if raw, found := source["hierarchyLevels"]; found {
		if list, ok := raw.([]any); ok {
			levels = []any{}
			for _, item := range list {
				if text, ok := item.(string); ok && pyStrip(text) != "" {
					levels = append(levels, pyStrip(text))
				}
			}
		}
	}
	condition := emptyCondition()
	if legacyStashID(source["moveRequireStashId"]) {
		condition = stashIDCondition()
	}
	root, err := rootValue(get(source, "destinationRoot", ""))
	if err != nil {
		return nil, err
	}
	return []any{map[string]any{"name": "", "condition": condition, "destinationRoot": root, "hierarchyLevels": levels}}, nil
}

// legacyRenameRules reads settings saved before filename rules held one pattern.
func legacyRenameRules(source map[string]any) []any {
	pattern, found := source["renamePattern"]
	if !found {
		pattern = orgDefault("renameRules").([]any)[0].(map[string]any)["pattern"]
	}
	text := ""
	if truthy(pattern) {
		text = pyStr(pattern)
	}
	condition := emptyCondition()
	if legacyStashID(source["renameRequireStashId"]) {
		condition = stashIDCondition()
	}
	return []any{map[string]any{"name": "", "condition": condition, "pattern": pyStrip(text)}}
}

// legacySingle tells whether a lone unnamed rule equals the pre-rule settings,
// so approvals made before rules existed stay valid; scene is its Stash ID filter.
func legacySingle(rules []any) (rule map[string]any, stashID, ok bool) {
	if len(rules) != 1 {
		return nil, false, false
	}
	rule = rules[0].(map[string]any)
	condition := rule["condition"].(map[string]any)
	find := condition["find"].(map[string]any)
	if rule["name"] != "" || rule["requireVariables"] == true || pyStrip(pyStr(orEmpty(find["q"]))) != "" {
		return nil, false, false
	}
	scene := condition["scene"].(map[string]any)
	if len(scene) == 0 {
		return rule, false, true
	}
	if pythonEqual(scene, stashIDCondition()["scene"]) {
		return rule, true, true
	}
	return nil, false, false
}

// normalizeOrganization is the Python backend's normalize_settings: the canonical
// strategy settings that the settings panel mirrors.
func normalizeOrganization(raw any) (map[string]any, error) {
	source, _ := raw.(map[string]any)
	if source == nil {
		source = map[string]any{}
	}
	length, ok := pyInt(source["maxFilenameLength"])
	if _, found := source["maxFilenameLength"]; !found {
		length, ok = pyInt(orgDefault("maxFilenameLength"))
	}
	if !ok {
		length, _ = pyInt(orgDefault("maxFilenameLength"))
	}
	separator := pyStr(orgDefault("multiValueSeparator"))
	if value, found := source["multiValueSeparator"]; found && value != nil && pyStr(value) != "" {
		separator = pyStr(value)
	}
	mode := strings.ToLower(pyStrip(pyStr(orEmpty(source["automationMode"]))))
	if !truthy(source["automationMode"]) {
		mode = "manual"
	}
	if mode != "manual" && mode != "scan" && mode != "identify" && mode != "schedule" {
		mode = "manual"
	}
	digest := func(key string) string {
		value := ""
		if truthy(source[key]) {
			value = strings.ToLower(pyStrip(pyStr(source[key])))
		}
		if !hexDigest.MatchString(value) {
			return ""
		}
		return value
	}
	endpoint := func(key string) string {
		text, _ := source[key].(string)
		return pyStrip(text)
	}
	updateMode := func(key string) string {
		if value := source[key]; value == "merge" || value == "replace" {
			return value.(string)
		}
		return "merge"
	}
	var moveRules, renameRules []any
	var err error
	if raw, found := source["moveRules"]; found {
		moveRules, err = normalizeMoveRules(raw)
	} else {
		moveRules, err = legacyMoveRules(source)
	}
	if err != nil {
		return nil, err
	}
	if raw, found := source["renameRules"]; found {
		if renameRules, err = normalizeRenameRules(raw); err != nil {
			return nil, err
		}
	} else {
		renameRules = legacyRenameRules(source)
	}
	return map[string]any{
		"moveEnabled":            asBool(source["moveEnabled"], true),
		"moveRules":              moveRules,
		"renameEnabled":          asBool(source["renameEnabled"], false),
		"renameRules":            renameRules,
		"maxFilenameLength":      max(16, min(255, length)),
		"multiValueSeparator":    runes(separator, 10),
		"automationMode":         mode,
		"tagUpdateEnabled":       asBool(source["tagUpdateEnabled"], orgDefault("tagUpdateEnabled") == true),
		"taggerEndpoint":         endpoint("taggerEndpoint"),
		"tagUpdateMode":          updateMode("tagUpdateMode"),
		"performerUpdateEnabled": asBool(source["performerUpdateEnabled"], false),
		"performerEndpoint":      endpoint("performerEndpoint"),
		"performerUpdateMode":    updateMode("performerUpdateMode"),
		"approvedStrategyHash":   digest("approvedStrategyHash"),
		"approvedPlanDigest":     digest("approvedPlanDigest"),
	}, nil
}

// strategyHash identifies what a strategy does, as the Python backend and the panel compute it.
func strategyHash(settings map[string]any) (string, error) {
	normalized, err := normalizeOrganization(settings)
	if err != nil {
		return "", err
	}
	values := map[string]any{}
	for _, key := range strategyKeys {
		values[key] = normalized[key]
	}
	if rule, stashID, ok := legacySingle(normalized["moveRules"].([]any)); ok {
		values["moveRequireStashId"], values["hierarchyLevels"] = stashID, rule["hierarchyLevels"]
		if root := rule["destinationRoot"]; root != "" {
			values["destinationRoot"] = root
		}
	} else {
		values["moveRules"] = normalized["moveRules"]
	}
	if rule, stashID, ok := legacySingle(normalized["renameRules"].([]any)); ok {
		values["renameRequireStashId"], values["renamePattern"] = stashID, rule["pattern"]
	} else {
		values["renameRules"] = normalized["renameRules"]
	}
	encoded, err := protocol.Dumps(map[string]any{"strategyVersion": strategyVersion, "settings": values}, false, true)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}

// projectOrganization is the section as the editor reads it: defaults for a fresh
// installation, and automationMode from the move and rename triggers.
func projectOrganization(stored, execution map[string]any) (map[string]any, error) {
	current := map[string]any{}
	for key, value := range stored {
		current[key] = value
	}
	fresh := true
	for key, value := range current {
		if key != "approvedStrategyHash" && key != "approvedPlanDigest" && key != "automationMode" || truthy(value) {
			fresh = false
		}
	}
	if fresh {
		filters := organizationConstants["defaultFilters"].(map[string]any)
		for _, key := range []string{"moveRules", "renameRules"} {
			rule := map[string]any{}
			for k, v := range orgDefault(key).([]any)[0].(map[string]any) {
				rule[k] = v
			}
			for k, v := range filters {
				rule[k] = v
			}
			copied, _ := decodeSection(mustJSON(rule))
			current[key] = []any{copied}
		}
	}
	triggers, err := executionSettings(execution, false)
	if err != nil {
		return nil, err
	}
	current["automationMode"] = "manual"
	for _, key := range []string{"move", "rename"} {
		enabled, found := current[key+"Enabled"]
		if (!found || truthy(enabled)) && triggers[key] != "manual" {
			current["automationMode"] = triggers[key]
			break
		}
	}
	return current, nil
}

// readOrganization reads the projected section, as the Python backend's get_section does.
func readOrganization(conn *sql.Conn) (map[string]any, error) {
	stored, err := readSection(conn, "organization")
	if err != nil {
		return nil, err
	}
	execution, err := readSection(conn, "execution")
	if err != nil {
		return nil, err
	}
	return projectOrganization(stored, execution)
}
