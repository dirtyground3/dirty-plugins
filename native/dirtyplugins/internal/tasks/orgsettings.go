package tasks

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// strategyVersion changes when the same settings would plan different operations.
const strategyVersion = 7

var (
	invalidPathChars = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)
	hexDigest        = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// ruleCondition is a Stash scene filter. Stash owns its syntax, so the filter
// objects stay open and pass through to GraphQL unchanged.
type ruleCondition struct {
	Scene map[string]any `json:"scene"`
	Find  map[string]any `json:"find"`
	Query string         `json:"query"`
}

func (c ruleCondition) hasFilter() bool {
	q, _ := c.Find["q"].(string)
	return len(c.Scene) > 0 || strings.TrimSpace(q) != ""
}

// ruleHeader is what every ordered rule has: a name, a scene filter, whether a scene whose
// template variables are missing falls through to the next rule, and whether only a scene's
// primary file is moved or renamed while its other files stay as they are.
type ruleHeader struct {
	Name             string        `json:"name"`
	Condition        ruleCondition `json:"condition"`
	RequireVariables bool          `json:"requireVariables,omitempty"`
	PrimaryOnly      bool          `json:"primaryOnly,omitempty"`
}

type moveRule struct {
	ruleHeader
	DestinationRoot string   `json:"destinationRoot"`
	HierarchyLevels []string `json:"hierarchyLevels"`
}

type renameRule struct {
	ruleHeader
	Pattern string `json:"pattern"`
}

// organizationSettings is the stored organization section after validation.
type organizationSettings struct {
	MoveEnabled            bool         `json:"moveEnabled"`
	MoveRules              []moveRule   `json:"moveRules"`
	RenameEnabled          bool         `json:"renameEnabled"`
	RenameRules            []renameRule `json:"renameRules"`
	MaxFilenameLength      int          `json:"maxFilenameLength"` // 0 follows the server's system
	MultiValueSeparator    string       `json:"multiValueSeparator"`
	TagUpdateEnabled       bool         `json:"tagUpdateEnabled"`
	TaggerEndpoint         string       `json:"taggerEndpoint"`
	TagUpdateMode          string       `json:"tagUpdateMode"`
	TagCreateMissing       bool         `json:"tagCreateMissing"`
	PerformerUpdateEnabled bool         `json:"performerUpdateEnabled"`
	PerformerEndpoint      string       `json:"performerEndpoint"`
	PerformerUpdateMode    string       `json:"performerUpdateMode"`
	PerformerSkippedFields []string     `json:"performerSkippedFields"`
	ApprovedStrategyHash   string       `json:"approvedStrategyHash"`
}

// organizationView is the section as the editor reads it. Only execution owns
// triggers; automationMode reports the move and rename trigger.
type organizationView struct {
	organizationSettings
	AutomationMode string `json:"automationMode"`
}

// organizationConstants are the shared constants generated from the settings schema.
var organizationConstants = func() (constants struct {
	RuleNameLength  int         `json:"ruleNameLength"`
	PerformerFields [][2]string `json:"performerFields"` // what a performer update can change: key and label
	DefaultFilters  struct {
		Condition        ruleCondition `json:"condition"`
		RequireVariables bool          `json:"requireVariables"`
	} `json:"defaultFilters"`
	StashIDCondition ruleCondition        `json:"stashIdCondition"`
	RemainingRule    moveRule             `json:"remainingRule"` // a new installation's last folder rule
	DefaultSettings  organizationSettings `json:"defaultSettings"`
	Variables        [][]string           `json:"variables"`
}) {
	if err := decodeJSON([]byte(organizationJSON), &constants); err != nil {
		panic(err)
	}
	return constants
}()

// decodeJSON decodes one value, keeping numbers as their literal so scene
// filters reach Stash and the strategy hash exactly as they were saved.
func decodeJSON(raw []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	return stash.Decode(decoder, target)
}

// given reports whether the request or database holds a value.
func given(raw json.RawMessage) bool { return len(raw) > 0 && string(raw) != "null" }

// defaultOrganization is a fresh copy of the schema defaults.
func defaultOrganization() organizationSettings {
	var settings organizationSettings
	if err := decodeJSON(mustJSON(organizationConstants.DefaultSettings), &settings); err != nil {
		panic(err)
	}
	return settings
}

