package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
)

//go:generate node ../../../../scripts/generate-settings.mjs --go

// PluginID is the installed ID of DirtyTasks, whose settings and jobs these are.
const PluginID = "dirtyTasks"

var actionKeys = []string{"move", "rename", "tags", "performers", "backup"}

var labels = map[string]string{"move": "Move into folders", "rename": "Rename files", "tags": "Update scene tags",
	"performers": "Update performer details", "backup": "Back up library data"}

// Schedule is a time ("HH:MM", Stash server time) on weekdays, 0 = Monday.
type Schedule struct {
	Days []int  `json:"days"`
	Time string `json:"time"`
}

// valid returns the normalized schedule, or false like Python's schedule_value.
func (s Schedule) valid() (Schedule, bool) {
	t := s.Time
	digits := len(t) == 5 && t[2] == ':'
	for _, i := range []int{0, 1, 3, 4} {
		digits = digits && t[i] >= '0' && t[i] <= '9'
	}
	if !digits || (t[0]-'0')*10+t[1]-'0' > 23 || t[3] > '5' {
		return Schedule{}, false
	}
	var days []int
	for _, day := range s.Days {
		if day >= 0 && day <= 6 && !slices.Contains(days, day) {
			days = append(days, day)
		}
	}
	slices.Sort(days)
	return Schedule{Days: days, Time: t}, len(days) > 0
}

// action is one thing DirtyTasks can run automatically: an action key or "encoding:<rule id>".
type action struct {
	key, label, trigger string
	schedule            *Schedule
}

// automatic lists the enabled actions with any trigger other than Manual, in a fixed order.
// Reads the three sections in one query; unknown or retired triggers count as Manual.
func automatic(conn *sql.Conn) ([]action, error) {
	rows, err := conn.QueryContext(context.Background(), `SELECT setting_key,value_json FROM dirty_plugin_settings
 WHERE plugin_id=? AND setting_key IN ('execution','organization','encoding')`, PluginID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var execution map[string]any
	var organization struct {
		MoveEnabled            *bool  `json:"moveEnabled"`
		RenameEnabled          bool   `json:"renameEnabled"`
		TagUpdateEnabled       bool   `json:"tagUpdateEnabled"`
		TaggerEndpoint         string `json:"taggerEndpoint"`
		PerformerUpdateEnabled bool   `json:"performerUpdateEnabled"`
		PerformerEndpoint      string `json:"performerEndpoint"`
	}
	var encoding struct {
		Rules []struct {
			ID      any    `json:"id"`
			Name    string `json:"name"`
			Enabled bool   `json:"enabled"`
		} `json:"rules"`
	}
	for rows.Next() {
		var key, raw string
		if err := rows.Scan(&key, &raw); err != nil {
			return nil, err
		}
		// Unmarshal skips values of the wrong type, as the Python normalizers ignore them.
		switch key {
		case "execution":
			execution, err = decodeSection([]byte(raw))
			if err != nil {
				return nil, err
			}
		case "organization":
			json.Unmarshal([]byte(raw), &organization)
		case "encoding":
			json.Unmarshal([]byte(raw), &encoding)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	enabled := map[string]bool{
		"move":       organization.MoveEnabled == nil || *organization.MoveEnabled,
		"rename":     organization.RenameEnabled,
		"tags":       organization.TagUpdateEnabled && organization.TaggerEndpoint != "",
		"performers": organization.PerformerUpdateEnabled && organization.PerformerEndpoint != "",
		"backup":     true,
	}
	schedules, _ := execution["schedules"].(map[string]any)
	encodingTriggers, _ := execution["encoding"].(map[string]any)
	var result []action
	add := func(key, label string, raw any) {
		mode := trigger(raw)
		if mode == "manual" {
			return
		}
		item := action{key: key, label: label, trigger: mode}
		if mode == "schedule" {
			schedule, ok := scheduleSetting(schedules[key])
			if !ok {
				return
			}
			item.schedule = &schedule
		}
		result = append(result, item)
	}
	for _, key := range actionKeys {
		if enabled[key] {
			add(key, labels[key], execution[key])
		}
	}
	for _, rule := range encoding.Rules {
		id := fmt.Sprint(rule.ID)
		label := rule.Name
		if label == "" {
			label = "Encoding rule"
		}
		if rule.Enabled && rule.ID != nil {
			add("encoding:"+id, label, encodingTriggers[id])
		}
	}
	return result, nil
}

func keys(actions []action) []string {
	result := make([]string, len(actions))
	for i, a := range actions {
		result[i] = a.key
	}
	return result
}
