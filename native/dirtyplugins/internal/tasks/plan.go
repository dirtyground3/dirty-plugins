package tasks

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const reviewNamespace = "dirtyTidy.reviewedPlans"

// snapshotFields asks Stash only for what the strategy's templates use.
func snapshotFields(settings map[string]any) string {
	var templates []string
	if settings["moveEnabled"] == true {
		for _, rule := range settings["moveRules"].([]any) {
			templates = append(templates, strs(rule.(map[string]any)["hierarchyLevels"])...)
		}
	}
	if settings["renameEnabled"] == true {
		for _, rule := range settings["renameRules"].([]any) {
			templates = append(templates, rule.(map[string]any)["pattern"].(string))
		}
	}
	used := map[string]bool{}
	for _, template := range templates {
		for _, name := range templateVariableNames(template) {
			used[name] = true
		}
	}
	any := func(names ...string) bool {
		return slices.ContainsFunc(names, func(name string) bool { return used[name] })
	}
	scene := []string{"id title"}
	for _, item := range []struct {
		names  []string
		fields string
	}{
		{[]string{"date", "year", "month", "day"}, "date"},
		{[]string{"rating", "grade", "rating_bucket"}, "rating100"},
		{[]string{"organized"}, "organized"},
		{[]string{"studio", "parent_studio"}, "studio { name parent_studio { name } }"},
		{[]string{"performers", "first_performer", "female_performers", "females_performers", "male_performers",
			"first_female_performer", "first_male_performer", "performer_count"}, "performers { name gender }"},
		{[]string{"tags", "first_tag"}, "tags { name }"},
		{[]string{"group", "group_position"}, "groups { scene_index group { name } }"},
	} {
		if any(item.names...) {
			scene = append(scene, item.fields)
		}
	}
	if used["stash_id"] {
		scene = append(scene, "stash_ids { stash_id }")
	}
	file := []string{"id path basename"}
	for _, item := range []struct {
		names  []string
		fields string
	}{{[]string{"duration", "duration_bucket"}, "duration"}, {[]string{"resolution", "height"}, "height"}, {[]string{"video_codec"}, "video_codec"}} {
		if any(item.names...) {
			file = append(file, item.fields)
		}
	}
	return strings.Join(append(scene, "files { "+strings.Join(file, " ")+" }"), " ")
}

// librarySnapshot reads the video sources and every scene, or only the given IDs,
// with the candidate rules each scene may use.
func librarySnapshot(connection map[string]any, settings map[string]any, only []int64) ([]string, []map[string]any, error) {
	fields := snapshotFields(settings)
	var roots []string
	var scenes []map[string]any
	for page := 1; ; page++ {
		var data struct {
			Configuration struct {
				General struct {
					Stashes []struct {
						Path         string `json:"path"`
						ExcludeVideo bool   `json:"excludeVideo"`
					} `json:"stashes"`
				} `json:"general"`
			} `json:"configuration"`
			FindScenes struct {
				Count  int              `json:"count"`
				Scenes []map[string]any `json:"scenes"`
			} `json:"findScenes"`
		}
		filter := map[string]any{"page": page, "per_page": tagPageSize, "sort": "id", "direction": "ASC"}
		variables := map[string]any{"filter": filter}
		arguments, declared := "filter: $filter", "$filter: FindFilterType"
		if only != nil {
			start := (page - 1) * tagPageSize
			if start >= len(only) {
				break
			}
			ids := []string{}
			for _, id := range only[start:min(start+tagPageSize, len(only))] {
				ids = append(ids, fmt.Sprint(id))
			}
			filter["page"] = 1
			variables["ids"] = ids
			arguments, declared = "ids: $ids, filter: $filter", "$ids: [ID!], $filter: FindFilterType"
		}
		err := callNumbers(connection, `query DirtyTasksScenes(`+declared+`) {
            configuration { general { stashes { path excludeVideo } } }
            findScenes(`+arguments+`) { count scenes { `+fields+` } }
          }`, variables, &data)
		if err != nil {
			return nil, nil, err
		}
		if roots == nil {
			roots = []string{}
			for _, stash := range data.Configuration.General.Stashes {
				if stash.Path != "" && !stash.ExcludeVideo {
					roots = append(roots, stash.Path)
				}
			}
		}
		batch := data.FindScenes.Scenes
		scenes = append(scenes, batch...)
		if only == nil && (len(batch) == 0 || len(scenes) >= data.FindScenes.Count) {
			break
		}
	}
	if settings["moveEnabled"] == true {
		if err := matchScenes(connection, scenes, settings["moveRules"].([]any), destinationKey); err != nil {
			return nil, nil, err
		}
	}
	if settings["renameEnabled"] == true {
		if err := matchScenes(connection, scenes, settings["renameRules"].([]any), renameKey); err != nil {
			return nil, nil, err
		}
	}
	return roots, scenes, nil
}

