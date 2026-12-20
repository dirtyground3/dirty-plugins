package tasks

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// Compile normalized settings once before visiting the library. Stash owns
// the filter syntax, so the filter objects pass through to GraphQL unchanged.
type organizationRule struct {
	condition     ruleCondition
	root, pattern string
	levels        []string
	required      []string
}

type ruleSet struct {
	rules      []organizationRule
	candidates map[string][]int // scene ID to one-based rule indexes
}

func compileRules(settings organizationSettings, action string, actions []string) ruleSet {
	var result ruleSet
	if actions != nil && !slices.Contains(actions, action) {
		return result
	}
	add := func(header ruleHeader, rule organizationRule) {
		rule.condition = header.Condition
		if header.RequireVariables {
			for _, template := range rule.templates() {
				for _, match := range tokenPattern.FindAllStringSubmatch(template, -1) {
					rule.required = append(rule.required, strings.ToLower(match[1]))
				}
			}
		}
		result.rules = append(result.rules, rule)
	}
	if action == "move" && settings.MoveEnabled {
		for _, rule := range settings.MoveRules {
			add(rule.ruleHeader, organizationRule{root: rule.DestinationRoot, levels: rule.HierarchyLevels})
		}
	}
	if action == "rename" && settings.RenameEnabled {
		for _, rule := range settings.RenameRules {
			add(rule.ruleHeader, organizationRule{pattern: rule.Pattern})
		}
	}
	return result
}

func (r organizationRule) templates() []string {
	if r.pattern != "" {
		return []string{r.pattern}
	}
	return r.levels
}

// matchScenes keeps ordered candidates until a rule matches unconditionally for
// every file of a scene. Each scene gets the indexes of the rules it may use.
func (set *ruleSet) matchScenes(connection *stash.Connection, scenes []organizationScene) error {
	if len(set.rules) == 0 {
		return nil
	}
	set.candidates = make(map[string][]int, len(scenes))
	unmatched := make(map[string]bool, len(scenes))
	for _, scene := range scenes {
		unmatched[scene.ID] = true
	}
	for index, rule := range set.rules {
		condition := rule.condition
		seen := map[string]bool{}
		for page := 1; len(unmatched) > 0; page++ {
			ids := map[string]bool{}
			total := 0
			if !condition.hasFilter() {
				for id := range unmatched {
					ids[id] = true
				}
				total = len(ids)
			} else {
				find := maps.Clone(condition.Find)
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
    }`, map[string]any{"filter": find, "scene": condition.Scene}, &data)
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
				if unmatched[id] {
					set.candidates[id] = append(set.candidates[id], index+1)
					if len(rule.required) == 0 {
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

// A multi-file scene may match a different rule for each file.
func (set ruleSet) match(sceneID string, variables map[string]string) int {
	for _, index := range set.candidates[sceneID] {
		missing := slices.ContainsFunc(set.rules[index-1].required, func(name string) bool {
			value, ok := variables[name]
			return !ok || value == unknownValue
		})
		if !missing {
			return index
		}
	}
	return 0
}

// checkCapacity counts all incoming bytes per destination volume, never assuming
// that another move frees space.
func checkCapacity(operations []*fileOperation) {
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
	incoming := map[uint64][]*fileOperation{}
	paths := map[uint64]string{}
	var order []uint64
	for _, operation := range operations {
		if !operation.crossesSources() || operation.Status != "ready" {
			continue
		}
		target := receivingVolume(operation.DestinationFolder)
		if target.err != nil {
			operation.block("The destination folder is unavailable or not writable.")
			continue
		}
		if target.volume != operation.Fingerprint.Volume {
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
			required += operation.Fingerprint.Size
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
			operation.block(reason)
		}
	}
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

// Destination overrides come from the panel or a saved preview.
func normalizeOverrides(raw any) (map[string]string, error) {
	if raw == nil {
		return nil, nil
	}
	values, ok := raw.(map[string]any)
	if !ok {
		return nil, settingsError("Choose a Stash video source for each file override.")
	}
	result := make(map[string]string, len(values))
	for key, root := range values {
		text, ok := root.(string)
		if !ok {
			return nil, settingsError("Choose a configured Stash video source.")
		}
		result[key] = text
	}
	return result, validateOverrides(result)
}

func validateOverrides(overrides map[string]string) error {
	for id, root := range overrides {
		if id == "" || root == "" {
			return settingsError("Choose a Stash video source for each file override.")
		}
		if err := checkRoot(root); err != nil {
			return err
		}
	}
	return nil
}
