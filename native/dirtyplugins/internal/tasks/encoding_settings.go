package tasks

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

func decodeEncoding(raw json.RawMessage) (encodingSection, error) {
	if !given(raw) {
		// Settings that were never saved start with the shipped rules, as a fresh copy.
		raw = mustJSON(map[string]any{"rules": encodingSpec.Rules})
	}
	var section encodingSection
	if err := decodeJSON(raw, &section); err != nil {
		return encodingSection{}, fmt.Errorf("Check the encoding settings: %w", err)
	}
	if section.Rules == nil {
		section.Rules = []encodingRule{}
	}
	if slices.ContainsFunc(slices.Concat(section.Rules, section.Profiles), func(r encodingRule) bool { return r.raw == nil }) {
		return encodingSection{}, errors.New("Check the encoding settings: a rule or profile is empty")
	}
	fresh := section.Profiles == nil
	if err := section.adoptRecipes(); err != nil {
		return encodingSection{}, fmt.Errorf("Check the encoding settings: %w", err)
	}
	if fresh {
		section.Profiles = append(section.Profiles, encodingSpec.Profiles...)
	}
	return section, nil
}

// adoptRecipes moves the recipes of rules saved without a profile into profiles
// named after them. Rules with the same recipe share one.
func (s *encodingSection) adoptRecipes() error {
	shared := map[string]string{}
	for i, rule := range s.Rules {
		if rule.Profile != "" {
			continue
		}
		own, recipe := map[string]any{}, map[string]any{}
		for key, value := range rule.raw {
			if slices.Contains(ruleKeys, key) {
				own[key] = value
			} else if key != "profile" {
				recipe[key] = value
			}
		}
		key := digest(recipe)
		if shared[key] == "" {
			shared[key] = "profile-" + rule.ID
			recipe["id"], recipe["name"] = shared[key], cmp.Or(strings.TrimSpace(rule.Name), "Profile")
			profile, err := ruleFromFields(recipe)
			if err != nil {
				return err
			}
			s.Profiles = append(s.Profiles, profile)
		}
		own["profile"] = shared[key]
		var err error
		if s.Rules[i], err = ruleFromFields(own); err != nil {
			return err
		}
	}
	return nil
}

func (s encodingSection) profile(id string) (encodingRule, bool) {
	index := slices.IndexFunc(s.Profiles, func(p encodingRule) bool { return p.ID == id })
	if index < 0 {
		return encodingRule{}, false
	}
	return s.Profiles[index], true
}

// resolve gives each rule its profile's recipe. Profile names stay out, so
// renaming one keeps previews and remembered outputs.
func (s encodingSection) resolve() (encodingSection, error) {
	rules := make([]encodingRule, len(s.Rules))
	for i, rule := range s.Rules {
		profile, found := s.profile(rule.Profile)
		if !found {
			return encodingSection{}, errMissingProfile
		}
		raw := map[string]any{}
		for key, value := range profile.raw {
			if !slices.Contains(ruleKeys, key) {
				raw[key] = value
			}
		}
		for _, key := range ruleKeys {
			if value, found := rule.raw[key]; found {
				raw[key] = value
			}
		}
		var err error
		if rules[i], err = ruleFromFields(raw); err != nil {
			return encodingSection{}, err
		}
	}
	s.Rules, s.Profiles = rules, nil
	return s, nil
}

var errMissingProfile = errors.New("Choose a profile for each rule")

// project adds the trigger execution assigns to each rule, Manual when it has none.
func (s encodingSection) project(execution executionConfig) encodingSettingsValue {
	view := encodingSettingsValue{s, true}
	for i := range s.Rules {
		rule := &s.Rules[i]
		rule.Trigger = cmp.Or(execution.Encoding[rule.ID], "manual")
		rule.raw["trigger"] = rule.Trigger
		if rule.Enabled && rule.Trigger != "manual" {
			view.AutomationPaused = false
		}
	}
	return view
}