// sourceFingerprint identifies a regular source file without reading its contents:
// volume, file number, size and modification time, as the Python backend's os.stat.
func sourceFingerprint(path string) []any {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	volume, file, err := fileIdentity(path)
	if err != nil {
		return nil
	}
	return []any{json.Number(fmt.Sprint(volume)), json.Number(file),
		json.Number(fmt.Sprint(info.Size())), json.Number(fmt.Sprint(info.ModTime().UnixNano()))}
}

type planContext struct {
	roots     []string
	settings  map[string]any
	n         normalizer
	targets   map[[2]string]string
	overrides map[string]any
}

func (p *planContext) targetError(root, folder string) string {
	key := [2]string{root, folder}
	if value, ok := p.targets[key]; ok {
		return value
	}
	value := targetError(root, folder, p.roots, p.n)
	p.targets[key] = value
	return value
}

func buildOperation(p *planContext, scene, file map[string]any, values map[string]string, override string) map[string]any {
	sourcePath := pyStr(orEmpty(file["path"]))
	if !truthy(file["path"]) {
		sourcePath = ""
	}
	sourceBasename := pyStr(file["basename"])
	if !truthy(file["basename"]) {
		sourceBasename = baseName(sourcePath)
	}
	sourceRoot := findSourceRoot(sourcePath, p.roots, p.n)
	warnings := []string{}
	folder := filepath.Dir(sourcePath)
	if sourcePath == "" {
		folder = "."
	}
	operation := map[string]any{
		"scene_id": pyStr(orEmpty(scene["id"])), "scene_title": cleanText(scene["title"]),
		"file_id": pyStr(orEmpty(file["id"])), "source": sourceRoot, "destination_root": sourceRoot,
		"source_path": sourcePath, "source_basename": sourceBasename, "destination_folder": folder,
		"destination_basename": sourceBasename, "destination_path": sourcePath,
		"actions": []string{}, "status": "ready", "warnings": warnings,
	}
	if !truthy(scene["id"]) {
		operation["scene_id"] = ""
	}
	if !truthy(file["id"]) {
		operation["file_id"] = ""
	}
	fail := func(status, warning string) map[string]any {
		operation["status"] = status
		operation["warnings"] = append(operation["warnings"].([]string), warning)
		return operation
	}
	if sourcePath == "" || sourceRoot == "" {
		return fail("blocked", "The file is not inside a configured Stash source.")
	}
	fingerprint := sourceFingerprint(sourcePath)
	if fingerprint == nil {
		return fail("warning", "Skipped because the Stash file record points to a missing or inaccessible source file.")
	}
	operation["source_fingerprint"] = fingerprint
	settings := p.settings
	variables := sceneVariables(scene, file, sourceRoot, settings["multiValueSeparator"].(string), values)
	moveRule, renameRule := 0, 0
	if settings["moveEnabled"] == true {
		moveRule = matchedRule(settings, scene, variables, destinationKey)
	}
	if settings["renameEnabled"] == true {
		renameRule = matchedRule(settings, scene, variables, renameKey)
	}
	destinationFolder, destinationRoot := folder, sourceRoot
	var missing, invalid, skipped []string
	if moveRule > 0 {
		rule := settings["moveRules"].([]any)[moveRule-1].(map[string]any)
		destinationRoot = override
		if destinationRoot == "" {
			destinationRoot = rule["destinationRoot"].(string)
		}
		if destinationRoot == "" {
			destinationRoot = sourceRoot
		}
		operation["can_route"], operation["destination_root"] = true, destinationRoot
		operation["destination_rule"], operation["cross_source"] = moveRule, destinationRoot != sourceRoot
		rendered := renderFolder(destinationRoot, rule["hierarchyLevels"].([]any), variables)
		if rendered.err != "" {
			return fail("blocked", rendered.err)
		}
		destinationFolder = rendered.value
		if err := p.targetError(destinationRoot, destinationFolder); err != "" {
			operation["destination_folder"] = destinationFolder
			operation["destination_path"] = filepath.Join(destinationFolder, sourceBasename)
			return fail("blocked", err)
		}
		missing, invalid = rendered.missing, rendered.invalid
	}
	destinationBasename := sourceBasename
	if renameRule > 0 {
		operation["rename_rule"] = renameRule
		pattern := settings["renameRules"].([]any)[renameRule-1].(map[string]any)["pattern"].(string)
		length, _ := pyInt(settings["maxFilenameLength"])
		rendered := renderFilename(sourceBasename, pattern, variables, length)
		operation["warnings"] = append(operation["warnings"].([]string), rendered.warnings...)
		if rendered.err != "" {
			return fail("blocked", rendered.err)
		}
		destinationBasename = rendered.value
		if files, _ := scene["files"].([]any); len(files) > 1 {
			id := pyStr(file["id"])
			variant := " - file-" + id
			ext := suffix(destinationBasename)
			stem := strings.TrimSuffix(destinationBasename, ext)
			if int64(len([]rune(variant))+len([]rune(ext))) >= length {
				sum := sha256.Sum256([]byte(id))
				variant = "-" + hex.EncodeToString(sum[:])[:8]
			}
			limit := max(1, int(length)-len([]rune(variant))-len([]rune(ext)))
			if !strings.HasSuffix(stem, variant) {
				destinationBasename = runes(stem, limit) + variant + ext
			}
		}
		invalid = append(invalid, rendered.invalid...)
		skipped = rendered.missing
	}
	operation["destination_folder"] = destinationFolder
	operation["destination_basename"] = destinationBasename
	operation["destination_path"] = filepath.Join(destinationFolder, destinationBasename)
	if len(invalid) > 0 {
		fail("blocked", "Unknown variables: "+strings.Join(sortedKeys(set(invalid)), ", "))
	}
	if len(missing) > 0 {
		operation["warnings"] = append(operation["warnings"].([]string), "Used Unknown for: "+strings.Join(sortedKeys(set(missing)), ", "))
	}
	if len(skipped) > 0 {
		operation["warnings"] = append(operation["warnings"].([]string), "Skipped empty filename variables: "+strings.Join(sortedKeys(set(skipped)), ", "))
	}
	checked := validateDestination(sourcePath, destinationRoot, sourceBasename, destinationFolder, destinationBasename,
		operation["status"].(string), p.n)
	operation["status"], operation["actions"] = checked.status, checked.actions
	operation["warnings"] = append(operation["warnings"].([]string), checked.warnings...)
	return operation
}

