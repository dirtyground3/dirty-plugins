package tasks

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
)

// Run states. A run moves between them only along runTransitions.
const (
	runQueued      = "queued"
	runRunning     = "running"
	runPaused      = "paused"
	runReconciling = "reconciling"
	runFinalizing  = "finalizing"
	runRecovery    = "recovery"
	runCompleted   = "completed"
	runCancelled   = "cancelled"
	runFailed      = "failed"
)

var runTransitions = map[string][]string{
	// A queued run whose Stash task is gone can stop and release the file reservation.
	runQueued:      {runRunning, runFailed, runQueued, runReconciling, runPaused, runCancelled, runRecovery},
	runRunning:     {runReconciling, runRecovery, runCompleted, runFailed, runCancelled, runQueued, runPaused},
	runPaused:      {runQueued, runCancelled},
	runReconciling: {runFinalizing, runRecovery, runReconciling, runQueued, runPaused, runCancelled},
	runFinalizing:  {runQueued, runRecovery, runReconciling, runPaused, runCancelled},
	runRecovery:    {runQueued, runReconciling, runCancelled, runPaused, runRecovery, runCompleted, runFailed},
}

func terminal(status string) bool {
	return status == runCompleted || status == runCancelled || status == runFailed
}

// number is a JSON number that the panel may also have saved as numeric text.
type number float64

func (n *number) UnmarshalJSON(data []byte) error {
	text := strings.TrimSpace(strings.Trim(string(data), `"`))
	if text == "" || text == "null" {
		return nil
	}
	value, err := strconv.ParseFloat(text, 64)
	if err != nil {
		value = math.NaN() // rejected where the rule uses it
	}
	*n = number(value)
	return nil
}

// encodingRule is one encoding rule with the recipe of its profile, as previews
// and runs use it. In settings, a rule names its profile and a profile holds only
// an ID, a name and the recipe. Hashes cover every stored field, so the stored
// JSON is kept and written back unchanged beside the fields Go reads.
type encodingRule struct {
	ID        string        `json:"-"` // text or a number
	Name      string        `json:"name"`
	Enabled   bool          `json:"enabled"`
	Action    string        `json:"action"`     // resize, reencode or repair
	Audio     string        `json:"audio"`      // reencode only: aac (default), keep or only
	Check     string        `json:"check"`      // repair only: quick decodes keyframes; empty decodes every frame
	Skip      []string      `json:"skipChecks"` // repair only: the repairChecks that are off
	Direct    bool          `json:"direct"`     // repair only: re-encode without trying a copy first
	Replace   bool          `json:"replace"`    // repair only: delete the original once its repair is attached
	Level     bool          `json:"level"`      // even out the volume; not with audio keep
	Codec     string        `json:"codec"`      // h264 or hevc
	Encoder   string        `json:"encoder"`    // auto, cpu, nvenc, qsv or amf
	Format    string        `json:"format"`     // keep or allow
	Quality   string        `json:"quality"`    // high, balanced, small, crf, visual, source or custom
	CRF       number        `json:"crf"`        // with quality crf only
	VMAF      number        `json:"vmaf"`
	Mbps      number        `json:"mbps"`
	Width     number        `json:"width"`
	Height    number        `json:"height"`
	FPS       number        `json:"fps"`     // highest frame rate; 0 keeps the original
	Bits      number        `json:"bits"`    // 8 or 10; 0 keeps the original color
	Speed     string        `json:"speed"`   // empty is medium on the CPU and the GPU's own default
	Options   string        `json:"options"` // extra encoder options, checked by extraOptions
	Filters   string        `json:"filters"` // extra video filters, checked by extraFilters
	MaxFiles  int           `json:"maxFiles"`
	Profile   string        `json:"profile"` // in settings only
	Condition ruleCondition `json:"condition"`
	raw       map[string]any
}

