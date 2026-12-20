package tasks

import (
	"encoding/json"
	"errors"
	"os"
	"strconv"
)

// File numbers can be 128 bits on Windows. Keep their exact decimal digits.
type fileFingerprint struct {
	Volume   uint64
	File     json.Number
	Size     uint64
	Modified int64
}

func sourceFingerprint(path string) (fileFingerprint, error) {
	info, err := os.Stat(path)
	if err != nil {
		return fileFingerprint{}, err
	}
	if !info.Mode().IsRegular() {
		return fileFingerprint{}, errors.New("source is not a regular file")
	}
	volume, file, err := fileIdentity(path)
	if err != nil {
		return fileFingerprint{}, err
	}
	return fileFingerprint{Volume: volume, File: json.Number(file), Size: uint64(info.Size()), Modified: info.ModTime().UnixNano()}, nil
}

// Stored previews and their digests use a four-integer JSON array.
func (f fileFingerprint) fields() []any {
	return []any{f.Volume, f.File, f.Size, f.Modified}
}

func (f fileFingerprint) MarshalJSON() ([]byte, error) {
	return json.Marshal(f.fields())
}

func (f *fileFingerprint) UnmarshalJSON(data []byte) error {
	var values []json.RawMessage
	if err := json.Unmarshal(data, &values); err != nil {
		return err
	}
	if len(values) != 4 {
		return errors.New("invalid fingerprint length")
	}
	volume, err := strconv.ParseUint(string(values[0]), 10, 64)
	if err != nil {
		return err
	}
	for _, digit := range values[1] {
		if digit < '0' || digit > '9' {
			return errors.New("invalid file number")
		}
	}
	size, err := strconv.ParseUint(string(values[2]), 10, 64)
	if err != nil {
		return err
	}
	modified, err := strconv.ParseInt(string(values[3]), 10, 64)
	if err != nil {
		return err
	}
	*f = fileFingerprint{Volume: volume, File: json.Number(values[1]), Size: size, Modified: modified}
	return nil
}

type blockedScene struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Routing fields are present only when a folder rule matched, including
// cross_source=false for a move within the current source.
type routing struct {
	CanRoute        bool `json:"can_route"`
	DestinationRule int  `json:"destination_rule"`
	CrossSource     bool `json:"cross_source"`
}

type fileOperation struct {
	SceneID             string          `json:"scene_id"`
	SceneTitle          string          `json:"scene_title"`
	FileID              string          `json:"file_id"`
	Source              string          `json:"source"`
	SourcePath          string          `json:"source_path"`
	SourceBasename      string          `json:"source_basename"`
	Fingerprint         fileFingerprint `json:"source_fingerprint,omitzero"`
	DestinationRoot     string          `json:"destination_root"`
	DestinationFolder   string          `json:"destination_folder"`
	DestinationBasename string          `json:"destination_basename"`
	DestinationPath     string          `json:"destination_path"`
	*routing
	RenameRule    int            `json:"rename_rule,omitempty"`
	Actions       []string       `json:"actions"`
	Status        string         `json:"status"`
	Warnings      []string       `json:"warnings"`
	BlockedScenes []blockedScene `json:"blocked_scenes,omitzero"`
}

func (op *fileOperation) crossesSources() bool { return op.routing != nil && op.CrossSource }

func (op *fileOperation) block(warning string) {
	op.Status = "blocked"
	op.Warnings = append(op.Warnings, warning)
}

type planSummary struct {
	Ready       int `json:"ready"`
	CrossSource int `json:"cross_source"`
	Warnings    int `json:"warnings"`
	Unchanged   int `json:"unchanged"`
	Blocked     int `json:"blocked"`
	Moves       int `json:"moves"`
	Renames     int `json:"renames"`
}

type organizationPlan struct {
	StrategyHash string            `json:"strategy_hash"`
	PlanDigest   string            `json:"plan_digest"`
	Roots        []string          `json:"roots"`
	Overrides    map[string]string `json:"overrides"`
	// Settings are the normalized draft; the panel adopts them after a preview.
	Settings   organizationSettings `json:"settings"`
	Total      int                  `json:"total"`
	Operations []*fileOperation     `json:"operations"`
	Summary    planSummary          `json:"summary"`
}