func set(values []string) map[string]bool {
	result := map[string]bool{}
	for _, value := range values {
		result[value] = true
	}
	return result
}

// buildPlan plans every file of the scenes; actions limits automation to the move or rename it runs.
func buildPlan(roots []string, scenes []map[string]any, raw map[string]any, actions []string, rawOverrides any) (map[string]any, error) {
	settings, err := normalizeOrganization(raw)
	if err != nil {
		return nil, err
	}
	overrides, err := normalizeOverrides(rawOverrides)
	if err != nil {
		return nil, err
	}
	operating := map[string]any{}
	for key, value := range settings {
		operating[key] = value
	}
	if actions != nil {
		for _, action := range []string{"move", "rename"} {
			operating[action+"Enabled"] = settings[action+"Enabled"] == true && slices.Contains(actions, action)
		}
	}
	p := &planContext{roots: roots, settings: operating, n: normalizer{}, targets: map[[2]string]string{}, overrides: overrides}
	operations := []map[string]any{}
	for _, scene := range scenes {
		values := sceneTemplateVariables(scene, settings["multiValueSeparator"].(string))
		files, _ := scene["files"].([]any)
		for _, raw := range files {
			file, _ := raw.(map[string]any)
			override, _ := overrides[pyStr(orEmpty(file["id"]))].(string)
			operations = append(operations, buildOperation(p, scene, file, values, override))
		}
	}
	destinations := map[string][]map[string]any{}
	var order []string
	for _, operation := range operations {
		if operation["status"] == "ready" {
			key := p.n.path(operation["destination_path"].(string))
			if _, known := destinations[key]; !known {
				order = append(order, key)
			}
			destinations[key] = append(destinations[key], operation)
		}
	}
	for _, key := range order {
		duplicates := destinations[key]
		if len(duplicates) < 2 {
			continue
		}
		blocked := []map[string]any{}
		seen := map[string]bool{}
		for _, duplicate := range duplicates {
			id := duplicate["scene_id"].(string)
			if id != "" && !seen[id] {
				seen[id] = true
				blocked = append(blocked, map[string]any{"id": id, "title": duplicate["scene_title"]})
			}
		}
		for _, operation := range duplicates {
			block(operation, "Multiple files in this plan have the same destination.")
			operation["blocked_scenes"] = blocked
		}
	}
	checkCapacity(operations)
	counts, actionCounts := map[string]int{}, map[string]int{}
	crossSource := 0
	for _, operation := range operations {
		if operation["status"] == "blocked" && operation["blocked_scenes"] == nil {
			operation["blocked_scenes"] = []map[string]any{}
			if id := operation["scene_id"].(string); id != "" {
				operation["blocked_scenes"] = []map[string]any{{"id": id, "title": operation["scene_title"]}}
			}
		}
		counts[operation["status"].(string)]++
		for _, action := range operation["actions"].([]string) {
			actionCounts[action]++
		}
		if operation["cross_source"] == true && operation["status"] == "ready" {
			crossSource++
		}
	}
	digest, err := strategyHash(settings)
	if err != nil {
		return nil, err
	}
	planDigest, err := reviewedDigest(digest, reviewedOperations(operations), overrides)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"strategy_hash": digest, "plan_digest": planDigest, "roots": roots, "overrides": overrides,
		"settings": settings, "total": len(operations), "operations": operations,
		"summary": map[string]any{"ready": counts["ready"], "cross_source": crossSource, "warnings": counts["warning"],
			"unchanged": counts["unchanged"], "blocked": counts["blocked"], "moves": actionCounts["move"], "renames": actionCounts["rename"]},
	}, nil
}

