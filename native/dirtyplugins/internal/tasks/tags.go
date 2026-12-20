package tasks

import (
	"database/sql"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const tagPageSize = 100

type fingerprint struct {
	Algorithm string `json:"algorithm"`
	Hash      string `json:"hash"`
}

type stashID struct {
	Endpoint string `json:"endpoint"`
	StashID  string `json:"stash_id"`
}

type tagScene struct {
	ID       string    `json:"id"`
	StashIDs []stashID `json:"stash_ids"`
	Tags     []struct {
		ID string `json:"id"`
	} `json:"tags"`
	Files []struct {
		Fingerprints []struct {
			Type  string `json:"type"`
			Value string `json:"value"`
		} `json:"fingerprints"`
	} `json:"files"`
}

const tagSceneFields = "id stash_ids { endpoint stash_id } tags { id } files { fingerprints { type value } }"

// scenePages yields every scene, or only the given IDs, in pages sorted by ID.
func scenePages(connection *stash.Connection, only []int64, each func([]tagScene, int) error) error {
	for page := 1; ; page++ {
		var data struct {
			FindScenes struct {
				Count  int        `json:"count"`
				Scenes []tagScene `json:"scenes"`
			} `json:"findScenes"`
		}
		filter := map[string]any{"page": page, "per_page": tagPageSize, "sort": "id", "direction": "ASC"}
		var err error
		if only == nil {
			err = call(connection, "query DirtyTasksTagScenes($filter:FindFilterType!) { findScenes(filter:$filter) { count scenes { "+
				tagSceneFields+" } } }", map[string]any{"filter": filter}, &data)
		} else {
			start := (page - 1) * tagPageSize
			if start >= len(only) {
				return nil
			}
			ids := make([]string, 0, tagPageSize)
			for _, id := range only[start:min(start+tagPageSize, len(only))] {
				ids = append(ids, fmt.Sprint(id))
			}
			filter["page"] = 1
			err = call(connection, "query DirtyTasksTagScenes($ids:[ID!],$filter:FindFilterType!) { findScenes(ids:$ids, filter:$filter) { count scenes { "+
				tagSceneFields+" } } }", map[string]any{"ids": ids, "filter": filter}, &data)
			data.FindScenes.Count = len(only)
		}
		if err != nil {
			return err
		}
		scenes := data.FindScenes.Scenes
		if len(scenes) == 0 && only == nil {
			return nil
		}
		if err := each(scenes, data.FindScenes.Count); err != nil {
			return err
		}
		if only == nil && page*tagPageSize >= data.FindScenes.Count {
			return nil
		}
	}
}

type sceneInputs struct {
	links        []string
	fingerprints []fingerprint
}

func inputsOf(scene tagScene, endpoint string) sceneInputs {
	links := []string{}
	for _, link := range scene.StashIDs {
		if link.Endpoint == endpoint && link.StashID != "" && !slices.Contains(links, link.StashID) {
			links = append(links, link.StashID)
		}
	}
	slices.Sort(links)
	prints := []fingerprint{}
	for _, file := range scene.Files {
		for _, fp := range file.Fingerprints {
			kind := strings.ToUpper(fp.Type)
			value := fingerprint{kind, fp.Value}
			if (kind == "MD5" || kind == "OSHASH" || kind == "PHASH") && fp.Value != "" && !slices.Contains(prints, value) {
				prints = append(prints, value)
			}
		}
	}
	slices.SortFunc(prints, func(a, b fingerprint) int {
		return strings.Compare(a.Algorithm+"\x00"+a.Hash, b.Algorithm+"\x00"+b.Hash)
	})
	return sceneInputs{links, prints}
}

// checkIdentity changes only when what a check depends on changes: moving files
// and unrelated metadata edits do not invalidate it. Merge keeps the identity
// checks had before Replace existed.
func checkIdentity(inputs sceneInputs, patterns []string, mode string) string {
	prints := inputs.fingerprints
	if len(inputs.links) > 0 {
		prints = []fingerprint{}
	}
	value := []any{inputs.links, prints, patterns}
	if mode != "merge" {
		value = append(value, mode)
	}
	return identity(value)
}

// fold is Python's name.strip().casefold(), from the generated table.
func fold(name string) string {
	var folded strings.Builder
	for _, r := range pyStrip(name) {
		if value, ok := casefolds[r]; ok {
			folded.WriteString(value)
		} else {
			folded.WriteRune(r)
		}
	}
	return folded.String()
}

// pyStrip is Python's str.strip(), whose whitespace also includes U+001C to U+001F.
func pyStrip(text string) string {
	return strings.TrimFunc(text, func(r rune) bool { return unicode.IsSpace(r) || r >= 0x1c && r <= 0x1f })
}

// localTags matches source IDs first, then names and aliases, without per-tag reads.
type localTags struct {
	connection          *stash.Connection
	endpoint            string
	ids, names, aliases map[string][]string
}

type localTag struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Aliases  []string  `json:"aliases"`
	StashIDs []stashID `json:"stash_ids"`
}

