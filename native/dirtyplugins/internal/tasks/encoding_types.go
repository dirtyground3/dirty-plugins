package tasks

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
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
		return fmt.Errorf("invalid number %s", data)
	}
	*n = number(value)
	return nil
}

// encodingRule is one encoding rule. Its hashes cover every stored field, so the
// stored JSON is kept and written back unchanged beside the fields Go reads.
type encodingRule struct {
	ID        string
	Name      string
	Enabled   bool
	Trigger   string // older runs stored the trigger in the rule
	Action    string // resize or reencode
	Audio     string // reencode only: aac (default), keep or only
	Codec     string // h264 or hevc
	Encoder   string // auto, cpu, nvenc, qsv or amf
	Format    string // keep or allow
	Quality   string // high, balanced, small, visual, source or custom
	VMAF      number
	Mbps      number
	Width     number
	Height    number
	MaxFiles  int
	Condition ruleCondition
	raw       map[string]any
}

func (r *encodingRule) UnmarshalJSON(data []byte) error {
	var raw map[string]any
	if err := decodeJSON(data, &raw); err != nil {
		return err
	}
	raw = fitRule(raw)
	var fields struct {
		ID        json.RawMessage `json:"id"`
		Name      string          `json:"name"`
		Enabled   bool            `json:"enabled"`
		Trigger   string          `json:"trigger"`
		Action    string          `json:"action"`
		Audio     string          `json:"audio"`
		Codec     string          `json:"codec"`
		Encoder   string          `json:"encoder"`
		Format    string          `json:"format"`
		Quality   string          `json:"quality"`
		VMAF      number          `json:"vmaf"`
		Mbps      number          `json:"mbps"`
		Width     number          `json:"width"`
		Height    number          `json:"height"`
		MaxFiles  int             `json:"maxFiles"`
		Condition ruleCondition   `json:"condition"`
	}
	if err := json.Unmarshal(mustJSON(raw), &fields); err != nil {
		return fmt.Errorf("invalid encoding rule: %w", err)
	}
	*r = encodingRule{ID: strings.Trim(string(fields.ID), `"`), Name: fields.Name, Enabled: fields.Enabled,
		Trigger: fields.Trigger, Action: fields.Action, Audio: fields.Audio, Codec: fields.Codec, Encoder: fields.Encoder,
		Format: fields.Format, Quality: fields.Quality, VMAF: fields.VMAF, Mbps: fields.Mbps, Width: fields.Width,
		Height: fields.Height, MaxFiles: fields.MaxFiles, Condition: fields.Condition, raw: raw}
	if r.Quality == "" {
		r.Quality = "custom"
	}
	return nil
}

func (r encodingRule) MarshalJSON() ([]byte, error) { return json.Marshal(r.raw) }

// audioOnly rules convert WMA audio and copy the video.
func (r encodingRule) audioOnly() bool { return r.Action == "reencode" && r.Audio == "only" }

// fitRule reads rules saved before the audio action and the All scenes switch
// became a Reencode audio choice and an empty filter.
func fitRule(rule map[string]any) map[string]any {
	rule = maps.Clone(rule)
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
	SceneFiles            []string        `json:"sceneFiles"`
	FileID                string          `json:"fileId"`
	Source                string          `json:"source"`
	Status                string          `json:"status"`
	Reason                string          `json:"reason,omitempty"`
	Savings               int64           `json:"savings"`
	Identity              *sourceIdentity `json:"identity,omitempty"`
	QuickHash             string          `json:"quickHash,omitempty"`
	Media                 *mediaInfo      `json:"media,omitempty"`
	Dimensions            []int           `json:"dimensions,omitempty"`
	Mbps                  *float64        `json:"mbps,omitempty"`
	CRF                   *float64        `json:"crf,omitempty"`
	VMAF                  *float64        `json:"vmaf,omitempty"`
	MeasuredWith          string          `json:"measuredWith,omitempty"`
	Convert               bool            `json:"convert,omitempty"`
	ActionKey             string          `json:"actionKey,omitempty"`
	Destination           string          `json:"destination,omitempty"`
	Muxer                 string          `json:"muxer,omitempty"`
	Output                string          `json:"output,omitempty"`
	Encoder               string          `json:"encoder,omitempty"`
	Fallback              bool            `json:"fallback,omitempty"`
	SourceHash            string          `json:"sourceHash,omitempty"`
	OutputHash            string          `json:"outputHash,omitempty"`
	OutputMedia           *mediaInfo      `json:"outputMedia,omitempty"`
	OutputSize            int64           `json:"outputSize,omitempty"`
	ScanJob               string          `json:"scanJob,omitempty"`
	OutputFileID          string          `json:"outputFileId,omitempty"`
	AddedBytes            int64           `json:"addedBytes,omitempty"`
	ActualSavings         *int64          `json:"actualSavings,omitempty"` // 0 once attached
	CleanupPending        bool            `json:"cleanupPending,omitempty"`
	InvalidOutputIdentity *sourceIdentity `json:"invalidOutputIdentity,omitempty"`
	InvalidSourceIdentity *sourceIdentity `json:"invalidSourceIdentity,omitempty"`
}

