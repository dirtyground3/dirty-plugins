package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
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

// readBackup reads the stored section. A value of the wrong type keeps its default. Without a saved
// limit, the one of the last backup stays: DirtyTasks kept all before it recorded one, and nobody may
// lose those to a new default. undecided tells that there is no limit yet and no backup either.
func readBackup(conn *sql.Conn) (options backupOptions, undecided bool, err error) {
	raw, err := storedSection(conn, "backup")
	if err != nil {
		return options, false, err
	}
	var last struct {
		Success *struct {
			Keep int `json:"keep"`
		} `json:"success"`
	}
	if err := storage.Metadata(conn, backupNamespace, "status", &last); err != nil {
		return options, false, err
	}
	options = defaultBackup
	if last.Success != nil {
		options.Keep = last.Success.Keep
	}
	json.Unmarshal(raw, &options)
	options.Folder = strings.TrimSpace(options.Folder)
	options.Keep = max(0, min(backupKeepMax, options.Keep))
	return options, last.Success == nil && !given(raw), nil
}

func storedSection(conn *sql.Conn, key string) (json.RawMessage, error) {
	var raw json.RawMessage
	err := storage.Section(conn, PluginID, key, &raw)
	return raw, err
}

func decodeSection(raw []byte) (map[string]any, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var value any
	err := decodeJSON(raw, &value)
	section, _ := value.(map[string]any)
	return section, err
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
	raw, err := storedSection(conn, "execution")
	if err != nil {
		return executionConfig{}, err
	}
	value, err := decodeSection(raw)
	if err != nil {
		return executionConfig{}, err
	}
	return executionSettings(value, false)
}

// executionSettings reads the section, or the defaults when it was never saved;
// unknown triggers and incomplete schedules count as Manual. With validate, the panel's input must be complete instead.
func executionSettings(value map[string]any, validate bool) (executionConfig, error) {
	if value == nil && !validate {
		var err error
		if value, err = decodeSection([]byte(defaultExecutionJSON)); err != nil {
			return executionConfig{}, err
		}
	}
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
	execution, err := readExecution(conn)
	if err != nil || section == "execution" {
		return execution, err
	}
	switch section {
	case "encoding":
		raw, err := storedSection(conn, section)
		if err != nil {
			return nil, err
		}
		settings, err := decodeEncoding(raw)
		return settings.project(execution), err
	case "backup":
		options, _, err := readBackup(conn)
		return options, err
	}
	return nil, errors.New("Unknown task settings section")
}

func validateSection(section string, raw json.RawMessage) (any, error) {
	switch section {
	case "organization":
		return parseOrganization(raw)
	case "encoding":
		settings, err := decodeEncoding(raw)
		if err != nil {
			return nil, err
		}
		for _, rule := range settings.Rules {
			// Only execution stores triggers.
			delete(rule.raw, "trigger")
			delete(rule.raw, "mode")
		}
		return settings, settings.check()
	case "execution":
		value, err := decodeSection(raw)
		if err != nil {
			return nil, err
		}
		return executionSettings(value, true)
	}
	options := defaultBackup
	if err := decodeJSON(raw, &options); err != nil {
		return nil, errors.New("Check the backup settings")
	}
	options.Folder = strings.TrimSpace(options.Folder)
	if options.Folder != "" && !filepath.IsAbs(options.Folder) {
		return nil, errors.New("Enter a full backup folder path, or leave it empty for Stash's backup folder")
	}
	if options.Keep < 0 || options.Keep > backupKeepMax {
		return nil, fmt.Errorf("Keep between 0 and %d backups", backupKeepMax)
	}
	return options, nil
}

func taskSettings(conn *sql.Conn, mode string, args taskArgs) (any, error) {
	section := args.Section
	if !slices.Contains([]string{"organization", "encoding", "execution", "backup"}, section) {
		if mode == "saveTaskSettings" {
			return nil, errors.New("Invalid task settings")
		}
		return nil, errors.New("Unknown task settings section")
	}
	transaction := storage.Read
	var normalized any
	if mode == "saveTaskSettings" {
		if !given(args.Settings) {
			return nil, errors.New("Invalid task settings")
		}
		var err error
		normalized, err = validateSection(section, args.Settings)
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
			if args.ExpectedRevision == nil || *args.ExpectedRevision != result.Revision {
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

const guideClosed = "guideClosed"

// firstVisit tells whether to open the guide: DirtyTasks was never set up and nobody closed the guide.
func firstVisit(conn *sql.Conn) (bool, error) {
	var known bool
	err := conn.QueryRowContext(ctx(), `SELECT EXISTS(SELECT 1 FROM dirty_plugin_settings WHERE plugin_id=?)
 OR EXISTS(SELECT 1 FROM dirty_metadata WHERE namespace=? AND key=?)`, PluginID, settingsNamespace, guideClosed).Scan(&known)
	return !known, err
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
