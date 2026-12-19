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

func executionSettings(value map[string]any, validate bool) (map[string]any, error) {
	invalidMode := errors.New("Choose Manual, Scan, Identify, or a schedule")
	invalidSchedule := errors.New("Choose a time and at least one day for each schedule")
	encoding, encodingOK := value["encoding"].(map[string]any)
	configured, schedulesOK := value["schedules"].(map[string]any)
	if validate && !encodingOK {
		return nil, invalidMode
	}
	selected := make(map[string]string, len(actionKeys)+len(encoding))
	output := make(map[string]any, len(actionKeys)+2)
	readTrigger := func(key string, raw any) error {
		mode := trigger(raw)
		if validate && raw != mode {
			return invalidMode
		}
		selected[key] = mode
		return nil
	}
	for _, key := range actionKeys {
		raw, found := value[key]
		if !found {
			raw = "manual"
		}
		if err := readTrigger(key, raw); err != nil {
			return nil, err
		}
		output[key] = selected[key]
	}
	rules := make(map[string]string, len(encoding))
	for key, raw := range encoding {
		if err := readTrigger("encoding:"+key, raw); err != nil {
			return nil, err
		}
		rules[key] = selected["encoding:"+key]
	}
	if validate && !schedulesOK {
		return nil, invalidSchedule
	}
	schedules := make(map[string]Schedule, len(configured))
	for key, raw := range configured {
		if schedule, ok := scheduleSetting(raw); ok {
			schedules[key] = schedule
		} else if validate {
			return nil, invalidSchedule
		}
	}
	if validate {
		for key, mode := range selected {
			if _, found := schedules[key]; mode == "schedule" && !found {
				return nil, invalidSchedule
			}
		}
	}
	output["schedules"], output["encoding"] = schedules, rules
	return output, nil
}

type sectionSnapshot struct {
	Settings any   `json:"settings"`
	Revision int64 `json:"revision"`
}

func taskSettings(conn *sql.Conn, mode string, args map[string]any) (any, error) {
	section, _ := args["section"].(string)
	if section != "backup" && section != "execution" {
		if section == "organization" || section == "encoding" {
			return nil, fmt.Errorf("DirtyTasks %s settings are not implemented in Go yet", section)
		}
		if mode == "saveTaskSettings" {
			return nil, errors.New("Invalid task settings")
		}
		return nil, errors.New("Unknown task settings section")
	}
	var result sectionSnapshot
	if mode == "getTaskSettings" {
		err := storage.Read(conn, func() error {
			if err := storage.Metadata(conn, settingsNamespace, section, &result.Revision); err != nil {
				return err
			}
			value, err := readSection(conn, section)
			if err != nil {
				return err
			}
			if section == "backup" {
				result.Settings = backupSettings(value)
			} else {
				result.Settings, err = executionSettings(value, false)
			}
			return err
		})
		return result, err
	}
	value, ok := args["settings"].(map[string]any)
	if !ok {
		return nil, errors.New("Invalid task settings")
	}
	if section == "backup" {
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
		result.Settings = backupSettings(value)
	} else {
		settings, err := executionSettings(value, true)
		if err != nil {
			return nil, err
		}
		result.Settings = settings
	}
	err := storage.Write(conn, func() error {
		if err := storage.Metadata(conn, settingsNamespace, section, &result.Revision); err != nil {
			return err
		}
		number, _ := args["expectedRevision"].(json.Number)
		revision, err := number.Int64()
		if err != nil {
			// The Python comparison accepts an integral JSON float as well.
			n, err := number.Float64()
			if err != nil || n < 0 || n >= math.MaxInt64 || n != math.Trunc(n) {
				revision = -1
			} else {
				revision = int64(n)
			}
		}
		if revision != result.Revision {
			return errors.New("These task settings changed in another session. Reload saved settings and retry.")
		}
		if err := storage.PutSection(conn, PluginID, section, result.Settings); err != nil {
			return err
		}
		result.Revision++
		return storage.PutMetadata(conn, settingsNamespace, section, result.Revision)
	})
	return result, err
}