func (r *encodingRule) UnmarshalJSON(data []byte) error {
	var raw map[string]any
	if err := decodeJSON(data, &raw); err != nil {
		return err
	}
	raw = fitRule(raw)
	type fields encodingRule // without this method
	rule := fields{Quality: "custom", raw: raw}
	if err := json.Unmarshal(mustJSON(raw), &rule); err != nil {
		return fmt.Errorf("invalid encoding rule: %w", err)
	}
	if id := raw["id"]; id != nil {
		rule.ID = fmt.Sprint(id)
	}
	*r = encodingRule(rule)
	return nil
}

// ruleKeys are the fields of a rule that do not change what it does to a file.
// Every other field belongs to its profile's recipe.
var ruleKeys = []string{"id", "name", "enabled", "condition", "maxFiles"}

func ruleFromFields(raw map[string]any) (encodingRule, error) {
	var rule encodingRule
	err := rule.UnmarshalJSON(mustJSON(raw))
	return rule, err
}

func (r encodingRule) MarshalJSON() ([]byte, error) { return json.Marshal(r.raw) }

// audioOnly rules convert or level the audio and copy the video.
func (r encodingRule) audioOnly() bool { return r.Action == "reencode" && r.Audio == "only" }

// repair rules copy a damaged file into a clean one and re-encode only what
// stays damaged.
func (r encodingRule) repair() bool { return r.Action == "repair" }

// replaces tells whether the originals of successful repairs are deleted when a run ends.
func (r encodingRule) replaces() bool { return r.repair() && r.Replace }

// checks tells whether a repair looks for one of the repairChecks.
func (r encodingRule) checks(name string) bool { return !slices.Contains(r.Skip, name) }

// reads tells whether a repair has checks that read whole files. The others take a moment.
func (r encodingRule) reads() bool { return r.checks("audio") || r.checks("picture") }

// passes lists what a file has shown when these checks find nothing.
func (r encodingRule) passes() []string {
	passed := slices.DeleteFunc(slices.Clone(repairChecks), func(name string) bool { return !r.checks(name) })
	if r.checks("picture") && r.Check != "quick" {
		passed = append(passed, "every frame")
	}
	return passed
}

// quickPasses lists what a file has shown when only the checks that take a moment find nothing.
func (r encodingRule) quickPasses() []string {
	return slices.DeleteFunc(r.passes(), func(name string) bool { return slices.Contains([]string{"audio", "picture", "every frame"}, name) })
}

// kind groups the rules that compete for a scene, in the order they are tried.
func (r encodingRule) kind() int {
	switch {
	case r.repair():
		return 0
	case r.audioOnly():
		return 2
	}
	return 1
}

// fitRule reads rules saved before the audio action and the All scenes switch
// became a Reencode audio choice and an empty filter, or with the trigger they once had.
func fitRule(rule map[string]any) map[string]any {
	rule = maps.Clone(rule)
	delete(rule, "trigger")
	delete(rule, "mode")
	if rule["action"] == "audio" {
		rule["action"], rule["audio"] = "reencode", "only"
	}
	if condition, ok := rule["condition"].(map[string]any); ok {
		if _, found := condition["all"]; found {
			condition = maps.Clone(condition)
			delete(condition, "all")
			rule["condition"] = condition
		}
	}
	if rule["action"] != "reencode" || rule["audio"] == "aac" {
		delete(rule, "audio")
	}
	if rule["level"] == false || rule["audio"] == "keep" {
		delete(rule, "level")
	}
	if rule["action"] == "repair" {
		for _, key := range []string{"level", "fps", "bits", "options", "filters"} {
			delete(rule, key)
		}
	}
	if rule["action"] != "repair" || rule["check"] != "quick" {
		delete(rule, "check")
	}
	skip := []any{}
	if chosen, ok := rule["skipChecks"].([]any); ok && rule["action"] == "repair" {
		for _, name := range repairChecks {
			if slices.Contains(chosen, any(name)) {
				skip = append(skip, name)
			}
		}
	}
	if delete(rule, "skipChecks"); len(skip) > 0 {
		rule["skipChecks"] = skip
	}
	if rule["action"] != "repair" || rule["direct"] != true {
		delete(rule, "direct")
	}
	if rule["action"] != "repair" || rule["replace"] != true {
		delete(rule, "replace")
	}
	return rule
}

