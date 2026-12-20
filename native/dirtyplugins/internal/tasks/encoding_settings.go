package tasks

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// Only execution owns automation choices. The panel and workers see the
// effective trigger on each rule, including rules with no saved choice.
func projectEncoding(stored, execution map[string]any) (map[string]any, error) {
	current := map[string]any{}
	maps.Copy(current, stored)
	choices, _ := execution["encoding"].(map[string]any)
	rules, ok := get(stored, "rules", []any{}).([]any)
	if !ok {
		return nil, errors.New("Rules must be a list")
	}
	projected := make([]any, 0, len(rules))
	paused := true
	for _, item := range rules {
		rule, ok := item.(map[string]any)
		if !ok || rule["id"] == nil {
			return nil, errors.New("Each rule needs a unique ID")
		}
		mode := trigger(choices[pyStr(rule["id"])])
		copyRule := maps.Clone(rule)
		copyRule["trigger"] = mode
		projected = append(projected, copyRule)
		if truthy(rule["enabled"]) && mode != "manual" {
			paused = false
		}
	}
	current["rules"], current["automationPaused"] = projected, paused
	return current, nil
}

type encodingChoice[T comparable] struct{ Value T }
type encodingSchema struct {
	FieldOrder      []string
	Qualities       []encodingChoice[string]
	VMAFTargets     []encodingChoice[float64]
	CRF             map[string]map[string]float64 `json:"crf"`
	QualityMbps1080 map[string]map[string]float64 `json:"qualityMbps1080p"`
	Performance     struct {
		DefaultProfile        string
		DefaultFallback       string
		Profiles              []performanceProfile
		Priorities, Fallbacks []encodingChoice[string]
		Fields                map[string]struct {
			Label    string
			Min, Max int64
		}
		MaxFolders int
	}
}

type performanceProfile struct {
	Value                                                                                            string
	Files, Probes, Hashes, PerDrive, FFmpeg, Audio, Hardware, Software, Validation, Quality, Percent int
	Priority                                                                                         string
}

var encodingSpec = func() encodingSchema {
	var spec encodingSchema
	if err := json.Unmarshal([]byte(encodingJSON), &spec); err != nil {
		panic(err)
	}
	return spec
}()

func validChoice[T comparable](choices []encodingChoice[T], raw any) bool {
	value, ok := raw.(T)
	return ok && slices.Contains(choices, encodingChoice[T]{value})
}

func checkLimit(key string, value any) error {
	field := encodingSpec.Performance.Fields[key]
	number, _ := value.(json.Number)
	n, err := number.Int64()
	if err != nil || n < field.Min || n > field.Max {
		return fmt.Errorf("%s must be a whole number from %d to %d", field.Label, field.Min, field.Max)
	}
	return nil
}

func performanceSettings(raw any) (map[string]any, error) {
	value, ok := raw.(map[string]any)
	if !ok {
		return nil, errors.New("Invalid performance settings")
	}
	spec := encodingSpec.Performance
	profile := get(value, "profile", spec.DefaultProfile)
	if profile != "custom" && !slices.ContainsFunc(spec.Profiles, func(p performanceProfile) bool { return p.Value == profile }) {
		return nil, errors.New("Choose a performance profile")
	}
	result := map[string]any{"profile": profile}
	for _, key := range encodingSpec.FieldOrder {
		if field, found := value[key]; found {
			if err := checkLimit(key, field); err != nil {
				return nil, err
			}
			result[key] = field
		}
	}
	if priority, found := value["priority"]; found {
		if !validChoice(spec.Priorities, priority) {
			return nil, errors.New("Invalid priority")
		}
		result["priority"] = priority
	}
	if fallback, found := value["fallback"]; found {
		if !validChoice(spec.Fallbacks, fallback) {
			return nil, errors.New("Invalid fallback")
		}
		result["fallback"] = fallback
	}
	if wait, found := value["waitForSpace"]; found {
		if !isBool(wait) {
			return nil, errors.New("Invalid free space policy")
		}
		result["waitForSpace"] = wait
	}
	folders, ok := get(value, "folders", []any{}).([]any)
	if !ok || len(folders) > spec.MaxFolders {
		return nil, errors.New("Invalid folder limits")
	}
	seen := map[string]bool{}
	var limits []any
	for _, item := range folders {
		folder, _ := item.(map[string]any)
		path, _ := folder["path"].(string)
		if !filepath.IsAbs(path) || strings.ContainsRune(path, 0) || slices.Contains(strings.Split(filepath.ToSlash(path), "/"), "..") {
			return nil, errors.New("Choose a full folder path")
		}
		key := filepath.Clean(path)
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if seen[key] {
			return nil, errors.New("Choose each folder only once")
		}
		seen[key] = true
		if err := checkLimit("files", folder["files"]); err != nil {
			return nil, err
		}
		limits = append(limits, map[string]any{"path": path, "files": folder["files"]})
	}
	if len(limits) > 0 {
		result["folders"] = limits
	}
	return result, nil
}