// encodingSettingsValue is the encoding section a preview or run snapshots.
type encodingSettingsValue struct {
	SchemaVersion    int             `json:"schemaVersion"`
	Rules            []encodingRule  `json:"rules"`
	AutomationPaused bool            `json:"automationPaused"`
	Performance      json.RawMessage `json:"performance,omitempty"`
}

// encodingPreview is a planned set of operations that a run may apply.
type encodingPreview struct {
	ID                string                `json:"id"`
	Status            string                `json:"status"`
	Settings          encodingSettingsValue `json:"settings"`
	Automatic         bool                  `json:"automatic"`
	AutomationTrigger string                `json:"automationTrigger,omitempty"`
	RuleIDs           []string              `json:"ruleIds,omitempty"`
	Scenes            []int64               `json:"scenes,omitzero"`
	Created           float64               `json:"created"`
	Operations        []*encodingOperation  `json:"operations,omitzero"`
	RunID             string                `json:"runId,omitempty"`
	Error             string                `json:"error,omitempty"`
	revision          int64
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
// operation's state. One worker at a time writes it.
type encodingRun struct {
	ID                string                `json:"id"`
	Status            string                `json:"status"`
	Created           float64               `json:"created"`
	Started           float64               `json:"started,omitempty"`
	PausedAt          float64               `json:"pausedAt,omitempty"`
	PausedSeconds     float64               `json:"pausedSeconds,omitempty"`
	Settings          encodingSettingsValue `json:"settings"`
	RulesDigest       string                `json:"rulesDigest"`
	Automatic         bool                  `json:"automatic"`
	AutomationTrigger *string               `json:"automationTrigger"`
	Operations        []*encodingOperation  `json:"operations"`
	FileAction        *fileAction           `json:"fileAction,omitempty"`
	PendingStop       *pendingStop          `json:"pendingStop,omitempty"`
	Error             string                `json:"error,omitempty"`
	revision          int64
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
	ID        string          `json:"id"`
	Stage     string          `json:"stage"`
	Progress  *float64        `json:"progress"`
	Heartbeat float64         `json:"heartbeat"`
	PID       int             `json:"pid"`
	Started   float64         `json:"started,omitempty"`
	Active    json.RawMessage `json:"active,omitempty"`
	Used      json.RawMessage `json:"used,omitempty"`
	Limits    json.RawMessage `json:"limits,omitempty"`
	ETA       *int64          `json:"eta,omitempty"`
}

// digest is the SHA-256 of sorted ASCII JSON that names completed outputs,
// quality searches and rule sets. Earlier versions stored the same hashes.
func digest(value any) string {
	var canonical any
	if err := decodeJSON(mustJSON(value), &canonical); err != nil {
		panic(err)
	}
	encoded, err := protocol.Dumps(canonical, true, true)
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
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
// audio depends only on the format policy; the default audio choice is not stored.
func (r encodingRule) actionKey() string {
	if r.audioOnly() {
		return digest(map[string]any{"action": "audio", "format": r.raw["format"]})
	}
	value := maps.Clone(r.raw)
	for _, key := range []string{"id", "name", "mode", "trigger", "enabled", "condition", "maxFiles"} {
		delete(value, key)
	}
	if value["audio"] == "aac" {
		delete(value, "audio")
	}
	return digest(value)
}

// completedKey names the remembered outcome of one source file and recipe.
func (op *encodingOperation) completedKey() string { return digest([]any{op.FileID, op.ActionKey}) }