// sourceIdentity is what a run compares to notice a changed file: size,
// modification time in nanoseconds, and the volume and file numbers.
type sourceIdentity struct {
	Size   int64       `json:"size"`
	Mtime  int64       `json:"mtime"`
	Device json.Number `json:"device"`
	Inode  json.Number `json:"inode"`
}

// mediaInfo is a probed file: the figures planning uses and the streams and
// chapters an output must preserve.
type mediaInfo struct {
	Width    int               `json:"width"`
	Height   int               `json:"height"`
	Duration float64           `json:"duration"`
	FPS      float64           `json:"fps"`
	Bitrate  float64           `json:"bitrate"`
	Codec    string            `json:"codec"`
	Streams  []mediaStream     `json:"streams"`
	Chapters []json.RawMessage `json:"chapters"`
	Format   json.RawMessage   `json:"format,omitempty"`
}

// mediaStream is the part of an ffprobe stream that planning and validation read.
// ffprobe reports rates, frame counts and times as text.
type mediaStream struct {
	Index          int               `json:"index"`
	CodecType      string            `json:"codec_type"`
	CodecName      string            `json:"codec_name,omitempty"`
	CodecTagString string            `json:"codec_tag_string,omitempty"`
	Width          int               `json:"width,omitempty"`
	Height         int               `json:"height,omitempty"`
	Channels       int               `json:"channels,omitempty"`
	BitRate        string            `json:"bit_rate,omitempty"`
	AvgFrameRate   string            `json:"avg_frame_rate,omitempty"`
	PixFmt         string            `json:"pix_fmt,omitempty"`
	StartTime      string            `json:"start_time,omitempty"`
	Duration       string            `json:"duration,omitempty"`
	NbFrames       string            `json:"nb_frames,omitempty"`
	ColorTransfer  string            `json:"color_transfer,omitempty"`
	Disposition    map[string]int    `json:"disposition,omitempty"`
	Tags           map[string]string `json:"tags,omitempty"`
}

// encodingOperation is one file of a preview or run, with its journal state.
type encodingOperation struct {
	ID                    string          `json:"id"`
	SceneID               string          `json:"sceneId"`
	Title                 string          `json:"title"`
	Rule                  encodingRule    `json:"rule"`
	SceneFiles            []string        `json:"sceneFiles,omitempty"`
	FileID                string          `json:"fileId"`
	Source                string          `json:"source"`
	Status                string          `json:"status"`
	Reason                string          `json:"reason,omitempty"`
	Savings               int64           `json:"savings"`
	Identity              *sourceIdentity `json:"identity,omitempty"`
	QuickHash             string          `json:"quickHash,omitempty"`
	Media                 *mediaInfo      `json:"media,omitempty"`
	Dimensions            []int           `json:"dimensions,omitempty"`
	FPS                   string          `json:"fps,omitempty"` // only when the rule lowers the frame rate
	Mbps                  *float64        `json:"mbps,omitempty"`
	CRF                   *float64        `json:"crf,omitempty"`
	VMAF                  *float64        `json:"vmaf,omitempty"`
	MeasuredWith          string          `json:"measuredWith,omitempty"`
	Convert               bool            `json:"convert,omitempty"`
	Gains                 []float64       `json:"gains,omitempty"`        // dB for each audio track, once measured
	NoHints               bool            `json:"noHints,omitempty"`      // a repair with streaming hints failed
	Remade                string          `json:"remade,omitempty"`       // what a repair re-encoded: video, audio or both
	CheckOnly             bool            `json:"checkOnly,omitempty"`    // find whether a repair is needed, change nothing
	Playable              bool            `json:"playable,omitempty"`     // the quick checks of its repair found nothing
	KeepOriginal          bool            `json:"keepOriginal,omitempty"` // its repair may lack something the original has
	RepairID              string          `json:"repairId,omitempty"`     // the run that repairs what a check found
	ActionKey             string          `json:"actionKey,omitempty"`
	Destination           string          `json:"destination,omitempty"`
	Muxer                 string          `json:"muxer,omitempty"`
	Output                string          `json:"output,omitempty"`
	Encoder               string          `json:"encoder,omitempty"`
	Fallback              bool            `json:"fallback,omitempty"`
	SourceHash            string          `json:"sourceHash,omitempty"`
	OutputHash            string          `json:"outputHash,omitempty"`
	OutputSize            int64           `json:"outputSize,omitempty"`
	OutputFileID          string          `json:"outputFileId,omitempty"`
	AddedBytes            int64           `json:"addedBytes,omitempty"`
	CleanupPending        bool            `json:"cleanupPending,omitempty"`
	InvalidOutputIdentity *sourceIdentity `json:"invalidOutputIdentity,omitempty"`
	InvalidSourceIdentity *sourceIdentity `json:"invalidSourceIdentity,omitempty"`
}