// stashIDCondition is a fresh copy of the filter for scenes with a Stash ID.
func stashIDCondition() ruleCondition {
	var condition ruleCondition
	if err := decodeJSON(mustJSON(organizationConstants.StashIDCondition), &condition); err != nil {
		panic(err)
	}
	return condition
}

// parseOrganization validates organization settings from the panel or storage.
// Missing and null fields take their defaults; values of the wrong type are errors.
func parseOrganization(raw []byte) (organizationSettings, error) {
	settings := defaultOrganization()
	var input struct {
		MoveEnabled            *bool             `json:"moveEnabled"`
		MoveRules              []json.RawMessage `json:"moveRules"`
		RenameEnabled          *bool             `json:"renameEnabled"`
		RenameRules            []json.RawMessage `json:"renameRules"`
		MaxFilenameLength      *float64          `json:"maxFilenameLength"`
		MultiValueSeparator    string            `json:"multiValueSeparator"`
		TagUpdateEnabled       *bool             `json:"tagUpdateEnabled"`
		TaggerEndpoint         string            `json:"taggerEndpoint"`
		TagUpdateMode          string            `json:"tagUpdateMode"`
		TagCreateMissing       *bool             `json:"tagCreateMissing"`
		PerformerUpdateEnabled *bool             `json:"performerUpdateEnabled"`
		PerformerEndpoint      string            `json:"performerEndpoint"`
		PerformerUpdateMode    string            `json:"performerUpdateMode"`
		PerformerSkippedFields []string          `json:"performerSkippedFields"`
		ApprovedStrategyHash   string            `json:"approvedStrategyHash"`

		// DirtyTasks 1.0.16 and earlier saved one folder layout and one filename pattern.
		HierarchyLevels      []string `json:"hierarchyLevels"`
		MoveRequireStashID   bool     `json:"moveRequireStashId"`
		RenamePattern        *string  `json:"renamePattern"`
		RenameRequireStashID bool     `json:"renameRequireStashId"`
	}
	if len(bytes.TrimSpace(raw)) > 0 {
		if err := decodeJSON(raw, &input); err != nil {
			var typeError *json.UnmarshalTypeError
			if errors.As(err, &typeError) && typeError.Field != "" {
				return settings, errors.New("Check the organization setting " + typeError.Field + ".")
			}
			return settings, errors.New("Invalid organization settings.")
		}
	}
	for _, flag := range []struct {
		value  *bool
		target *bool
	}{
		{input.MoveEnabled, &settings.MoveEnabled}, {input.RenameEnabled, &settings.RenameEnabled},
		{input.TagUpdateEnabled, &settings.TagUpdateEnabled}, {input.PerformerUpdateEnabled, &settings.PerformerUpdateEnabled},
		{input.TagCreateMissing, &settings.TagCreateMissing},
	} {
		if flag.value != nil {
			*flag.target = *flag.value
		}
	}
	if input.MoveRules != nil {
		settings.MoveRules = make([]moveRule, len(input.MoveRules))
		for i, raw := range input.MoveRules {
			rule := &settings.MoveRules[i]
			if err := parseRule(raw, rule, &rule.ruleHeader, len(input.MoveRules), i+1, "destination"); err != nil {
				return settings, err
			}
			if err := rule.validate(i + 1); err != nil {
				return settings, err
			}
		}
	} else {
		rule := &settings.MoveRules[0]
		if input.HierarchyLevels != nil {
			rule.HierarchyLevels = []string{}
			for _, level := range input.HierarchyLevels {
				if level = strings.TrimSpace(level); level != "" {
					rule.HierarchyLevels = append(rule.HierarchyLevels, level)
				}
			}
		}
		if input.MoveRequireStashID {
			rule.Condition = stashIDCondition()
		}
	}
	if input.RenameRules != nil {
		settings.RenameRules = make([]renameRule, len(input.RenameRules))
		for i, raw := range input.RenameRules {
			rule := &settings.RenameRules[i]
			if err := parseRule(raw, rule, &rule.ruleHeader, len(input.RenameRules), i+1, "filename"); err != nil {
				return settings, err
			}
			// An empty pattern saves, so it never blocks other settings; planning reports it.
			rule.Pattern = strings.TrimSpace(rule.Pattern)
		}
	} else {
		rule := &settings.RenameRules[0]
		if input.RenamePattern != nil {
			rule.Pattern = strings.TrimSpace(*input.RenamePattern)
		}
		if input.RenameRequireStashID {
			rule.Condition = stashIDCondition()
		}
	}
	if input.MaxFilenameLength != nil {
		settings.MaxFilenameLength = 0
		if length := math.Trunc(*input.MaxFilenameLength); length != 0 {
			settings.MaxFilenameLength = int(max(minFilename, min(maxFilename, length)))
		}
	}
	if input.MultiValueSeparator != "" {
		settings.MultiValueSeparator = runes(input.MultiValueSeparator, 10)
	}
	settings.TaggerEndpoint = strings.TrimSpace(input.TaggerEndpoint)
	settings.PerformerEndpoint = strings.TrimSpace(input.PerformerEndpoint)
	settings.TagUpdateMode = updateMode(input.TagUpdateMode)
	settings.PerformerUpdateMode = updateMode(input.PerformerUpdateMode)
	for _, field := range organizationConstants.PerformerFields {
		if slices.Contains(input.PerformerSkippedFields, field[0]) {
			settings.PerformerSkippedFields = append(settings.PerformerSkippedFields, field[0])
		}
	}
	settings.ApprovedStrategyHash = digestValue(input.ApprovedStrategyHash)
	if named, err := namedStrategyHash(settings); err != nil || named != settings.ApprovedStrategyHash {
		return settings, err
	}
	var err error
	settings.ApprovedStrategyHash, err = strategyHash(settings)
	return settings, err
}

