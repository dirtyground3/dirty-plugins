package tasks

import (
	"cmp"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"maps"
	"math/rand/v2"
	"path/filepath"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const reviewNamespace = "dirtyTidy.reviewedPlans"

// snapshotFields asks Stash only for what the strategy's templates use.
func (p *planner) snapshotFields() string {
	var templates []string
	for _, set := range []ruleSet{p.move, p.rename} {
		for _, rule := range set.rules {
			templates = append(templates, rule.templates()...)
		}
	}
	used := map[string]bool{}
	for _, template := range templates {
		for _, name := range templateVariableNames(template) {
			used[name] = true
		}
	}
	uses := func(names ...string) bool {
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
		if uses(item.names...) {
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
		if uses(item.names...) {
			file = append(file, item.fields)
		}
	}
	return strings.Join(append(scene, "files { "+strings.Join(file, " ")+" }"), " ")
}

// librarySnapshot reads the video sources and every scene, or only the given IDs,
// with the candidate rules each scene may use.
func (p *planner) librarySnapshot(connection *stash.Connection, only []int64) ([]organizationScene, error) {
	fields := p.snapshotFields()
	var roots []string
	var scenes []organizationScene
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
				Count  int                 `json:"count"`
				Scenes []organizationScene `json:"scenes"`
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
		err := call(connection, `query DirtyTasksScenes(`+declared+`) {
            configuration { general { stashes { path excludeVideo } } }
            findScenes(`+arguments+`) { count scenes { `+fields+` } }
          }`, variables, &data)
		if err != nil {
			return nil, err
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
	p.roots = roots
	if err := p.move.matchScenes(connection, scenes); err != nil {
		return nil, err
	}
	if err := p.rename.matchScenes(connection, scenes); err != nil {
		return nil, err
	}
	return scenes, nil
}

type planner struct {
	roots        []string
	move, rename ruleSet
	separator    string
	maxLength    int
	n            normalizer
	targets      map[[2]string]string
}

func newPlanner(settings organizationSettings, actions []string) *planner {
	return &planner{
		move:      compileRules(settings, "move", actions),
		rename:    compileRules(settings, "rename", actions),
		separator: settings.MultiValueSeparator,
		maxLength: settings.MaxFilenameLength,
		n:         normalizer{},
		targets:   map[[2]string]string{},
	}
}

func (p *planner) targetError(root, folder string) string {
	key := [2]string{root, folder}
	if value, ok := p.targets[key]; ok {
		return value
	}
	value := targetError(root, folder, p.roots, p.n)
	p.targets[key] = value
	return value
}

func (p *planner) buildOperation(scene organizationScene, file sceneFile, values map[string]string, override string) *fileOperation {
	sourcePath, sourceBasename := file.Path, file.basename()
	sourceRoot := findSourceRoot(sourcePath, p.roots, p.n)
	folder := filepath.Dir(sourcePath)
	sceneID, fileID := scene.ID, file.ID
	operation := &fileOperation{
		SceneID: sceneID, SceneTitle: cleanText(scene.Title), FileID: fileID,
		Source: sourceRoot, DestinationRoot: sourceRoot, SourcePath: sourcePath, SourceBasename: sourceBasename,
		DestinationFolder: folder, DestinationBasename: sourceBasename, DestinationPath: sourcePath,
		Actions: []string{}, Status: "ready", Warnings: []string{},
	}
	if sourcePath == "" || sourceRoot == "" {
		operation.block("The file is not inside a configured Stash source.")
		return operation
	}
	fingerprint, err := sourceFingerprint(sourcePath)
	if err != nil {
		operation.Status = "warning"
		operation.Warnings = append(operation.Warnings, "Skipped because the Stash file record points to a missing or inaccessible source file.")
		return operation
	}
	operation.Fingerprint = fingerprint
	variables := sceneVariables(file, sourceRoot, values)
	moveRule, renameRule := p.move.match(sceneID, variables), p.rename.match(sceneID, variables)
	destinationFolder, destinationRoot := folder, sourceRoot
	var missing, invalid, skipped []string
	if moveRule > 0 {
		rule := p.move.rules[moveRule-1]
		destinationRoot = cmp.Or(override, rule.root, sourceRoot)
		operation.DestinationRoot = destinationRoot
		operation.routing = &routing{CanRoute: true, DestinationRule: moveRule, CrossSource: destinationRoot != sourceRoot}
		rendered := renderFolder(destinationRoot, rule.levels, variables)
		if rendered.err != "" {
			operation.block(rendered.err)
			return operation
		}
		destinationFolder = rendered.value
		if err := p.targetError(destinationRoot, destinationFolder); err != "" {
			operation.DestinationFolder = destinationFolder
			operation.DestinationPath = filepath.Join(destinationFolder, sourceBasename)
			operation.block(err)
			return operation
		}
		missing, invalid = rendered.missing, rendered.invalid
	}
	destinationBasename := sourceBasename
	if renameRule > 0 {
		operation.RenameRule = renameRule
		pattern := p.rename.rules[renameRule-1].pattern
		length := p.maxLength
		rendered := renderFilename(sourceBasename, pattern, variables, length)
		operation.Warnings = append(operation.Warnings, rendered.warnings...)
		if rendered.err != "" {
			operation.block(rendered.err)
			return operation
		}
		destinationBasename = rendered.value
		if len(scene.Files) > 1 {
			variant := " - file-" + fileID
			ext := suffix(destinationBasename)
			stem := strings.TrimSuffix(destinationBasename, ext)
			if len([]rune(variant))+len([]rune(ext)) >= length {
				sum := sha256.Sum256([]byte(fileID))
				variant = "-" + hex.EncodeToString(sum[:])[:8]
			}
			limit := max(1, length-len([]rune(variant))-len([]rune(ext)))
			if !strings.HasSuffix(stem, variant) {
				destinationBasename = runes(stem, limit) + variant + ext
			}
		}
		invalid = append(invalid, rendered.invalid...)
		skipped = rendered.missing
	}
	operation.DestinationFolder = destinationFolder
	operation.DestinationBasename = destinationBasename
	operation.DestinationPath = filepath.Join(destinationFolder, destinationBasename)
	if len(invalid) > 0 {
		operation.block("Unknown variables: " + strings.Join(sortedKeys(set(invalid)), ", "))
	}
	if len(missing) > 0 {
		operation.Warnings = append(operation.Warnings, "Used Unknown for: "+strings.Join(sortedKeys(set(missing)), ", "))
	}
	if len(skipped) > 0 {
		operation.Warnings = append(operation.Warnings, "Skipped empty filename variables: "+strings.Join(sortedKeys(set(skipped)), ", "))
	}
	checked := validateDestination(sourcePath, destinationRoot, sourceBasename, destinationFolder, destinationBasename,
		operation.Status, p.n)
	operation.Status, operation.Actions = checked.status, checked.actions
	operation.Warnings = append(operation.Warnings, checked.warnings...)
	return operation
}

func set(values []string) map[string]bool {
	result := map[string]bool{}
	for _, value := range values {
		result[value] = true
	}
	return result
}

// buildPlan limits automation to its selected actions while retaining the
// complete strategy for approval checks.
func buildPlan(connection *stash.Connection, settings organizationSettings, only []int64, actions []string, overrides map[string]string) (*organizationPlan, error) {
	p := newPlanner(settings, actions)
	scenes, err := p.librarySnapshot(connection, only)
	if err != nil {
		return nil, err
	}
	if overrides == nil {
		overrides = map[string]string{}
	}
	operations := []*fileOperation{}
	for _, scene := range scenes {
		values := sceneTemplateVariables(scene, p.separator)
		for _, file := range scene.Files {
			operations = append(operations, p.buildOperation(scene, file, values, overrides[file.ID]))
		}
	}
	destinations := map[string][]*fileOperation{}
	for _, op := range operations {
		if op.Status == "ready" {
			key := p.n.path(op.DestinationPath)
			destinations[key] = append(destinations[key], op)
		}
	}
	for _, duplicates := range destinations {
		if len(duplicates) < 2 {
			continue
		}
		blocked := []blockedScene{}
		seen := map[string]bool{}
		for _, duplicate := range duplicates {
			id := duplicate.SceneID
			if id != "" && !seen[id] {
				seen[id] = true
				blocked = append(blocked, blockedScene{ID: id, Title: duplicate.SceneTitle})
			}
		}
		for _, operation := range duplicates {
			operation.block("Multiple files in this plan have the same destination.")
			operation.BlockedScenes = blocked
		}
	}
	checkCapacity(operations)
	var summary planSummary
	for _, op := range operations {
		switch op.Status {
		case "ready":
			summary.Ready++
			if op.crossesSources() {
				summary.CrossSource++
			}
		case "blocked":
			summary.Blocked++
			if op.BlockedScenes == nil {
				op.BlockedScenes = []blockedScene{}
				if op.SceneID != "" {
					op.BlockedScenes = append(op.BlockedScenes, blockedScene{ID: op.SceneID, Title: op.SceneTitle})
				}
			}
		case "warning":
			summary.Warnings++
		case "unchanged":
			summary.Unchanged++
		}
		for _, action := range op.Actions {
			switch action {
			case "move":
				summary.Moves++
			case "rename":
				summary.Renames++
			}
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
	return &organizationPlan{
		StrategyHash: digest, PlanDigest: planDigest, Roots: p.roots, Overrides: overrides,
		Settings: settings, Total: len(operations), Operations: operations, Summary: summary,
	}, nil
}

type operationKey struct{ fileID, source, destination string }

func (op *fileOperation) key() operationKey {
	return operationKey{op.FileID, normalizePath(op.SourcePath), normalizePath(op.DestinationPath)}
}

type reviewedOperation struct {
	FileID          string          `json:"file_id"`
	SourcePath      string          `json:"source_path"`
	DestinationPath string          `json:"destination_path"`
	Fingerprint     fileFingerprint `json:"source_fingerprint"`
}

func compareOperations(a, b reviewedOperation) int {
	return cmp.Or(strings.Compare(a.FileID, b.FileID), strings.Compare(a.SourcePath, b.SourcePath), strings.Compare(a.DestinationPath, b.DestinationPath))
}

func reviewedOperations(operations []*fileOperation) []reviewedOperation {
	result := []reviewedOperation{}
	for _, op := range operations {
		if op.Status == "ready" {
			key := op.key()
			result = append(result, reviewedOperation{key.fileID, key.source, key.destination, op.Fingerprint})
		}
	}
	slices.SortFunc(result, compareOperations)
	return result
}

// reviewedDigest identifies the exact ready operations and source files of a preview.
// Stored paths are already canonical and are never resolved again: a later link
// change must not reinterpret an earlier preview's authorization.
func reviewedDigest(strategy string, operations []reviewedOperation, overrides map[string]string) (string, error) {
	ready := slices.Clone(operations)
	slices.SortFunc(ready, func(a, b reviewedOperation) int {
		if c := compareOperations(a, b); c != 0 {
			return c
		}
		x, y := a.Fingerprint, b.Fingerprint
		return cmp.Or(cmp.Compare(x.Volume, y.Volume), compareNumbers(x.File.String(), y.File.String()), cmp.Compare(x.Size, y.Size), cmp.Compare(x.Modified, y.Modified))
	})
	rows := []any{}
	for _, op := range ready {
		rows = append(rows, []any{op.FileID, op.SourcePath, op.DestinationPath, op.Fingerprint.fields()})
	}
	identity := protocol.Ordered{{Key: "strategyHash", Value: strategy}, {Key: "operations", Value: rows}}
	if len(overrides) > 0 {
		keys := slices.Sorted(maps.Keys(overrides))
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
	Overrides    map[string]string   `json:"overrides,omitempty"`
}

// saveReviewedPlan keeps an immutable preview, also when another tab previews later.
func saveReviewedPlan(conn *sql.Conn, plan *organizationPlan) error {
	operations := reviewedOperations(plan.Operations)
	overrides := plan.Overrides
	digest, err := reviewedDigest(plan.StrategyHash, operations, overrides)
	if err != nil {
		return err
	}
	if digest != plan.PlanDigest {
		return settingsError("The preview changed before it could be recorded. Generate a new preview.")
	}
	payload := reviewedPlan{plan.StrategyHash, digest, operations, overrides}
	return storage.Write(conn, func() error {
		var current json.RawMessage
		if err := storage.Metadata(conn, reviewNamespace, digest, &current); err != nil {
			return err
		}
		if len(current) > 0 {
			var stored reviewedPlan
			if err := json.Unmarshal(current, &stored); err != nil ||
				stored.StrategyHash != payload.StrategyHash || stored.PlanDigest != payload.PlanDigest ||
				stored.Operations == nil || !slices.Equal(stored.Operations, payload.Operations) || !maps.Equal(stored.Overrides, payload.Overrides) {
				return settingsError("The recorded preview does not match its identity. Generate a new preview.")
			}
			return nil
		}
		return storage.PutMetadata(conn, reviewNamespace, digest, payload)
	})
}

// loadReviewedPlan returns only the operations and source identities of this exact preview.
func loadReviewedPlan(conn *sql.Conn, digest, strategy string) (map[operationKey]fileFingerprint, map[string]string, error) {
	if !hexDigest.MatchString(digest) {
		return nil, nil, nil
	}
	var raw json.RawMessage
	if err := storage.Read(conn, func() error { return storage.Metadata(conn, reviewNamespace, digest, &raw) }); err != nil || len(raw) == 0 {
		return nil, nil, err
	}
	var payload reviewedPlan
	if err := json.Unmarshal(raw, &payload); err != nil || payload.StrategyHash != strategy || payload.PlanDigest != digest || payload.Operations == nil {
		return nil, nil, nil
	}
	reviewed := make(map[operationKey]fileFingerprint, len(payload.Operations))
	for _, op := range payload.Operations {
		if op.FileID == "" || op.SourcePath == "" || op.DestinationPath == "" || op.Fingerprint.File == "" {
			return nil, nil, nil
		}
		reviewed[operationKey{op.FileID, op.SourcePath, op.DestinationPath}] = op.Fingerprint
	}
	overrides := payload.Overrides
	if err := validateOverrides(overrides); err != nil {
		return nil, nil, nil
	}
	if again, err := reviewedDigest(strategy, payload.Operations, overrides); err != nil || again != digest {
		return nil, nil, err
	}
	return reviewed, overrides, nil
}

// previewPlan builds the complete plan the settings panel filters and pages locally.
func previewPlan(conn *sql.Conn, connection *stash.Connection, settings organizationSettings, overrides any) (*organizationPlan, error) {
	destinations, err := normalizeOverrides(overrides)
	if err != nil {
		return nil, err
	}
	plan, err := buildPlan(connection, settings, nil, nil, destinations)
	if err != nil {
		return nil, err
	}
	return plan, saveReviewedPlan(conn, plan)
}

type ruleExample struct {
	SceneID         string `json:"scene_id"`
	SourcePath      string `json:"source_path"`
	DestinationPath string `json:"destination_path"`
}

type ruleResult struct {
	Count    int          `json:"count"`
	Example  *ruleExample `json:"example"`
	attempts int
}

// ruleSummary counts each rule's first matches from Stash metadata. Only example
// files need filesystem checks, at most five per rule.
func ruleSummary(connection *stash.Connection, settings organizationSettings, action string, seed any) (map[string]any, error) {
	if action != "move" && action != "rename" {
		return nil, settingsError("Choose folder or filename rules.")
	}
	// Try a strategy before enabling it.
	settings.MoveEnabled = settings.MoveEnabled || action == "move"
	settings.RenameEnabled = settings.RenameEnabled || action == "rename"
	p := newPlanner(settings, nil)
	scenes, err := p.librarySnapshot(connection, nil)
	if err != nil {
		return nil, err
	}
	set := p.move
	if action == "rename" {
		set = p.rename
	}
	rules := set.rules
	// A stable random order keeps the example comparable while editing a template.
	hash := fnv.New64a()
	hash.Write(mustJSON(seed))
	random := rand.New(rand.NewPCG(hash.Sum64(), 0))
	if seed == nil {
		random = rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	}
	random.Shuffle(len(scenes), func(i, j int) { scenes[i], scenes[j] = scenes[j], scenes[i] })
	results := make([]ruleResult, len(rules))
	separator := p.separator
	unmatched := 0
	for _, scene := range scenes {
		seen := map[int]bool{}
		sceneID := scene.ID
		candidates := set.candidates[sceneID]
		if len(candidates) == 0 {
			unmatched++
			continue
		}
		values := sceneTemplateVariables(scene, separator)
		for _, file := range scene.Files {
			index := candidates[0]
			if len(rules[index-1].required) > 0 {
				// Count from Stash metadata without resolving every path on a network drive.
				root := findSourceRootCase(file.Path, p.roots)
				index = set.match(sceneID, sceneVariables(file, root, values))
				if index == 0 {
					continue
				}
			}
			row := &results[index-1]
			if !seen[index] {
				row.Count++
				seen[index] = true
			}
			if row.Example != nil || row.attempts >= 5 {
				continue
			}
			row.attempts++
			op := p.buildOperation(scene, file, values, "")
			matched := op.RenameRule
			if action == "move" {
				if op.routing == nil {
					continue
				}
				matched = op.DestinationRule
			}
			if (op.Status == "ready" || op.Status == "unchanged") && matched == index {
				row.Example = &ruleExample{SceneID: op.SceneID, SourcePath: op.SourcePath, DestinationPath: op.DestinationPath}
			}
		}
		if len(seen) == 0 {
			unmatched++
		}
	}
	return map[string]any{"rules": results, "unmatched": unmatched, "total": len(scenes)}, nil
}

// findSourceRootCase matches source paths without accessing the filesystem.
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