// encodingSection is the stored encoding section.
type encodingSection struct {
	SchemaVersion int             `json:"schemaVersion,omitzero"`
	Profiles      []encodingRule  `json:"profiles,omitzero"`
	Rules         []encodingRule  `json:"rules"`
	Performance   json.RawMessage `json:"performance,omitempty"`
}

// encodingPreview is a planned set of operations that a run may apply.
type encodingPreview struct {
	ID         string               `json:"id"`
	Status     string               `json:"status"`
	Settings   encodingSection      `json:"settings"`
	Created    float64              `json:"created"`
	Operations []*encodingOperation `json:"operations,omitzero"`
	ReadPace   float64              `json:"readPace,omitempty"` // seconds a check needs for each byte, from a short trial
	Error      string               `json:"error,omitempty"`
	revision   int64
}

// fileAction is a run's latest Make primary or Delete originals action.
type fileAction struct {
	ID      string  `json:"id"`
	Mode    string  `json:"mode"`
	Status  string  `json:"status"`
	Changed int     `json:"changed"`
	Skipped int     `json:"skipped"`
	Failed  int     `json:"failed"`
	Reasons [][]any `json:"reasons"`
}

// pendingStop is a stop that waits for locked temporary files to be removed.
type pendingStop struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
}

// encodingRun is the journal of one run: its settings snapshot and every
// operation's state, which are stored apart. One worker at a time writes it.
type encodingRun struct {
	ID            string               `json:"id"`
	Status        string               `json:"status"`
	Created       float64              `json:"created"`
	Started       float64              `json:"started,omitempty"`
	PausedAt      float64              `json:"pausedAt,omitempty"`
	PausedSeconds float64              `json:"pausedSeconds,omitempty"`
	Settings      encodingSection      `json:"settings"`
	RulesDigest   string               `json:"rulesDigest"`
	Operations    []*encodingOperation `json:"operations,omitempty"`
	PerRecord     int                  `json:"perRecord,omitempty"` // how many files a record holds
	Summary       *runSummary          `json:"summary,omitempty"`   // for the history, which reads no files
	ReadPace      float64              `json:"readPace,omitempty"`  // of its preview
	FileAction    *fileAction          `json:"fileAction,omitempty"`
	PendingStop   *pendingStop         `json:"pendingStop,omitempty"`
	Error         string               `json:"error,omitempty"`
	revision      int64
	stored        []encodingOperation // its files as they are stored; nothing changes their media in place
}

