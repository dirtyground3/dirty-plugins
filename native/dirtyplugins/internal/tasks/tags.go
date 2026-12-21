package tasks

import (
	"io"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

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

// fold compares tag names without case or surrounding space.
func fold(name string) string { return casefold(pyStrip(name)) }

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
	return eachPage(func(filter map[string]any) (int, int, error) {
		var data struct {
			FindTags struct {
				Count int        `json:"count"`
				Tags  []localTag `json:"tags"`
			} `json:"findTags"`
		}
		err := call(l.connection, "query DirtyTasksLocalTags($filter:FindFilterType!) { findTags(filter:$filter) { count "+
			"tags { id name aliases stash_ids { endpoint stash_id } } } }", map[string]any{"filter": filter}, &data)
		for _, tag := range data.FindTags.Tags {
			l.add(tag)
		}
		return len(data.FindTags.Tags), data.FindTags.Count, err
	})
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

func (l *localTags) matched(tag stashBoxTag) (string, error) {
	values := l.ids[tag.ID]
	if len(values) == 0 {
		values = l.names[fold(tag.Name)]
	}
	if len(values) == 0 {
		values = l.aliases[fold(tag.Name)]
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
func (l *localTags) resolve(tag stashBoxTag) (string, error) {
	if existing, err := l.matched(tag); err != nil || existing != "" {
		return existing, err
	}
	created := localTag{Name: pyStrip(tag.Name), StashIDs: []stashID{{l.endpoint, tag.ID}}}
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
	tags []stashBoxTag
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
			candidates = []remoteMatch{{scenes: []stashBoxScene{}}}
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
		if len(c.scenes) != 1 {
			return sceneTags{skip: true} // Missing or ambiguous matches make no scene writes.
		}
	}
	tags := []stashBoxTag{}
	for _, c := range candidates {
		if c.scenes[0].Tags == nil {
			return sceneTags{err: sourceError("The tagger returned an incomplete tag list.")}
		}
		for _, tag := range *c.scenes[0].Tags {
			if tag.ID == "" || pyStrip(tag.Name) == "" {
				return sceneTags{err: sourceError("The tagger returned an invalid tag.")}
			}
			tags = append(tags, tag)
		}
	}
	return sceneTags{tags: tags}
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

// updateTags merges the source's tags into scenes through ADD, or replaces them
// through SET. After a Scan or Identify only the scenes it recorded are checked.
func (u *sourceUpdate) updateTags(patterns []string, only []int64) error {
	exclusions := exclusionPatterns(patterns, u.log)
	var local *localTags
	return eachScenePage(u.connection, only, tagSceneFields, func(scenes []tagScene, total int) error {
		inputs := map[string]sceneInputs{}
		items := make([]check, len(scenes))
		for i, scene := range scenes {
			inputs[scene.ID] = inputsOf(scene, u.source.endpoint)
			items[i] = check{id: scene.ID, identity: checkIdentity(inputs[scene.ID], patterns, u.mode)}
		}
		var fetched map[string]sceneTags
		return u.page(items, total, func(fresh map[string]bool) {
			fetched = fetchPage(u.source, slices.DeleteFunc(slices.Clone(scenes), func(s tagScene) bool { return fresh[s.ID] }), inputs)
		}, func(i int) error {
			return updateScene(u.connection, u.source.endpoint, u.mode, scenes[i], fetched[scenes[i].ID], exclusions, &local, u.result)
		})
	})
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
	var tags []stashBoxTag
	for _, tag := range fetched.tags {
		if !slices.ContainsFunc(exclusions, func(pattern *regexp.Regexp) bool { return pattern.MatchString(strings.ToLower(tag.Name)) }) {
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
