package tasks

import (
	"slices"
	"strconv"
)

// encodingScene is a scene with its files, of which the first is the primary one. Each query asks only for what it needs.
type encodingScene struct {
	ID    string         `json:"id"`
	Title string         `json:"title"`
	Files []encodingFile `json:"files"`
}

type encodingFile struct {
	ID     string `json:"id"`
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

func (s encodingScene) file(id string) *encodingFile {
	for i := range s.Files {
		if s.Files[i].ID == id {
			return &s.Files[i]
		}
	}
	return nil
}

func (s encodingScene) fileIDs() []string {
	ids := make([]string, len(s.Files))
	for i, file := range s.Files {
		ids[i] = file.ID
	}
	slices.Sort(ids)
	return ids
}

// hasSharedFiles tells whether another scene shares one of this scene's files.
// The scene must still have exactly fileIDs. Stash's explicit IDs bypass filters,
// so the ID stays inside the scene filter, combined with the file-owner criterion.
func (s encodingStore) hasSharedFiles(sceneID string, fileIDs []string) (bool, error) {
	id, err := strconv.ParseInt(sceneID, 10, 64)
	if err != nil {
		return false, err
	}
	var data struct {
		FindScene  *encodingScene `json:"findScene"`
		FindScenes struct {
			Count int `json:"count"`
		} `json:"findScenes"`
	}
	err = call(s.connection, "query($id:ID!,$scene:SceneFilterType!){findScene(id:$id){files{id}} findScenes(scene_filter:$scene,filter:{per_page:1}){count}}",
		map[string]any{"id": sceneID, "scene": map[string]any{"id": map[string]any{"value": id, "modifier": "EQUALS"},
			"files_filter": map[string]any{"scene_count": map[string]any{"value": 1, "modifier": "GREATER_THAN"}}}}, &data)
	if err != nil {
		return false, err
	}
	if data.FindScene == nil || !slices.Equal(data.FindScene.fileIDs(), fileIDs) {
		return false, encodingError("Scene files changed since preview")
	}
	return data.FindScenes.Count > 0, nil
}

// encodedFile is an operation's attached output, found by its recorded ID since
// organization may have moved it. Without hash, only its size is checked.
func encodedFile(scene encodingScene, op *encodingOperation, hash func(string) (string, error)) (*encodingFile, error) {
	file := scene.file(op.OutputFileID)
	if file == nil || file.ID == op.FileID {
		return nil, encodingError("Encoded replacement is no longer attached")
	}
	current, err := identifyFile(file.Path)
	valid := err == nil && current.Size == op.OutputSize && (op.InvalidOutputIdentity == nil || current != *op.InvalidOutputIdentity)
	if hash != nil {
		if valid && op.OutputHash != "" {
			content, err := hash(file.Path)
			if err != nil {
				return nil, encodingError("Encoded replacement could not be read; original retained")
			}
			if content != op.OutputHash {
				// Remember a failed content check rather than rereading the file on
				// every poll. A changed file identity allows another attempt.
				op.InvalidOutputIdentity = &current
				valid = false
			}
		}
		valid = valid && op.OutputHash != ""
	}
	if !valid {
		return nil, encodingError("Encoded replacement is missing or changed")
	}
	return file, nil
}

// primaryCandidate is the encoded file that should become primary, or nil when
// one already is or none is available.
func primaryCandidate(scene encodingScene, operations []*encodingOperation) *encodingFile {
	if len(scene.Files) == 0 {
		return nil
	}
	primary := scene.Files[0].ID
	var first, replacing *encodingFile
	for _, op := range operations {
		file, err := encodedFile(scene, op, nil)
		if err != nil {
			continue
		}
		if file.ID == primary {
			return nil
		}
		if first == nil {
			first = file
		}
		if replacing == nil && op.FileID == primary {
			replacing = file
		}
	}
	if replacing != nil {
		return replacing
	}
	return first
}

// originalFile is an operation's original, still attached and unchanged in size.
func originalFile(scene encodingScene, op *encodingOperation, outputIDs []string) (*encodingFile, error) {
	source := scene.file(op.FileID)
	if source == nil {
		return nil, encodingError("Original is already removed or no longer attached")
	}
	if op.dropsData() {
		return nil, encodingError("Original has data tracks that its repaired copy lacks; retained")
	}
	if op.KeepOriginal {
		return nil, encodingError("Original may hold something that its repaired copy lacks; retained")
	}
	if slices.Contains(outputIDs, source.ID) {
		return nil, encodingError("Original is also a replacement in this job")
	}
	current, err := identifyFile(source.Path)
	if err != nil {
		return nil, err
	}
	if op.SourceHash == "" || op.OutputHash == "" || op.InvalidSourceIdentity != nil && current == *op.InvalidSourceIdentity ||
		op.Identity == nil || current.Size != op.Identity.Size {
		return nil, encodingError("Original is missing or changed; retained")
	}
	return source, nil
}

// actionGroups are a run's completed operations by scene, in journal order.
func actionGroups(run *encodingRun) ([]string, map[string][]*encodingOperation) {
	var order []string
	groups := map[string][]*encodingOperation{}
	for _, op := range run.Operations {
		if op.Status == "completed" && op.OutputFileID != "" {
			if _, found := groups[op.SceneID]; !found {
				order = append(order, op.SceneID)
			}
			groups[op.SceneID] = append(groups[op.SceneID], op)
		}
	}
	return order, groups
}

func outputIDs(operations []*encodingOperation) []string {
	ids := make([]string, len(operations))
	for i, op := range operations {
		ids[i] = op.OutputFileID
	}
	return ids
}

// availableActions tells which file actions have eligible files in a finished run.
func (s encodingStore) availableActions(run *encodingRun) (availableActions, error) {
	var available availableActions
	if !terminal(run.Status) || run.FileAction != nil && (run.FileAction.Status == "queued" || run.FileAction.Status == "running") {
		return available, nil
	}
	order, groups := actionGroups(run)
	if len(order) == 0 {
		return available, nil
	}
	scenes, err := scenesByID[encodingScene](s.connection, order, "id files{id path size}")
	if err != nil {
		return available, err
	}
	for _, scene := range scenes {
		operations := groups[scene.ID]
		if !available.MakePrimary && primaryCandidate(scene, operations) != nil {
			available.MakePrimary = true
		}
		if !available.DeleteOriginals {
			for _, op := range operations {
				if _, err := originalFile(scene, op, outputIDs(operations)); err != nil {
					continue
				}
				if _, err := encodedFile(scene, op, nil); err != nil {
					continue
				}
				shared, err := s.hasSharedFiles(scene.ID, scene.fileIDs())
				if err != nil {
					return available, err
				}
				available.DeleteOriginals = !shared
				break
			}
		}
		if available.MakePrimary && available.DeleteOriginals {
			break
		}
	}
	return available, nil
}