type reviewedOperation struct {
	FileID          string `json:"file_id"`
	SourcePath      string `json:"source_path"`
	DestinationPath string `json:"destination_path"`
	Fingerprint     []any  `json:"source_fingerprint"`
}

func operationKey(operation map[string]any) [3]string {
	key := [3]string{pyStr(orEmpty(operation["file_id"])), "", ""}
	for i, field := range []string{"source_path", "destination_path"} {
		if path, _ := operation[field].(string); path != "" {
			key[i+1] = normalizePath(path)
		}
	}
	return key
}

func reviewedOperations(operations []map[string]any) []reviewedOperation {
	result := []reviewedOperation{}
	for _, operation := range operations {
		if operation["status"] == "ready" {
			key := operationKey(operation)
			result = append(result, reviewedOperation{key[0], key[1], key[2], operation["source_fingerprint"].([]any)})
		}
	}
	slices.SortFunc(result, func(a, b reviewedOperation) int {
		return slices.Compare([]string{a.FileID, a.SourcePath, a.DestinationPath}, []string{b.FileID, b.SourcePath, b.DestinationPath})
	})
	return result
}

// reviewedDigest identifies the exact ready operations and source files of a preview.
// Stored paths are already canonical and are never resolved again: a later link
// change must not reinterpret an earlier preview's authorization.
func reviewedDigest(strategy string, operations []reviewedOperation, overrides map[string]any) (string, error) {
	ready := slices.Clone(operations)
	slices.SortFunc(ready, func(a, b reviewedOperation) int {
		if c := slices.Compare([]string{a.FileID, a.SourcePath, a.DestinationPath}, []string{b.FileID, b.SourcePath, b.DestinationPath}); c != 0 {
			return c
		}
		return slices.CompareFunc(a.Fingerprint, b.Fingerprint, func(x, y any) int {
			return compareNumbers(pyStr(x), pyStr(y))
		})
	})
	rows := []any{}
	for _, op := range ready {
		rows = append(rows, []any{op.FileID, op.SourcePath, op.DestinationPath, op.Fingerprint})
	}
	identity := protocol.Ordered{{Key: "strategyHash", Value: strategy}, {Key: "operations", Value: rows}}
	if len(overrides) > 0 {
		keys := make([]string, 0, len(overrides))
		for key := range overrides {
			keys = append(keys, key)
		}
		slices.Sort(keys)
		pairs := []any{}
		for _, key := range keys {
			pairs = append(pairs, []any{key, overrides[key]})
		}
		identity = append(identity, protocol.KV{Key: "overrides", Value: pairs})
	}
	encoded, err := protocol.Dumps(identity, false, false)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:]), nil
}