func loadLocalTags(connection *stash.Connection, endpoint string) (*localTags, error) {
	tags := &localTags{connection: connection, endpoint: endpoint}
	return tags, tags.reload()
}

func (l *localTags) reload() error {
	l.ids, l.names, l.aliases = map[string][]string{}, map[string][]string{}, map[string][]string{}
	for page, seen := 1, 0; ; page++ {
		var data struct {
			FindTags struct {
				Count int        `json:"count"`
				Tags  []localTag `json:"tags"`
			} `json:"findTags"`
		}
		err := call(l.connection, "query DirtyTasksLocalTags($filter:FindFilterType!) { findTags(filter:$filter) { count "+
			"tags { id name aliases stash_ids { endpoint stash_id } } } }",
			map[string]any{"filter": map[string]any{"page": page, "per_page": tagPageSize, "sort": "id", "direction": "ASC"}}, &data)
		if err != nil {
			return err
		}
		for _, tag := range data.FindTags.Tags {
			l.add(tag)
		}
		seen += len(data.FindTags.Tags)
		if len(data.FindTags.Tags) == 0 || seen >= data.FindTags.Count {
			return nil
		}
	}
}

func addID(index map[string][]string, key, id string) {
	if !slices.Contains(index[key], id) {
		index[key] = append(index[key], id)
	}
}

func (l *localTags) add(tag localTag) {
	addID(l.names, fold(tag.Name), tag.ID)
	for _, alias := range tag.Aliases {
		addID(l.aliases, fold(alias), tag.ID)
	}
	for _, link := range tag.StashIDs {
		if link.Endpoint == l.endpoint && link.StashID != "" {
			addID(l.ids, link.StashID, tag.ID)
		}
	}
}

type remoteTag struct{ id, name string }

func (l *localTags) matched(tag remoteTag) (string, error) {
	values := l.ids[tag.id]
	if len(values) == 0 {
		values = l.names[fold(tag.name)]
	}
	if len(values) == 0 {
		values = l.aliases[fold(tag.name)]
	}
	if len(values) > 1 {
		return "", sourceError("A source tag matches multiple local tags; resolve the duplicate mapping first.")
	}
	if len(values) == 0 {
		return "", nil
	}
	return values[0], nil
}

// resolve finds the local tag for a source tag, creating it when it is missing.
func (l *localTags) resolve(tag remoteTag) (string, error) {
	if existing, err := l.matched(tag); err != nil || existing != "" {
		return existing, err
	}
	created := localTag{Name: pyStrip(tag.name), StashIDs: []stashID{{l.endpoint, tag.id}}}
	var data struct {
		TagCreate struct {
			ID string `json:"id"`
		} `json:"tagCreate"`
	}
	err := call(l.connection, "mutation DirtyTasksCreateTag($input:TagCreateInput!) { tagCreate(input:$input) { id } }",
		map[string]any{"input": map[string]any{"name": created.Name, "stash_ids": created.StashIDs}}, &data)
	if err == nil && data.TagCreate.ID == "" {
		err = sourceError("Stash did not return the created tag ID.")
	}
	if err != nil {
		// Another task may have created the same name since the snapshot.
		if reloadErr := l.reload(); reloadErr != nil {
			return "", err
		}
		if existing, matchErr := l.matched(tag); matchErr != nil || existing != "" {
			return existing, matchErr
		}
		return "", err
	}
	created.ID = data.TagCreate.ID
	l.add(created)
	return created.ID, nil
}

// sceneTags is one scene's source answer: its tags, skip when nothing matches once, or an error.
type sceneTags struct {
	tags []remoteTag
	skip bool
	err  error
}

