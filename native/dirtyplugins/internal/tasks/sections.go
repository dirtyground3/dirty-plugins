package tasks

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const settingsNamespace = "dirtyTasks.settings"

type backupOptions struct {
	Folder        string `json:"folder"`
	Keep          int    `json:"keep"`
	Blobs         bool   `json:"blobs"`
	Scrapers      bool   `json:"scrapers"`
	Configuration bool   `json:"configuration"`
	DirtyPlugins  bool   `json:"dirtyPlugins"`
}

func backupSettings(value map[string]any) backupOptions {
	options := defaultBackup
	if folder, ok := value["folder"].(string); ok {
		options.Folder = strings.TrimSpace(folder)
	}
	if keep, ok := value["keep"].(json.Number); ok {
		if count, err := keep.Int64(); err == nil {
			options.Keep = int(max(0, min(backupKeepMax, count)))
		}
	}
	for key, field := range map[string]*bool{
		"blobs": &options.Blobs, "scrapers": &options.Scrapers,
		"configuration": &options.Configuration, "dirtyPlugins": &options.DirtyPlugins,
	} {
		if enabled, ok := value[key].(bool); ok {
			*field = enabled
		}
	}
	return options
}

func readSection(conn *sql.Conn, key string) (map[string]any, error) {
	var raw json.RawMessage
	if err := storage.Section(conn, PluginID, key, &raw); err != nil || len(raw) == 0 {
		return nil, err
	}
	return decodeSection(raw)
}

func decodeSection(raw []byte) (map[string]any, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	section, _ := value.(map[string]any)
	return section, nil
}

func trigger(value any) string {
	mode, _ := value.(string)
	if !slices.Contains(runModes, mode) {
		return "manual"
	}
	return mode
}

func scheduleSetting(value any) (Schedule, bool) {
	item, _ := value.(map[string]any)
	at, _ := item["time"].(string)
	week, _ := item["days"].([]any)
	days := make([]int, 0, len(week))
	for _, day := range week {
		if number, ok := day.(json.Number); ok {
			if i, err := number.Int64(); err == nil && i >= 0 && i <= 6 {
				days = append(days, int(i))
			}
		}
	}
	return (Schedule{Time: at, Days: days}).valid()
}

// executionConfig owns every automation choice: the trigger of each action and
// encoding rule, and the schedules that use them.
type executionConfig struct {
	Triggers  map[string]string // action key to run mode
	Encoding  map[string]string // encoding rule ID to run mode
	Schedules map[string]Schedule
}

// The stored and edited section keeps the action triggers at the top level.
func (e executionConfig) MarshalJSON() ([]byte, error) {
	out := make(map[string]any, len(e.Triggers)+2)
	for key, mode := range e.Triggers {
		out[key] = mode
	}
	out["encoding"], out["schedules"] = e.Encoding, e.Schedules
	return json.Marshal(out)
}

func readExecution(conn *sql.Conn) (executionConfig, error) {
	value, err := readSection(conn, "execution")
	if err != nil {
		return executionConfig{}, err
	}
	return executionSettings(value, false)
}

// executionSettings reads the section; unknown triggers and incomplete schedules
// count as Manual. With validate, the panel's input must be complete instead.
func executionSettings(value map[string]any, validate bool) (executionConfig, error) {
	invalidMode := errors.New("Choose Manual, Scan, Identify, or a schedule")
	invalidSchedule := errors.New("Choose a time and at least one day for each schedule")
	encoding, encodingOK := value["encoding"].(map[string]any)
	configured, schedulesOK := value["schedules"].(map[string]any)
	if validate && (!encodingOK || !schedulesOK) {
		if !encodingOK {
			return executionConfig{}, invalidMode
		}
		return executionConfig{}, invalidSchedule
	}
	config := executionConfig{
		Triggers:  make(map[string]string, len(actionKeys)),
		Encoding:  make(map[string]string, len(encoding)),
		Schedules: make(map[string]Schedule, len(configured)),
	}
	scheduled := false
	readTrigger := func(raw any) (string, error) {
		mode := trigger(raw)
		if validate && raw != mode {
			return "", invalidMode
		}
		scheduled = scheduled || mode == "schedule"
		return mode, nil
	}
	for _, key := range actionKeys {
		raw, found := value[key]
		if !found {
			raw = "manual"
		}
		mode, err := readTrigger(raw)
		if err != nil {
			return executionConfig{}, err
		}
		config.Triggers[key] = mode
	}
	for key, raw := range encoding {
		mode, err := readTrigger(raw)
		if err != nil {
			return executionConfig{}, err
		}
		config.Encoding[key] = mode
	}
	for key, raw := range configured {
		if schedule, ok := scheduleSetting(raw); ok {
			config.Schedules[key] = schedule
		} else if validate {
			return executionConfig{}, invalidSchedule
		}
	}
	if validate && scheduled {
		check := func(key, mode string) bool {
			_, found := config.Schedules[key]
			return mode != "schedule" || found
		}
		for key, mode := range config.Triggers {
			if !check(key, mode) {
				return executionConfig{}, invalidSchedule
			}
		}
		for key, mode := range config.Encoding {
			if !check("encoding:"+key, mode) {
				return executionConfig{}, invalidSchedule
			}
		}
	}
	return config, nil
}