func compareNumbers(a, b string) int {
	if len(a) != len(b) {
		return len(a) - len(b)
	}
	return strings.Compare(a, b)
}

type reviewedPlan struct {
	StrategyHash string              `json:"strategyHash"`
	PlanDigest   string              `json:"planDigest"`
	Operations   []reviewedOperation `json:"operations"`
	Overrides    map[string]any      `json:"overrides,omitempty"`
}

// saveReviewedPlan keeps an immutable preview, also when another tab previews later.
func saveReviewedPlan(conn *sql.Conn, plan map[string]any) error {
	operations := reviewedOperations(plan["operations"].([]map[string]any))
	overrides := plan["overrides"].(map[string]any)
	digest, err := reviewedDigest(plan["strategy_hash"].(string), operations, overrides)
	if err != nil {
		return err
	}
	if digest != plan["plan_digest"] {
		return settingsError("The preview changed before it could be recorded. Generate a new preview.")
	}
	payload := reviewedPlan{plan["strategy_hash"].(string), digest, operations, overrides}
	if len(overrides) == 0 {
		payload.Overrides = nil
	}
	return storage.Write(conn, func() error {
		var current json.RawMessage
		if err := storage.Metadata(conn, reviewNamespace, digest, &current); err != nil {
			return err
		}
		if len(current) > 0 {
			stored, _ := decodeSection(current)
			wanted, _ := decodeSection(mustJSON(payload))
			if string(mustJSON(stored)) != string(mustJSON(wanted)) {
				return settingsError("The recorded preview does not match its identity. Generate a new preview.")
			}
			return nil
		}
		return storage.PutMetadata(conn, reviewNamespace, digest, payload)
	})
}

// loadReviewedPlan returns only the operations and source identities of this exact preview.
func loadReviewedPlan(conn *sql.Conn, digest, strategy string) (map[[3]string][]any, map[string]any, error) {
	if !hexDigest.MatchString(digest) {
		return nil, nil, nil
	}
	var raw json.RawMessage
	if err := storage.Read(conn, func() error { return storage.Metadata(conn, reviewNamespace, digest, &raw) }); err != nil || len(raw) == 0 {
		return nil, nil, err
	}
	payload, err := decodeSection(raw)
	if err != nil || payload == nil || payload["strategyHash"] != strategy || payload["planDigest"] != digest {
		return nil, nil, nil
	}
	list, ok := payload["operations"].([]any)
	if !ok {
		return nil, nil, nil
	}
	var operations []reviewedOperation
	for _, item := range list {
		op, _ := item.(map[string]any)
		var fields [3]string
		for i, key := range []string{"file_id", "source_path", "destination_path"} {
			text, ok := op[key].(string)
			if !ok || text == "" {
				return nil, nil, nil
			}
			fields[i] = text
		}
		fingerprint, ok := op["source_fingerprint"].([]any)
		if !ok || len(fingerprint) != 4 {
			return nil, nil, nil
		}
		for _, value := range fingerprint {
			if number, ok := value.(json.Number); !ok || strings.ContainsAny(number.String(), ".eE") {
				return nil, nil, nil
			}
		}
		operations = append(operations, reviewedOperation{fields[0], fields[1], fields[2], fingerprint})
	}
	overrides, err := normalizeOverrides(payload["overrides"])
	if err != nil {
		return nil, nil, nil
	}
	if again, err := reviewedDigest(strategy, operations, overrides); err != nil || again != digest {
		return nil, nil, err
	}
	reviewed := map[[3]string][]any{}
	for _, op := range operations {
		reviewed[[3]string{op.FileID, op.SourcePath, op.DestinationPath}] = op.Fingerprint
	}
	return reviewed, overrides, nil
}

