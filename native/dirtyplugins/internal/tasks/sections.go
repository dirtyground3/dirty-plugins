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

var sections = []string{"organization", "encoding", "execution", "backup"}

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
// lose those to a new default. decided is the folder such a limit is for, or "*" for a saved one.
func readBackup(conn *sql.Conn) (options backupOptions, decided string, err error) {
	raw, err := storedSection(conn, "backup")
	if err != nil {
		return options, "", err
	}
	var last struct {
		Success *struct {
			Path string `json:"path"`
			Keep int    `json:"keep"`
		} `json:"success"`
	}
	if err := storage.Metadata(conn, backupNamespace, "status", &last); err != nil {
		return options, "", err
	}
	options = defaultBackup
	if last.Success != nil {
		options.Keep = last.Success.Keep
	}
	json.Unmarshal(raw, &options)
	options.Folder = strings.TrimSpace(options.Folder)
	options.Keep = max(0, min(backupKeepMax, options.Keep))
	switch {
	case limitChosen(raw):
		decided = "*"
	case last.Success != nil:
		decided = filepath.Dir(last.Success.Path)
	}
	return options, decided, nil
}

func limitChosen(raw json.RawMessage) bool {
	var stored struct {
		Keep *int `json:"keep"`
	}
	return json.Unmarshal(raw, &stored) == nil && stored.Keep != nil
}

// storedBackup keeps the folder, which DirtyPlugins sets, and the limit as they are when the page did not
// send them. Saving another choice must not turn the limit it showed into one that deletes earlier backups.
func storedBackup(conn *sql.Conn, options backupOptions, sent json.RawMessage) (any, error) {
	raw, err := storedSection(conn, "backup")
	if err != nil {
		return nil, err
	}
	shown, _, err := readBackup(conn)
	if err != nil {
		return nil, err
	}
	var page struct{ Folder *string }
	if json.Unmarshal(sent, &page); page.Folder == nil {
		options.Folder = shown.Folder
	}
	if !limitChosen(sent) {
		options.Keep = shown.Keep
	}
	if limitChosen(raw) || options.Keep != shown.Keep {
		return options, nil
	}
	data, err := json.Marshal(options)
	if err != nil {
		return nil, err
	}
	section, err := decodeSection(data)
	delete(section, "keep")
	return section, err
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

// executionConfig owns every automation choice: the trigger of each action and its schedule.
type executionConfig struct {
	Triggers  map[string]string // action key to run mode
	Schedules map[string]Schedule
}

// The stored and edited section keeps the action triggers at the top level.
func (e executionConfig) MarshalJSON() ([]byte, error) {
	out := make(map[string]any, len(e.Triggers)+1)
	for key, mode := range e.Triggers {
		out[key] = mode
	}
	out["schedules"] = e.Schedules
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
// The triggers and schedules that encoding rules once had are left out.
func executionSettings(value map[string]any, validate bool) (executionConfig, error) {
	if value == nil && !validate {
		var err error
		if value, err = decodeSection([]byte(defaultExecutionJSON)); err != nil {
			return executionConfig{}, err
		}
	}
	invalidMode := errors.New("Choose Manual, Scan, Identify, or a schedule")
	invalidSchedule := errors.New("Choose a time and at least one day for each schedule")
	configured, schedulesOK := value["schedules"].(map[string]any)
	if validate && !schedulesOK {
		return executionConfig{}, invalidSchedule
	}
	config := executionConfig{
		Triggers:  make(map[string]string, len(actionKeys)),
		Schedules: make(map[string]Schedule, len(configured)),
	}
	for _, key := range actionKeys {
		raw, found := value[key]
		if !found {
			raw = "manual"
		}
		mode := trigger(raw)
		if validate && raw != mode {
			return executionConfig{}, invalidMode
		}
		config.Triggers[key] = mode
		if raw, found := configured[key]; found {
			if schedule, ok := scheduleSetting(raw); ok {
				config.Schedules[key] = schedule
			} else if validate {
				return executionConfig{}, invalidSchedule
			}
		}
		if _, found := config.Schedules[key]; validate && mode == "schedule" && !found {
			return executionConfig{}, invalidSchedule
		}
	}
	return config, nil
}

type sectionSnapshot struct {
	Settings any   `json:"settings"`
	Revision int64 `json:"revision"`
}

// All DirtyTasks sections share one settings owner, with independent revisions.
func sectionView(conn *sql.Conn, section string) (any, error) {
	switch section {
	case "organization":
		return organizationEditorView(conn)
	case "execution":
		return readExecution(conn)
	case "encoding":
		raw, err := storedSection(conn, section)
		if err != nil {
			return nil, err
		}
		return decodeEncoding(raw)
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
	if !slices.Contains(sections, section) {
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
			if options, ok := normalized.(backupOptions); ok {
				var err error
				if normalized, err = storedBackup(conn, options, args.Settings); err != nil {
					return err
				}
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

// SetBackupFolder changes the folder of the backup settings and nothing else. Empty means Stash's own.
func SetBackupFolder(conn *sql.Conn, folder string) error {
	return storage.Write(conn, func() error {
		raw, err := storedSection(conn, "backup")
		if err != nil {
			return err
		}
		section, err := decodeSection(raw)
		if err != nil {
			return err
		}
		if section == nil {
			section = map[string]any{}
		}
		section["folder"] = strings.TrimSpace(folder)
		if _, err := validateSection("backup", mustJSON(section)); err != nil {
			return err
		}
		return storage.PutSection(conn, PluginID, "backup", section)
	})
}

// nextRevision refuses a save from a page that was open before this change.
func nextRevision(conn *sql.Conn, section string) error {
	var revision int64
	if err := storage.Metadata(conn, settingsNamespace, section, &revision); err != nil {
		return err
	}
	return storage.PutMetadata(conn, settingsNamespace, section, revision+1)
}

// ImportSettings replaces every section with those of a backup. They are read like the ones an earlier
// version left behind. File organization needs a new approval, since the files are not those of that time.
func ImportSettings(conn *sql.Conn, values map[string]any) error {
	if raw, found := values["organization"].(json.RawMessage); found {
		organization, err := decodeSection(raw)
		if err != nil {
			return err
		}
		delete(organization, "approvedStrategyHash")
		values["organization"] = organization
	}
	if _, err := storage.ReplaceInWrite(conn, PluginID, values, nil); err != nil {
		return err
	}
	for _, section := range sections {
		if _, err := sectionView(conn, section); err != nil {
			return err
		}
		if err := nextRevision(conn, section); err != nil {
			return err
		}
	}
	return nil
}

const guideClosed = "guideClosed"

// firstVisit tells whether to open the guide: DirtyTasks was never set up and nobody closed the guide.
// A backup section with only a folder comes from the General tab, not from DirtyTasks.
func firstVisit(conn *sql.Conn) (bool, error) {
	var known bool
	err := conn.QueryRowContext(ctx(), `SELECT EXISTS(SELECT 1 FROM dirty_plugin_settings WHERE plugin_id=?
 AND (setting_key<>'backup' OR json_remove(value_json,'$.folder')<>'{}'))
 OR EXISTS(SELECT 1 FROM dirty_metadata WHERE namespace=? AND key=?)`, PluginID, settingsNamespace, guideClosed).Scan(&known)
	return !known, err
}