type sectionSnapshot struct {
	Settings any   `json:"settings"`
	Revision int64 `json:"revision"`
}

// All DirtyTasks sections share one settings owner, with independent revisions.
// Project trigger choices from execution in the same transaction as the section.
func sectionView(conn *sql.Conn, section string) (any, error) {
	if section == "organization" {
		return organizationEditorView(conn)
	}
	value, err := readSection(conn, section)
	if err != nil {
		return nil, err
	}
	switch section {
	case "execution":
		return executionSettings(value, false)
	case "encoding":
		execution, err := readSection(conn, "execution")
		if err != nil {
			return nil, err
		}
		return projectEncoding(value, execution)
	case "backup":
		return backupSettings(value), nil
	}
	return nil, errors.New("Unknown task settings section")
}

func validateSection(section string, value map[string]any) (any, error) {
	switch section {
	case "organization":
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		return parseOrganization(raw)
	case "encoding":
		return encodingSettings(value)
	case "execution":
		return executionSettings(value, true)
	case "backup":
		folder, valid := value["folder"].(string)
		folder = strings.TrimSpace(folder)
		if !valid || folder != "" && !filepath.IsAbs(folder) {
			return nil, errors.New("Enter a full backup folder path, or leave it empty for Stash's backup folder")
		}
		number, _ := value["keep"].(json.Number)
		keep, err := number.Int64()
		if err != nil || keep < 0 || keep > backupKeepMax {
			return nil, fmt.Errorf("Keep between 0 and %d backups", backupKeepMax)
		}
		return backupSettings(value), nil
	}
	return nil, errors.New("Invalid task settings")
}

// Accept integral JSON floats as Python does, but never strings or booleans.
func equalInteger(expected any, revision int64) bool {
	number, ok := expected.(json.Number)
	if !ok {
		return false
	}
	if n, err := number.Int64(); err == nil {
		return n == revision
	}
	f, err := number.Float64()
	return err == nil && f >= 0 && f < math.MaxInt64 && f == math.Trunc(f) && int64(f) == revision
}

func taskSettings(conn *sql.Conn, mode string, args map[string]any) (any, error) {
	section, _ := args["section"].(string)
	if !slices.Contains([]string{"organization", "encoding", "execution", "backup"}, section) {
		if mode == "saveTaskSettings" {
			return nil, errors.New("Invalid task settings")
		}
		return nil, errors.New("Unknown task settings section")
	}
	transaction := storage.Read
	var normalized any
	if mode == "saveTaskSettings" {
		value, ok := args["settings"].(map[string]any)
		if !ok {
			return nil, errors.New("Invalid task settings")
		}
		var err error
		normalized, err = validateSection(section, value)
		if err != nil {
			return nil, err
		}
		transaction = storage.Write
	}
	var result sectionSnapshot
	err := transaction(conn, func() error {
		if err := storage.Metadata(conn, settingsNamespace, section, &result.Revision); err != nil {
			return err
		}
		if mode == "saveTaskSettings" {
			if !equalInteger(args["expectedRevision"], result.Revision) {
				return errors.New("These task settings changed in another session. Reload saved settings and retry.")
			}
			if err := storage.PutSection(conn, PluginID, section, normalized); err != nil {
				return err
			}
			result.Revision++
			if err := storage.PutMetadata(conn, settingsNamespace, section, result.Revision); err != nil {
				return err
			}
		}
		var err error
		result.Settings, err = sectionView(conn, section)
		return err
	})
	return result, err
}

// The notice belongs to the whole plugin. Never create an import marker on
// a fresh database or overwrite the counts from an earlier import.
func migrationNotice(conn *sql.Conn, dismiss bool) (map[string]any, error) {
	summary := map[string]any{}
	transaction := storage.Read
	if dismiss {
		transaction = storage.Write
	}
	err := transaction(conn, func() error {
		if err := storage.Metadata(conn, settingsNamespace, "migrated", &summary); err != nil {
			return err
		}
		if dismiss && len(summary) > 0 {
			summary["dismissed"] = true
			return storage.PutMetadata(conn, settingsNamespace, "migrated", summary)
		}
		return nil
	})
	return summary, err
}
