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
	var section encodingSection
	if given(raw) {
		if err := decodeJSON(raw, &section); err != nil {
			return encodingSection{}, fmt.Errorf("Check the encoding settings: %w", err)
		}
	}
	if section.Rules == nil {
		section.Rules = []encodingRule{}
	}
	if slices.ContainsFunc(section.Rules, func(r encodingRule) bool { return r.raw == nil }) {
		return encodingSection{}, errors.New("Check the encoding settings: a rule is empty")
	}
	return section, nil
}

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

func (r encodingRule) check() error {
	if _, found := r.raw["maxFiles"]; found {
		if err := checkLimit("files", int64(r.MaxFiles)); err != nil {
			return err
		}
	}
	resize := r.Action == "resize"
	if !resize && r.Action != "reencode" {
		return errors.New("Invalid rule action")
	}
	if !slices.Contains([]string{"", "aac", "keep", "only"}, r.Audio) {
		return errors.New("Invalid audio choice")
	}
	if r.Enabled && strings.TrimSpace(r.Name) == "" {
		return errors.New("Enabled rules need a name")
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
		if err := rule.check(); err != nil {
			return err
		}
	}
	if !given(s.Performance) {
		s.Performance = mustJSON(map[string]string{"profile": encodingSpec.Performance.DefaultProfile})
	}
	return checkPerformance(s.Performance)
}
