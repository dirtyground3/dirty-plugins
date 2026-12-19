package tasks

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const (
	destinationKey = "_destination_rule"
	renameKey      = "_rename_rule"
)

// matchScenes keeps ordered candidates until a rule matches unconditionally for
// every file of a scene. Each scene gets the indexes of the rules it may use.
func matchScenes(connection map[string]any, scenes []map[string]any, rules []any, key string) error {
	unmatched := map[string]map[string]any{}
	for _, scene := range scenes {
		scene[key] = []int{}
		unmatched[pyStr(scene["id"])] = scene
	}
	for index, raw := range rules {
		rule := raw.(map[string]any)
		condition := rule["condition"].(map[string]any)
		seen := map[string]bool{}
		for page := 1; len(unmatched) > 0; page++ {
			ids := map[string]bool{}
			total := 0
			if !hasFilter(condition) {
				for id := range unmatched {
					ids[id] = true
				}
				total = len(ids)
			} else {
				find := map[string]any{}
				for k, v := range condition["find"].(map[string]any) {
					find[k] = v
				}
				find["page"], find["per_page"], find["sort"], find["direction"] = page, 500, "id", "ASC"
				var data struct {
					FindScenes struct {
						Count  int `json:"count"`
						Scenes []struct {
							ID string `json:"id"`
						} `json:"scenes"`
					} `json:"findScenes"`
				}
				err := call(connection, `query DirtyTasksRule($filter:FindFilterType, $scene:SceneFilterType) {
      findScenes(filter:$filter, scene_filter:$scene) { count scenes { id } }
    }`, map[string]any{"filter": find, "scene": condition["scene"]}, &data)
				if err != nil {
					return err
				}
				for _, row := range data.FindScenes.Scenes {
					ids[row.ID] = true
				}
				total = data.FindScenes.Count
			}
			overlap := false
			for id := range ids {
				overlap = overlap || seen[id]
			}
			if overlap || len(ids) == 0 && len(seen) < total {
				return settingsError("Scene filter results changed while planning. Refresh the preview.")
			}
			for id := range ids {
				seen[id] = true
				if scene, ok := unmatched[id]; ok {
					scene[key] = append(scene[key].([]int), index+1)
					if rule["requireVariables"] != true {
						delete(unmatched, id)
					}
				}
			}
			if len(seen) >= total {
				break
			}
		}
	}
	return nil
}

// matchedRule is the first candidate rule whose required variables are known for
// this file: file variables can make two files of a scene match different rules.
func matchedRule(settings, scene map[string]any, variables map[string]string, key string) int {
	rulesKey, templates := "moveRules", func(rule map[string]any) []string { return strs(rule["hierarchyLevels"]) }
	if key == renameKey {
		rulesKey, templates = "renameRules", func(rule map[string]any) []string { return []string{rule["pattern"].(string)} }
	}
	rules := settings[rulesKey].([]any)
	candidates, found := scene[key].([]int)
	if !found {
		if len(rules) == 1 && !hasFilter(rules[0].(map[string]any)["condition"].(map[string]any)) {
			candidates = []int{1}
		}
	}
	for _, index := range candidates {
		rule := rules[index-1].(map[string]any)
		if rule["requireVariables"] != true {
			return index
		}
		known := true
		for _, template := range templates(rule) {
			for _, match := range tokenPattern.FindAllStringSubmatch(template, -1) {
				if value, ok := variables[strings.ToLower(match[1])]; !ok || value == unknownValue {
					known = false
				}
			}
		}
		if known {
			return index
		}
	}
	return 0
}

func strs(value any) []string {
	var result []string
	for _, item := range value.([]any) {
		result = append(result, item.(string))
	}
	return result
}

// checkCapacity counts all incoming bytes per destination volume, never assuming
// that another move frees space.
func checkCapacity(operations []map[string]any) {
	type receiving struct {
		path   string
		volume uint64
		err    error
	}
	volumes := map[string]receiving{}
	receivingVolume := func(folder string) receiving {
		if found, ok := volumes[folder]; ok {
			return found
		}
		path := folder
		for {
			if _, err := os.Stat(path); err == nil || filepath.Dir(path) == path {
				break
			}
			path = filepath.Dir(path)
		}
		result := receiving{path: path}
		if info, err := os.Stat(path); err != nil || !info.IsDir() || !writable(path, path != folder) {
			result.err = os.ErrPermission
		} else {
			result.volume, _, result.err = fileIdentity(path)
		}
		volumes[folder] = result
		return result
	}
	incoming := map[uint64][]map[string]any{}
	paths := map[uint64]string{}
	var order []uint64
	for _, operation := range operations {
		if operation["cross_source"] != true || operation["status"] != "ready" {
			continue
		}
		target := receivingVolume(operation["destination_folder"].(string))
		if target.err != nil {
			block(operation, "The destination folder is unavailable or not writable.")
			continue
		}
		if fmt.Sprint(target.volume) != fmt.Sprint(operation["source_fingerprint"].([]any)[0]) {
			if _, known := incoming[target.volume]; !known {
				order = append(order, target.volume)
				paths[target.volume] = target.path
			}
			incoming[target.volume] = append(incoming[target.volume], operation)
		}
	}
	for _, volume := range order {
		var required uint64
		for _, operation := range incoming[volume] {
			required += numberValue(operation["source_fingerprint"].([]any)[2])
		}
		free, err := freeBackupSpace(paths[volume])
		if err == nil && free >= required {
			continue
		}
		reason := "Not enough free space for the incoming files on this volume."
		if err != nil {
			reason = "Could not check free space on the destination volume."
		}
		for _, operation := range incoming[volume] {
			block(operation, reason)
		}
	}
}

func block(operation map[string]any, warning string) {
	operation["status"] = "blocked"
	operation["warnings"] = append(operation["warnings"].([]string), warning)
}

func numberValue(value any) uint64 {
	var n uint64
	fmt.Sscan(pyStr(value), &n)
	return n
}

func isDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// targetError refuses folders outside the selected source or inside a nested one.
func targetError(root, folder string, roots []string, n normalizer) string {
	if !slices.Contains(roots, root) || !isDir(root) {
		return "The selected Stash video source is unavailable. Choose another destination."
	}
	if findSourceRoot(folder, roots, n) != root {
		return "The folder would leave the selected Stash source or enter a nested source."
	}
	return ""
}

// normalizeOverrides checks the per-file destination sources a preview may choose.
func normalizeOverrides(raw any) (map[string]any, error) {
	if raw == nil {
		return map[string]any{}, nil
	}
	values, ok := raw.(map[string]any)
	invalid := settingsError("Choose a Stash video source for each file override.")
	if !ok {
		return nil, invalid
	}
	result := map[string]any{}
	for key, root := range values {
		if key == "" {
			return nil, invalid
		}
		text, err := rootValue(root)
		if err != nil {
			return nil, err
		}
		if text == "" {
			return nil, invalid
		}
		result[key] = text
	}
	return result, nil
}