// previewPlan builds the complete plan the settings panel filters and pages locally.
func previewPlan(conn *sql.Conn, connection map[string]any, raw map[string]any, overrides any) (map[string]any, error) {
	settings, err := normalizeOrganization(raw)
	if err != nil {
		return nil, err
	}
	roots, scenes, err := librarySnapshot(connection, settings, nil)
	if err != nil {
		return nil, err
	}
	plan, err := buildPlan(roots, scenes, raw, nil, overrides)
	if err != nil {
		return nil, err
	}
	return plan, saveReviewedPlan(conn, plan)
}

// ruleSummary counts each rule's first matches from Stash metadata. Only example
// files need filesystem checks, at most five per rule.
func ruleSummary(connection map[string]any, raw map[string]any, action string, seed any) (map[string]any, error) {
	if action != "move" && action != "rename" {
		return nil, settingsError("Choose folder or filename rules.")
	}
	settings, err := normalizeOrganization(raw)
	if err != nil {
		return nil, err
	}
	settings[action+"Enabled"] = true // Try a strategy before enabling it.
	rules := settings[action+"Rules"].([]any)
	key, field := destinationKey, "destination_rule"
	if action == "rename" {
		key, field = renameKey, "rename_rule"
	}
	roots, scenes, err := librarySnapshot(connection, settings, nil)
	if err != nil {
		return nil, err
	}
	// A stable random order keeps the example comparable while editing a template.
	hash := fnv.New64a()
	hash.Write(mustJSON(seed))
	random := rand.New(rand.NewPCG(hash.Sum64(), 0))
	if seed == nil {
		random = rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	}
	random.Shuffle(len(scenes), func(i, j int) { scenes[i], scenes[j] = scenes[j], scenes[i] })
	results := make([]map[string]any, len(rules))
	attempts := make([]int, len(rules))
	for i := range rules {
		results[i] = map[string]any{"count": 0, "example": nil}
		attempts[i] = 5
	}
	p := &planContext{roots: roots, settings: settings, n: normalizer{}, targets: map[[2]string]string{}}
	separator := settings["multiValueSeparator"].(string)
	unmatched := 0
	for _, scene := range scenes {
		seen := map[int]bool{}
		candidates := scene[key].([]int)
		files, _ := scene["files"].([]any)
		if len(candidates) == 0 {
			unmatched++
			continue
		}
		values := sceneTemplateVariables(scene, separator)
		for _, rawFile := range files {
			file, _ := rawFile.(map[string]any)
			index := candidates[0]
			if rules[index-1].(map[string]any)["requireVariables"] == true {
				// Count from Stash metadata without resolving every path on a network drive.
				root := findSourceRootCase(pyStr(orEmpty(file["path"])), roots)
				index = matchedRule(settings, scene, sceneVariables(scene, file, root, separator, values), key)
				if index == 0 {
					continue
				}
			}
			row := results[index-1]
			if !seen[index] {
				row["count"] = row["count"].(int) + 1
				seen[index] = true
			}
			if row["example"] != nil || attempts[index-1] == 0 {
				continue
			}
			attempts[index-1]--
			op := buildOperation(p, scene, file, nil, "")
			if (op["status"] == "ready" || op["status"] == "unchanged") && op[field] == index {
				row["example"] = map[string]any{"scene_id": op["scene_id"], "source_path": op["source_path"], "destination_path": op["destination_path"]}
			}
		}
		if len(seen) == 0 {
			unmatched++
		}
	}
	return map[string]any{"rules": results, "unmatched": unmatched, "total": len(scenes)}, nil
}

// findSourceRootCase matches roots by text only, with Windows case rules, as the
// Python backend's rule summary did with os.path.normcase.
func findSourceRootCase(path string, roots []string) string {
	fold := func(value string) string {
		value = filepath.Clean(value)
		if filepath.Separator == '\\' {
			return strings.ToLower(value)
		}
		return value
	}
	best := ""
	for _, root := range roots {
		inner, outer := fold(path), fold(root)
		rel, err := filepath.Rel(outer, inner)
		if root != "" && err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && (best == "" || len(outer) > len(fold(best))) {
			best = root
		}
	}
	return best
}