// result is what a finished run keeps of a file: what became of it. A file that was encoded also keeps what
// its file actions compare, and one that a check found everything its repair starts from.
func (op *encodingOperation) result() *encodingOperation {
	if op.Status == "found" {
		return op
	}
	kept := &encodingOperation{ID: op.ID, SceneID: op.SceneID, Title: op.Title, Rule: op.Rule, FileID: op.FileID, Source: op.Source,
		Status: op.Status, Reason: op.Reason, CheckOnly: op.CheckOnly, Playable: op.Playable}
	if op.Status != "completed" {
		return kept
	}
	kept.Destination, kept.Identity, kept.Dimensions, kept.Mbps, kept.CRF, kept.VMAF = op.Destination, op.Identity, op.Dimensions, op.Mbps, op.CRF, op.VMAF
	kept.Convert, kept.Gains, kept.Remade, kept.KeepOriginal = op.Convert, op.Gains, op.Remade, op.KeepOriginal
	kept.OutputFileID, kept.OutputSize, kept.OutputHash, kept.SourceHash = op.OutputFileID, op.OutputSize, op.OutputHash, op.SourceHash
	kept.AddedBytes = op.AddedBytes
	kept.InvalidOutputIdentity, kept.InvalidSourceIdentity = op.InvalidOutputIdentity, op.InvalidSourceIdentity
	if op.Media != nil {
		media := *op.Media
		media.Chapters, media.Format, media.Streams = nil, nil, nil
		for _, stream := range op.Media.Streams {
			if op.Rule.optional(stream) { // an original with data that its copy lacks is never deleted
				media.Streams = append(media.Streams, stream)
			}
		}
		kept.Media = &media
	}
	return kept
}

// replacesOriginal tells whether the original goes once its repair is attached.
func (op *encodingOperation) replacesOriginal() bool { return op.Rule.replaces() && !op.KeepOriginal }

// awaitsCheck tells a file of a preview that its repair has yet to read in full.
func (op *encodingOperation) awaitsCheck() bool { return op.Status == "ready" && op.Rule.repair() }

// checkOnly tells a run that only finds which files need a repair.
func (run *encodingRun) checkOnly() bool {
	return slices.ContainsFunc(run.Operations, func(op *encodingOperation) bool { return op.CheckOnly })
}

// transition moves the run to status and saves it. With expected, it changes
// nothing and reports false when the run is in another state.
func (run *encodingRun) transition(save func(*encodingRun) error, status string, expected ...string) (bool, error) {
	if len(expected) > 0 && run.Status != expected[0] {
		return false, nil
	}
	allowed := false
	for _, next := range runTransitions[run.Status] {
		allowed = allowed || next == status
	}
	if !allowed {
		return false, fmt.Errorf("Invalid encoding run transition: %s -> %s", run.Status, status)
	}
	previous := run.Status
	run.Status = status
	if err := save(run); err != nil {
		run.Status = previous
		return false, err
	}
	return true, nil
}

// progressRecord is the latest stage of a preview or run, for the panel.
type progressRecord struct {
	ID       string          `json:"id"`
	Stage    string          `json:"stage"`
	Progress *float64        `json:"progress"`
	Started  float64         `json:"started,omitempty"`
	Active   json.RawMessage `json:"active,omitempty"`
	Used     json.RawMessage `json:"used,omitempty"`
	Limits   json.RawMessage `json:"limits,omitempty"`
	ETA      *int64          `json:"eta,omitempty"`
}

// rulesDigest identifies a rule set. Scheduling limits do not change output
// bytes and stay out of it.
func rulesDigest(rules []encodingRule) string {
	values := make([]map[string]any, len(rules))
	for i, rule := range rules {
		values[i] = maps.Clone(rule.raw)
		delete(values[i], "maxFiles")
	}
	return digest(values)
}

// actionKey identifies what a rule does to a file's bytes. Converting only the
// audio depends only on the format policy and leveling; default choices are not stored.
func (r encodingRule) actionKey() string {
	if r.audioOnly() {
		key := map[string]any{"action": "audio", "format": r.raw["format"]}
		if r.Level {
			key["level"] = true
		}
		return digest(key)
	}
	value := maps.Clone(r.raw)
	for _, key := range ruleKeys {
		delete(value, key)
	}
	delete(value, "replace") // the repaired file is the same
	delete(value, "skipChecks")
	if value["audio"] == "aac" {
		delete(value, "audio")
	}
	return digest(value)
}

// completedKey names the remembered outcome of one source file and recipe.
func (op *encodingOperation) completedKey() string { return digest([]any{op.FileID, op.ActionKey}) }

// skipKey names why a run left a file alone. A healthy file stays healthy when
// the settings of a repair change, for the checks its record lists.
func (op *encodingOperation) skipKey() string {
	if op.Rule.repair() {
		return digest([]any{op.FileID, "repair", "passed checks"})
	}
	return op.completedKey()
}