// Preserve unknown rule fields when saving, including native Stash filters.
// Older audio-only rules are now represented by the Reencode audio choice.
func storedRule(input map[string]any) map[string]any {
	rule := maps.Clone(input)
	delete(rule, "mode")
	delete(rule, "trigger")
	if rule["action"] == "audio" {
		rule["action"], rule["audio"] = "reencode", "only"
	}
	if rule["action"] != "reencode" || rule["audio"] == "aac" {
		delete(rule, "audio")
	}
	if condition, ok := rule["condition"].(map[string]any); ok {
		filter := maps.Clone(condition)
		delete(filter, "all")
		rule["condition"] = filter
	}
	return rule
}

func validateEncodingRule(rule map[string]any) error {
	if files, found := rule["maxFiles"]; found {
		if err := checkLimit("files", files); err != nil {
			return err
		}
	}
	resize := rule["action"] == "resize"
	if !resize && rule["action"] != "reencode" {
		return errors.New("Invalid rule action")
	}
	audio := get(rule, "audio", "aac")
	if audio != "aac" && audio != "keep" && audio != "only" {
		return errors.New("Invalid audio choice")
	}
	if raw := rule["condition"]; truthy(raw) {
		condition, ok := raw.(map[string]any)
		for _, key := range []string{"scene", "find"} {
			if _, valid := get(condition, key, map[string]any{}).(map[string]any); !ok || !valid {
				return errors.New("Invalid native scene filter")
			}
		}
	}
	if truthy(rule["enabled"]) && pyStrip(pyStr(get(rule, "name", ""))) == "" {
		return errors.New("Enabled rules need a name")
	}
	encoder, _ := rule["encoder"].(string)
	if (rule["codec"] != "h264" && rule["codec"] != "hevc") || !slices.Contains([]string{"auto", "cpu", "nvenc", "qsv", "amf"}, encoder) {
		return errors.New("Invalid codec or encoder")
	}
	if rule["format"] != "keep" && rule["format"] != "allow" {
		return errors.New("Invalid format policy")
	}
	quality := get(rule, "quality", "custom")
	if !validChoice(encodingSpec.Qualities, quality) {
		return errors.New("Invalid quality preset")
	}
	if audio != "only" && quality == "visual" {
		target, ok := rule["vmaf"].(json.Number)
		score, err := target.Float64()
		if !ok || err != nil || !validChoice(encodingSpec.VMAFTargets, score) {
			return errors.New("Choose a visual quality target")
		}
	}
	if resize && quality == "source" {
		return errors.New("Same bitrate works with Reencode only; choose a quality for Resize")
	}
	rate, width, height := 1.0, 2.0, 2.0
	var ok bool
	if audio != "only" && quality == "custom" {
		if rate, ok = pyFloat(get(rule, "mbps", json.Number("0"))); !ok {
			return errors.New("Enter valid bitrate and dimensions")
		}
	}
	if resize {
		var validHeight bool
		width, ok = pyFloat(get(rule, "width", json.Number("0")))
		height, validHeight = pyFloat(get(rule, "height", json.Number("0")))
		if !ok || !validHeight {
			return errors.New("Enter valid bitrate and dimensions")
		}
	}
	validSize := func(n float64) bool { return n >= 2 && n <= 16384 && n == math.Trunc(n) }
	if math.IsNaN(rate) || rate < 0.05 || rate > 1000 || !validSize(width) || !validSize(height) {
		return errors.New("Bitrate must be 0.05–1000 Mbps; dimensions must be 2–16384")
	}
	return nil
}

func encodingSettings(value map[string]any) (map[string]any, error) {
	inputs, ok := get(value, "rules", []any{}).([]any)
	if !ok {
		return nil, errors.New("Rules must be a list")
	}
	if !equalInteger(get(value, "schemaVersion", json.Number("1")), 1) {
		return nil, errors.New("Unsupported rule schema version")
	}
	seen := map[any]bool{}
	rules := make([]any, 0, len(inputs))
	for _, item := range inputs {
		input, _ := item.(map[string]any)
		id := input["id"]
		switch id.(type) {
		case string, json.Number:
		default:
			return nil, errors.New("Each rule needs a unique ID")
		}
		if !truthy(id) || seen[id] {
			return nil, errors.New("Each rule needs a unique ID")
		}
		seen[id] = true
		rule := storedRule(input)
		if err := validateEncodingRule(rule); err != nil {
			return nil, err
		}
		rules = append(rules, rule)
	}
	performance, err := performanceSettings(get(value, "performance", map[string]any{}))
	if err != nil {
		return nil, err
	}
	return map[string]any{"schemaVersion": 1, "rules": rules, "performance": performance}, nil
}
