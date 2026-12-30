package tasks

import (
	"cmp"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash/fnv"
	"math/rand/v2"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	reviewNamespace = "dirtyTidy.reviewedPlans"
	// Every file lists the scenes it collides with, so a long list would make large previews.
	listedCollisions = 5
)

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
	var err error
	if p.roots, err = videoSources(connection); err != nil {
		return nil, err
	}
	var scenes []organizationScene
	if err := eachScenePage(connection, only, p.snapshotFields(), func(batch []organizationScene, _ int) error {
		scenes = append(scenes, batch...)
		return nil
	}); err != nil {
		return nil, err
	}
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

func (p *planner) buildOperation(scene organizationScene, file sceneFile, values map[string]string) *fileOperation {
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
	primary := fileID == scene.Files[0].ID // Stash lists the primary file first
	if moveRule > 0 && (primary || !p.move.rules[moveRule-1].primaryOnly) {
		rule := p.move.rules[moveRule-1]
		destinationRoot = cmp.Or(rule.root, sourceRoot)
		operation.DestinationRoot = destinationRoot
		operation.routing = &routing{DestinationRule: moveRule, CrossSource: destinationRoot != sourceRoot}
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
	if renameRule > 0 && (primary || !p.rename.rules[renameRule-1].primaryOnly) {
		operation.RenameRule = renameRule
		rule := p.rename.rules[renameRule-1]
		limit := filenameLimit(runtime.GOOS, p.maxLength, destinationFolder)
		rendered := renderFilename(sourceBasename, rule.pattern, variables, limit)
		operation.Warnings = append(operation.Warnings, rendered.warnings...)
		if rendered.err != "" {
			operation.block(rendered.err)
			return operation
		}
		destinationBasename = rendered.value
		if len(scene.Files) > 1 && !rule.primaryOnly && !rendered.kept {
			variant := " - file-" + fileID
			ext := suffix(destinationBasename)
			stem := strings.TrimSuffix(destinationBasename, ext)
			if limit.fit(stem, variant+ext) == "" {
				sum := sha256.Sum256([]byte(fileID))
				variant = "-" + hex.EncodeToString(sum[:])[:8]
			}
			if !strings.HasSuffix(stem, variant) {
				destinationBasename = limit.fit(stem, variant+ext) + variant + ext
			}
		}
		invalid = union(invalid, rendered.invalid)
		skipped = rendered.missing
	}
	operation.DestinationFolder = destinationFolder
	operation.DestinationBasename = destinationBasename
	operation.DestinationPath = filepath.Join(destinationFolder, destinationBasename)
	if len(invalid) > 0 {
		operation.block("Unknown variables: " + strings.Join(invalid, ", "))
	}
	if len(missing) > 0 {
		operation.Warnings = append(operation.Warnings, "Used Unknown for: "+strings.Join(missing, ", "))
	}
	if len(skipped) > 0 {
		operation.Warnings = append(operation.Warnings, "Skipped empty filename variables: "+strings.Join(skipped, ", "))
	}
	checked := validateDestination(sourcePath, destinationRoot, sourceBasename, destinationFolder, destinationBasename,
		operation.Status, p.n)
	operation.Status, operation.Actions = checked.status, checked.actions
	operation.Warnings = append(operation.Warnings, checked.warnings...)
	return operation
}

// buildPlan limits automation to its selected actions while retaining the
// complete strategy for approval checks.
func buildPlan(connection *stash.Connection, settings organizationSettings, only []int64, actions []string) (*organizationPlan, error) {
	p := newPlanner(settings, actions)
	scenes, err := p.librarySnapshot(connection, only)
	if err != nil {
		return nil, err
	}
	operations := []*fileOperation{}
	for _, scene := range scenes {
		values := sceneTemplateVariables(scene, p.separator)
		for _, file := range scene.Files {
			operations = append(operations, p.buildOperation(scene, file, values))
		}
	}
	shared, err := sharedFiles(connection)
	if err != nil {
		return nil, err
	}
	destinations := map[string][]*fileOperation{}
	for _, op := range operations {
		if op.Status == "ready" && shared[op.FileID] {
			op.block("This file belongs to more than one scene.") // each would move it to its own place
		}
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
		total := 0
		if len(blocked) > listedCollisions {
			blocked, total = blocked[:listedCollisions], len(blocked)
		}
		for _, operation := range duplicates {
			operation.block("Multiple files in this plan have the same destination.")
			operation.BlockedScenes, operation.BlockedTotal = blocked, total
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
	return &organizationPlan{StrategyHash: digest, Settings: settings, Total: len(operations), Operations: operations, Summary: summary}, nil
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
func reviewedDigest(strategy string, operations []reviewedOperation) (string, error) {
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
	identity := struct {
		StrategyHash string `json:"strategyHash"`
		Operations   []any  `json:"operations"`
	}{StrategyHash: strategy, Operations: rows}
	encoded, err := protocol.JSON(identity, false)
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
}

// saveReviewedPlan names a preview by its digest and keeps it until it has been used or a newer one replaces it.
func saveReviewedPlan(conn *sql.Conn, connection *stash.Connection, plan *organizationPlan) error {
	operations := reviewedOperations(plan.Operations)
	digest, err := reviewedDigest(plan.StrategyHash, operations)
	if err != nil {
		return err
	}
	plan.PlanDigest = digest
	payload := reviewedPlan{plan.StrategyHash, digest, operations}
	confirmed, err := taskActive(connection, organizationPrefix)
	if err != nil {
		return err
	}
	return storage.Write(conn, func() error {
		if !confirmed { // a confirmed run may still need an earlier one
			if _, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key<>?", reviewNamespace, digest); err != nil {
				return err
			}
		}
		var current json.RawMessage
		if err := storage.Metadata(conn, reviewNamespace, digest, &current); err != nil {
			return err
		}
		if len(current) > 0 {
			var stored reviewedPlan
			if err := json.Unmarshal(current, &stored); err != nil ||
				stored.StrategyHash != payload.StrategyHash || stored.PlanDigest != payload.PlanDigest ||
				stored.Operations == nil || !slices.Equal(stored.Operations, payload.Operations) {
				return errors.New("The recorded preview does not match its identity. Press Run… again.")
			}
			return nil
		}
		return storage.PutMetadata(conn, reviewNamespace, digest, payload)
	})
}

// forgetReviewedPlan deletes a preview that has run, unless it was confirmed again and that run still waits.
func forgetReviewedPlan(conn *sql.Conn, connection *stash.Connection, digest string) error {
	jobs, err := jobQueue(connection)
	if err != nil || slices.ContainsFunc(jobs, func(j stashJob) bool {
		return j.Status == "READY" && strings.Contains(j.Description, organizationPrefix)
	}) {
		return err
	}
	return storage.Write(conn, func() error {
		_, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key=?", reviewNamespace, digest)
		return err
	})
}

// loadReviewedPlan returns only the operations and source identities of this exact preview.
func loadReviewedPlan(conn *sql.Conn, digest, strategy string) (map[operationKey]fileFingerprint, error) {
	if !hexDigest.MatchString(digest) {
		return nil, nil
	}
	var raw json.RawMessage
	if err := storage.Read(conn, func() error { return storage.Metadata(conn, reviewNamespace, digest, &raw) }); err != nil || len(raw) == 0 {
		return nil, err
	}
	var payload reviewedPlan
	if err := json.Unmarshal(raw, &payload); err != nil || payload.StrategyHash != strategy || payload.PlanDigest != digest || payload.Operations == nil {
		return nil, nil
	}
	reviewed := make(map[operationKey]fileFingerprint, len(payload.Operations))
	for _, op := range payload.Operations {
		if op.FileID == "" || op.SourcePath == "" || op.DestinationPath == "" || op.Fingerprint.File == "" {
			return nil, nil
		}
		reviewed[operationKey{op.FileID, op.SourcePath, op.DestinationPath}] = op.Fingerprint
	}
	if again, err := reviewedDigest(strategy, payload.Operations); err != nil || again != digest {
		return nil, err
	}
	return reviewed, nil
}

// previewPlan builds the complete plan the settings panel filters and pages locally.
func previewPlan(conn *sql.Conn, connection *stash.Connection, settings organizationSettings) (*organizationPlan, error) {
	plan, err := buildPlan(connection, settings, nil, nil)
	if err != nil {
		return nil, err
	}
	return plan, saveReviewedPlan(conn, connection, plan)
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
func ruleSummary(connection *stash.Connection, settings organizationSettings, action string, seed *int64) (map[string]any, error) {
	if action != "move" && action != "rename" {
		return nil, errors.New("Choose folder or filename rules.")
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
			op := p.buildOperation(scene, file, values)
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