type encodingChoice[T comparable] struct{ Value T }
type encodingSchema struct {
	FieldOrder  []string
	Profiles    []encodingRule // what settings start with
	Rules       []encodingRule // likewise, all disabled
	Qualities   []encodingChoice[string]
	VMAFTargets []encodingChoice[float64]
	CRF         map[string]map[string]float64 `json:"crf"`
	CRFRange    map[string][2]int             `json:"crfRange"`
	Speeds      []encodingChoice[string]
	FrameRates  []encodingChoice[float64]
	Extras      struct {
		MaxLength                int
		Options, Params, Filters string
		Owned                    map[string]string
	}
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

func validChoice[T comparable](choices []encodingChoice[T], value T) bool {
	return slices.Contains(choices, encodingChoice[T]{value})
}

func checkLimit(key string, value int64) error {
	field := encodingSpec.Performance.Fields[key]
	if value < field.Min || value > field.Max {
		return fmt.Errorf("%s must be a whole number from %d to %d", field.Label, field.Min, field.Max)
	}
	return nil
}

func checkPerformance(raw json.RawMessage) error {
	spec := encodingSpec.Performance
	value := struct {
		Profile, Priority, Fallback string
		WaitForSpace                bool
		Folders                     []folderLimit
	}{Profile: spec.DefaultProfile, Priority: spec.Priorities[0].Value, Fallback: spec.DefaultFallback}
	var limits map[string]json.RawMessage
	if decodeJSON(raw, &value) != nil || decodeJSON(raw, &limits) != nil {
		return errors.New("Invalid performance settings")
	}
	if value.Profile != "custom" && !slices.ContainsFunc(spec.Profiles, func(p performanceProfile) bool { return p.Value == value.Profile }) {
		return errors.New("Choose a performance profile")
	}
	for _, key := range encodingSpec.FieldOrder {
		if limit, found := limits[key]; found {
			n, err := strconv.ParseInt(string(limit), 10, 64)
			if err != nil {
				n = -1
			}
			if err := checkLimit(key, n); err != nil {
				return err
			}
		}
	}
	if !validChoice(spec.Priorities, value.Priority) {
		return errors.New("Invalid priority")
	}
	if !validChoice(spec.Fallbacks, value.Fallback) {
		return errors.New("Invalid fallback")
	}
	if len(value.Folders) > spec.MaxFolders {
		return errors.New("Invalid folder limits")
	}
	seen := map[string]bool{}
	for _, folder := range value.Folders {
		if !filepath.IsAbs(folder.Path) || strings.ContainsRune(folder.Path, 0) || slices.Contains(strings.Split(filepath.ToSlash(folder.Path), "/"), "..") {
			return errors.New("Choose a full folder path")
		}
		key := filepath.Clean(folder.Path)
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		if seen[key] {
			return errors.New("Choose each folder only once")
		}
		seen[key] = true
		if err := checkLimit("files", int64(folder.Files)); err != nil {
			return err
		}
	}
	return nil
}

func (r encodingRule) checkRule() error {
	if _, found := r.raw["maxFiles"]; found {
		if err := checkLimit("files", int64(r.MaxFiles)); err != nil {
			return err
		}
	}
	if r.Enabled && strings.TrimSpace(r.Name) == "" {
		return errors.New("Enabled rules need a name")
	}
	return nil
}

func (r encodingRule) checkProfile() error {
	if strings.TrimSpace(r.Name) == "" {
		return errors.New("Each profile needs a name")
	}
	resize := r.Action == "resize"
	if !resize && r.Action != "reencode" && !r.repair() {
		return errors.New("Invalid profile action")
	}
	if !slices.Contains([]string{"", "aac", "keep", "only"}, r.Audio) {
		return errors.New("Invalid audio choice")
	}
	if r.Level && r.Audio == "keep" {
		return errors.New("Leveling the volume changes the audio, so it cannot stay as it is")
	}
	if (r.Codec != "h264" && r.Codec != "hevc") || !slices.Contains([]string{"auto", "cpu", "nvenc", "qsv", "amf"}, r.Encoder) {
		return errors.New("Invalid codec or encoder")
	}
	if r.Format != "keep" && r.Format != "allow" {
		return errors.New("Invalid format policy")
	}
	if !validChoice(encodingSpec.Qualities, r.Quality) {
		return errors.New("Invalid quality preset")
	}
	if bounds := encodingSpec.CRFRange[r.Codec]; !r.audioOnly() && r.Quality == "crf" &&
		!(r.CRF >= number(bounds[0]) && r.CRF <= number(bounds[1]) && float64(r.CRF) == math.Trunc(float64(r.CRF))) {
		return fmt.Errorf("Constant quality must be a whole number from %d to %d", bounds[0], bounds[1])
	}
	if _, constant := constantQuality(r); r.repair() && !constant {
		return errors.New("Repair needs a constant quality")
	}
	if r.Speed != "" && !validChoice(encodingSpec.Speeds, r.Speed) {
		return errors.New("Choose an encoding speed")
	}
	if r.FPS != 0 && !validChoice(encodingSpec.FrameRates, float64(r.FPS)) {
		return errors.New("Choose a frame rate limit")
	}
	if r.Bits != 0 && r.Bits != 8 && !(r.Bits == 10 && r.Codec == "hevc") {
		return errors.New("Color must be 8-bit, or 10-bit with H.265")
	}
	if err := r.checkExtras(); err != nil {
		return err
	}
	if !r.audioOnly() && r.Quality == "visual" && !validChoice(encodingSpec.VMAFTargets, float64(r.VMAF)) {
		return errors.New("Choose a visual quality target")
	}
	if resize && r.Quality == "source" {
		return errors.New("Same bitrate works with Reencode only; choose a quality for Resize")
	}
	validSize := func(n number) bool { return n >= 2 && n <= 16384 && float64(n) == math.Trunc(float64(n)) }
	if !r.audioOnly() && r.Quality == "custom" && !(r.Mbps >= 0.05 && r.Mbps <= 1000) ||
		resize && (!validSize(r.Width) || !validSize(r.Height)) {
		return errors.New("Bitrate must be 0.05–1000 Mbps; dimensions must be 2–16384")
	}
	return nil
}

// check validates the section and fills in its version and default profile.
func (s *encodingSection) check() error {
	if s.SchemaVersion = cmp.Or(s.SchemaVersion, 1); s.SchemaVersion != 1 {
		return errors.New("Unsupported rule schema version")
	}
	seen := map[string]bool{"": true}
	for _, rule := range s.Rules {
		if seen[rule.ID] {
			return errors.New("Each rule needs a unique ID")
		}
		seen[rule.ID] = true
		if err := rule.checkRule(); err != nil {
			return err
		}
		if _, found := s.profile(rule.Profile); !found {
			return errMissingProfile
		}
	}
	seen = map[string]bool{"": true}
	for _, profile := range s.Profiles {
		if seen[profile.ID] {
			return errors.New("Each profile needs a unique ID")
		}
		seen[profile.ID] = true
		if err := profile.checkProfile(); err != nil {
			return err
		}
	}
	if !given(s.Performance) {
		s.Performance = mustJSON(map[string]string{"profile": encodingSpec.Performance.DefaultProfile})
	}
	return checkPerformance(s.Performance)
}