func updateMode(mode string) string {
	if mode == "replace" {
		return mode
	}
	return "merge"
}

func digestValue(text string) string {
	text = strings.ToLower(strings.TrimSpace(text))
	if !hexDigest.MatchString(text) {
		return ""
	}
	return text
}

// parseRule decodes one rule and checks the parts every rule shares. Only the
// last rule may leave out its filter, to match every scene the others left.
func parseRule(raw json.RawMessage, rule any, header *ruleHeader, count, index int, kind string) error {
	if trimmed := bytes.TrimSpace(raw); len(trimmed) == 0 || trimmed[0] != '{' || decodeJSON(raw, rule) != nil {
		return fmt.Errorf("Invalid %s rule %d.", kind, index)
	}
	if header.Condition.Scene == nil {
		header.Condition.Scene = map[string]any{}
	}
	if header.Condition.Find == nil {
		header.Condition.Find = map[string]any{}
	}
	if q, found := header.Condition.Find["q"]; found {
		if _, ok := q.(string); !ok {
			return fmt.Errorf("Check the scene filter for %s rule %d.", kind, index)
		}
	}
	if index < count && !header.Condition.hasFilter() {
		return fmt.Errorf("Choose a scene filter for %s rule %d.", kind, index)
	}
	header.Name = runes(strings.TrimSpace(header.Name), organizationConstants.RuleNameLength)
	return nil
}

func (rule *moveRule) validate(index int) error {
	if rule.HierarchyLevels == nil {
		return fmt.Errorf("Check the folder levels for destination rule %d.", index)
	}
	levels := []string{}
	for _, level := range rule.HierarchyLevels {
		if invalidPathChars.MatchString(level) {
			return fmt.Errorf("Use one valid folder name per level in destination rule %d.", index)
		}
		if level = strings.TrimSpace(level); level != "" {
			levels = append(levels, level)
		}
	}
	rule.HierarchyLevels = levels
	return checkRoot(rule.DestinationRoot)
}

// checkRoot accepts an empty root, meaning the file's own source, or an absolute path.
func checkRoot(root string) error {
	if strings.ContainsRune(root, 0) || root != "" && !filepath.IsAbs(root) {
		return errors.New("Choose a configured Stash video source.")
	}
	return nil
}

// runes slices text to at most n characters.
func runes(text string, n int) string {
	r := []rune(text)
	if len(r) > n {
		return string(r[:n])
	}
	return text
}

func mustJSON(value any) []byte {
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return encoded
}

// legacySingle tells whether a lone unnamed rule equals the settings saved
// before rules existed, with or without the Stash ID filter. Approvals made then
// stay valid because such a rule hashes in the earlier shape.
func legacySingle(header ruleHeader) (stashID, ok bool) {
	if header.Name != "" || header.RequireVariables || header.PrimaryOnly {
		return false, false
	}
	if q, _ := header.Condition.Find["q"].(string); strings.TrimSpace(q) != "" {
		return false, false
	}
	if len(header.Condition.Scene) == 0 {
		return false, true
	}
	if reflect.DeepEqual(header.Condition.Scene, organizationConstants.StashIDCondition.Scene) {
		return true, true
	}
	return false, false
}