func fetchPage(source *tagSource, scenes []tagScene, inputs map[string]sceneInputs) map[string]sceneTags {
	var remoteIDs []string
	var unlinked []tagScene
	for _, scene := range scenes {
		for _, id := range inputs[scene.ID].links {
			if !slices.Contains(remoteIDs, id) {
				remoteIDs = append(remoteIDs, id)
			}
		}
		if len(inputs[scene.ID].links) == 0 && len(inputs[scene.ID].fingerprints) > 0 {
			unlinked = append(unlinked, scene)
		}
	}
	slices.Sort(remoteIDs)
	linked := source.byIDs(remoteIDs)
	prints := make([][]fingerprint, len(unlinked))
	for i, scene := range unlinked {
		prints[i] = inputs[scene.ID].fingerprints
	}
	byPrints := map[string]remoteMatch{}
	for i, match := range source.byFingerprints(prints) {
		byPrints[unlinked[i].ID] = match
	}
	results := map[string]sceneTags{}
	for _, scene := range scenes {
		var candidates []remoteMatch
		if links := inputs[scene.ID].links; len(links) > 0 {
			for _, id := range links {
				candidates = append(candidates, linked[id])
			}
		} else if match, ok := byPrints[scene.ID]; ok {
			candidates = []remoteMatch{match}
		} else {
			candidates = []remoteMatch{{scenes: []any{}, list: true}}
		}
		results[scene.ID] = sceneResult(candidates)
	}
	return results
}

func sceneResult(candidates []remoteMatch) sceneTags {
	for _, c := range candidates {
		if c.err != nil {
			return sceneTags{err: c.err}
		}
	}
	for _, c := range candidates {
		if !c.list {
			return sceneTags{err: sourceError("The tagger returned an invalid scene match.")}
		}
	}
	for _, c := range candidates {
		if len(c.scenes) != 1 {
			return sceneTags{skip: true} // Missing or ambiguous matches make no scene writes.
		}
	}
	var raw []any
	var err error
	for _, c := range candidates {
		value, _ := c.scenes[0].(map[string]any)
		list, ok := value["tags"].([]any)
		if value == nil || !ok {
			err = sourceError("The tagger returned an incomplete tag list.")
			break
		}
		raw = append(raw, list...)
	}
	tags := make([]remoteTag, 0, len(raw))
	for _, item := range raw {
		tag, _ := item.(map[string]any)
		name, isName := tag["name"].(string)
		if tag == nil || !truthy(tag["id"]) || !isName || pyStrip(name) == "" {
			return sceneTags{err: sourceError("The tagger returned an invalid tag.")}
		}
		tags = append(tags, remoteTag{pythonString(tag["id"]), name})
	}
	if err != nil {
		return sceneTags{err: err}
	}
	return sceneTags{tags: tags}
}

// truthy follows Python's truth test for a decoded JSON value.
func truthy(value any) bool {
	switch v := value.(type) {
	case nil:
		return false
	case bool:
		return v
	case string:
		return v != ""
	case interface{ Float64() (float64, error) }:
		f, _ := v.Float64()
		return f != 0
	case int:
		return v != 0
	case []any:
		return len(v) > 0
	case map[string]any:
		return len(v) > 0
	default:
		return true
	}
}

func exclusionPatterns(patterns []string, log io.Writer) []*regexp.Regexp {
	var compiled []*regexp.Regexp
	for _, pattern := range patterns {
		// Stash lowercases both patterns and names and matches them with Go's regexp, so
		// \w is ASCII and lookarounds are invalid here as they are in Stash. The Python
		// backend's re module differed from Stash on both.
		if expression, err := regexp.Compile(strings.ToLower(pattern)); err == nil {
			compiled = append(compiled, expression)
		} else {
			protocol.Log(log, 'e', "DirtyTasks ignored an invalid tag-exclusion pattern.")
		}
	}
	return compiled
}

// counters keep Python's key order for the finished log line.
type counters struct {
	keys   []string
	values map[string]int
}

func newCounters(keys ...string) *counters {
	c := &counters{keys: keys, values: map[string]int{}}
	for _, key := range keys {
		c.values[key] = 0
	}
	return c
}

func (c *counters) add(key string, n int) { c.values[key] += n }

func (c *counters) set(key string, n int) {
	if _, ok := c.values[key]; !ok {
		c.keys = append(c.keys, key)
	}
	c.values[key] = n
}

func (c *counters) String() string {
	parts := make([]string, len(c.keys))
	for i, key := range c.keys {
		parts[i] = fmt.Sprintf("%s=%d", key, c.values[key])
	}
	return strings.Join(parts, ", ")
}

func (c *counters) result() map[string]any {
	result := make(map[string]any, len(c.values))
	for key, value := range c.values {
		result[key] = value
	}
	return result
}