// strategyHash identifies what a strategy does. Rule names only label the rules, so they do not count.
func strategyHash(settings organizationSettings) (string, error) {
	settings.MoveRules, settings.RenameRules = slices.Clone(settings.MoveRules), slices.Clone(settings.RenameRules)
	for i := range settings.MoveRules {
		settings.MoveRules[i].Name = ""
	}
	for i := range settings.RenameRules {
		settings.RenameRules[i].Name = ""
	}
	return namedStrategyHash(settings)
}

// namedStrategyHash hashes the settings as sorted, compact JSON, so approvals saved by
// earlier versions stay valid. Until 1.2.1 they covered the rule names too.
func namedStrategyHash(settings organizationSettings) (string, error) {
	values := map[string]any{
		"moveEnabled":         settings.MoveEnabled,
		"renameEnabled":       settings.RenameEnabled,
		"maxFilenameLength":   settings.MaxFilenameLength,
		"multiValueSeparator": settings.MultiValueSeparator,
	}
	if rules := settings.MoveRules; len(rules) == 1 {
		if stashID, ok := legacySingle(rules[0].ruleHeader); ok {
			values["moveRequireStashId"], values["hierarchyLevels"] = stashID, rules[0].HierarchyLevels
			if root := rules[0].DestinationRoot; root != "" {
				values["destinationRoot"] = root
			}
		}
	}
	if _, legacy := values["hierarchyLevels"]; !legacy {
		values["moveRules"] = settings.MoveRules
	}
	if rules := settings.RenameRules; len(rules) == 1 {
		if stashID, ok := legacySingle(rules[0].ruleHeader); ok {
			values["renameRequireStashId"], values["renamePattern"] = stashID, rules[0].Pattern
		}
	}
	if _, legacy := values["renamePattern"]; !legacy {
		values["renameRules"] = settings.RenameRules
	}
	var canonical any // sorted keys
	if err := decodeJSON(mustJSON(map[string]any{"strategyVersion": strategyVersion, "settings": values}), &canonical); err != nil {
		return "", err
	}
	encoded, err := protocol.JSON(canonical, false)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}

// readOrganization reads the stored section. A fresh installation starts from
// rules that only match organized scenes with a Stash ID and complete variables,
// and a last folder rule for all others.
func readOrganization(conn *sql.Conn) (organizationSettings, error) {
	var raw json.RawMessage
	if err := storage.Section(conn, PluginID, "organization", &raw); err != nil {
		return organizationSettings{}, err
	}
	// 1.0.16 left only empty approvals when the settings had never been saved.
	var saved map[string]any
	fresh := len(raw) == 0 || decodeJSON(raw, &saved) == nil
	for _, value := range saved {
		fresh = fresh && value == ""
	}
	if fresh {
		settings := defaultOrganization()
		filters := organizationConstants.DefaultFilters
		for i := range settings.MoveRules {
			settings.MoveRules[i].Condition, settings.MoveRules[i].RequireVariables = filters.Condition, filters.RequireVariables
		}
		for i := range settings.RenameRules {
			settings.RenameRules[i].Condition, settings.RenameRules[i].RequireVariables = filters.Condition, filters.RequireVariables
		}
		settings.MoveRules = append(settings.MoveRules, organizationConstants.RemainingRule)
		// Decode into a fresh value: decoding into existing maps reuses them.
		var defaults organizationSettings
		err := decodeJSON(mustJSON(settings), &defaults)
		return defaults, err
	}
	return parseOrganization(raw)
}

// organizationEditorView adds the move and rename trigger: the first enabled
// action that runs automatically.
func organizationEditorView(conn *sql.Conn) (organizationView, error) {
	settings, err := readOrganization(conn)
	if err != nil {
		return organizationView{}, err
	}
	execution, err := readExecution(conn)
	if err != nil {
		return organizationView{}, err
	}
	view := organizationView{settings, "manual"}
	for _, item := range []struct {
		enabled bool
		key     string
	}{{settings.MoveEnabled, "move"}, {settings.RenameEnabled, "rename"}} {
		if trigger := execution.Triggers[item.key]; item.enabled && trigger != "manual" {
			view.AutomationMode = trigger
			break
		}
	}
	return view, nil
}