// updateSceneTags merges the source's tags into scenes through ADD, or replaces
// them through SET. After a Scan or Identify only the scenes it recorded are checked.
func updateSceneTags(conn *sql.Conn, connection *stash.Connection, endpoint, mode string, force bool, only []int64, log io.Writer) (map[string]any, error) {
	source, patterns, err := loadSource(connection, endpoint)
	if err != nil {
		return nil, err
	}
	exclusions := exclusionPatterns(patterns, log)
	checks, err := newCheckCache(conn, endpoint, "scene")
	if err != nil {
		return nil, err
	}
	var local *localTags
	result := newCounters("completed", "failed", "skipped", "unchanged", "cached", "tags_added", "tags_removed")
	processed := 0
	err = scenePages(connection, only, func(scenes []tagScene, total int) error {
		inputs := map[string]sceneInputs{}
		identities := map[string]string{}
		for _, scene := range scenes {
			inputs[scene.ID] = inputsOf(scene, endpoint)
			identities[scene.ID] = checkIdentity(inputs[scene.ID], patterns, mode)
		}
		fresh := map[string]bool{}
		if !force {
			var err error
			if fresh, err = checks.fresh(identities); err != nil {
				return err
			}
		}
		var pending []tagScene
		for _, scene := range scenes {
			if !fresh[scene.ID] {
				pending = append(pending, scene)
			}
		}
		fetched := fetchPage(source, pending, inputs)
		var successful []check
		for _, scene := range scenes {
			if fresh[scene.ID] {
				result.add("cached", 1)
			} else if err := updateScene(connection, endpoint, mode, scene, fetched[scene.ID], exclusions, &local, result); err != nil {
				result.add("failed", 1)
				protocol.Log(log, 'e', fmt.Sprintf("DirtyTasks could not update tags for scene %s: %v", scene.ID, err))
			} else {
				successful = append(successful, check{scene.ID, identities[scene.ID], seconds(now())})
			}
			processed++
			reportProgress(log, float64(processed)/float64(max(total, processed)))
		}
		// Cache writes share one transaction per fetched page, outside network I/O.
		return checks.save(successful)
	})
	if err != nil {
		return nil, err
	}
	result.set("requests", source.requests)
	reportProgress(log, 1)
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks tag %s finished: %s", mode, result))
	return result.result(), nil
}

func updateScene(connection *stash.Connection, endpoint, mode string, scene tagScene, fetched sceneTags,
	exclusions []*regexp.Regexp, local **localTags, result *counters) error {
	if fetched.err != nil {
		return fetched.err
	}
	if fetched.skip {
		result.add("skipped", 1)
		return nil
	}
	var tags []remoteTag
	for _, tag := range fetched.tags {
		if !slices.ContainsFunc(exclusions, func(pattern *regexp.Regexp) bool { return pattern.MatchString(strings.ToLower(tag.name)) }) {
			tags = append(tags, tag)
		}
	}
	if len(tags) > 0 && *local == nil {
		loaded, err := loadLocalTags(connection, endpoint)
		if err != nil {
			return err
		}
		*local = loaded
	}
	existing := map[string]bool{}
	for _, tag := range scene.Tags {
		existing[tag.ID] = true
	}
	wanted := map[string]bool{}
	for _, tag := range tags {
		id, err := (*local).resolve(tag)
		if err != nil {
			return err
		}
		wanted[id] = true
	}
	var additions, removals []string
	for id := range wanted {
		if !existing[id] {
			additions = append(additions, id)
		}
	}
	// Replace never clears a scene whose source has no tags.
	if mode == "replace" && len(wanted) > 0 {
		for id := range existing {
			if !wanted[id] {
				removals = append(removals, id)
			}
		}
	}
	if len(additions) == 0 && len(removals) == 0 {
		result.add("unchanged", 1)
		return nil
	}
	slices.Sort(additions)
	slices.Sort(removals)
	change := map[string]any{"ids": additions, "mode": "ADD"}
	if len(removals) > 0 {
		all := make([]string, 0, len(wanted))
		for id := range wanted {
			all = append(all, id)
		}
		slices.Sort(all)
		change = map[string]any{"ids": all, "mode": "SET"}
	}
	var data struct {
		BulkSceneUpdate []struct {
			ID string `json:"id"`
		} `json:"bulkSceneUpdate"`
	}
	if err := call(connection, "mutation DirtyTasksMergeTags($input:BulkSceneUpdateInput!) { bulkSceneUpdate(input:$input) { id } }",
		map[string]any{"input": map[string]any{"ids": []string{scene.ID}, "tag_ids": change}}, &data); err != nil {
		return err
	}
	if !slices.ContainsFunc(data.BulkSceneUpdate, func(item struct {
		ID string `json:"id"`
	}) bool {
		return item.ID == scene.ID
	}) {
		return sourceError("Stash did not confirm the scene tag update.")
	}
	result.add("completed", 1)
	result.add("tags_added", len(additions))
	result.add("tags_removed", len(removals))
	return nil
}
