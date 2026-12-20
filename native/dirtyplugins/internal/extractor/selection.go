package extractor

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const sceneBatch = 25 // Deletions require an OR criterion, and SQLite limits its nesting depth.
const selectionBatch = 100

type selection struct {
	kind string
	ids  []string
}

type sourceFile struct {
	Path, Basename string
	Duration       float64
}

type scene struct {
	ID, Title string
	Files     []sourceFile
}

type marker struct {
	ID, Title string
	Seconds   *float64
	End       *float64 `json:"end_seconds"`
	Scene     *scene
}

type image struct {
	ID, Title string
	Files     []sourceFile `json:"visual_files"`
}

type item struct {
	kind, id, title, folderKind, folderID string
	files                                 []sourceFile
	clip                                  *marker
}

func parseSelection(args map[string]any) ([]selection, int, error) {
	var selections []selection
	total := 0
	for _, kind := range []string{"scene", "marker", "image"} {
		raw := args[kind+"_ids"]
		if raw == nil {
			continue
		}
		values, ok := raw.([]any)
		if !ok {
			return nil, 0, fmt.Errorf("Selected item IDs must be provided as a list")
		}
		selected := selection{kind: kind}
		seen := map[string]bool{}
		for _, value := range values {
			var id string
			switch v := value.(type) {
			case json.Number:
				id = string(v)
			case string:
				id = strings.TrimSpace(v)
			default:
				return nil, 0, fmt.Errorf("Selected %s IDs must be integers or strings", kind)
			}
			if id != "" && !seen[id] {
				selected.ids = append(selected.ids, id)
				seen[id] = true
			}
		}
		total += len(selected.ids)
		selections = append(selections, selected)
	}
	if total == 0 {
		return nil, 0, fmt.Errorf("Select at least one scene, marker, or image before starting the copy")
	}
	return selections, total, nil
}

type stashClient struct {
	connection *stash.Connection
}

func (s stashClient) call(ctx context.Context, query string, params map[string]any, target any) error {
	return s.connection.Call(ctx, 60*time.Second, query, params, target)
}

func (s stashClient) scenes(ctx context.Context, ids []string) (map[string]item, error) {
	var criterion map[string]any
	for i := len(ids) - 1; i >= 0; i-- {
		id, err := strconv.ParseInt(ids[i], 10, 32)
		if err != nil {
			return nil, fmt.Errorf("Invalid scene ID %q", ids[i])
		}
		current := map[string]any{"id": map[string]any{"value": id, "modifier": "EQUALS"}}
		if criterion != nil {
			current["OR"] = criterion
		}
		criterion = current
	}
	var data struct{ FindScenes struct{ Scenes []scene } }
	err := s.call(ctx, `query DirtyFileExtractorScenes($scene:SceneFilterType!,$filter:FindFilterType!){
  findScenes(scene_filter:$scene,filter:$filter){scenes{id title files{id path basename}}}
 }`, map[string]any{"scene": criterion, "filter": map[string]int{"per_page": sceneBatch}}, &data)
	items := make(map[string]item, len(data.FindScenes.Scenes))
	for _, scene := range data.FindScenes.Scenes {
		items[scene.ID] = item{kind: "scene", id: scene.ID, title: scene.Title, folderID: scene.ID, folderKind: "scene", files: scene.Files}
	}
	return items, err
}

func (s stashClient) markers(ctx context.Context, ids []string) (map[string]item, error) {
	var data struct {
		FindSceneMarkers struct {
			Markers []marker `json:"scene_markers"`
		}
	}
	err := s.call(ctx, `query DirtyFileExtractorMarkers($ids:[ID!]){
   findSceneMarkers(ids:$ids){scene_markers{id title seconds end_seconds scene{id title files{id path basename duration}}}}
  }`, map[string]any{"ids": ids}, &data)
	items := make(map[string]item, len(data.FindSceneMarkers.Markers))
	for _, marker := range data.FindSceneMarkers.Markers {
		entry := item{kind: "marker", id: marker.ID, clip: &marker}
		if scene := marker.Scene; scene != nil {
			entry.title, entry.folderID, entry.folderKind, entry.files = scene.Title, scene.ID, "scene", scene.Files
		}
		items[marker.ID] = entry
	}
	return items, err
}

func (s stashClient) images(ctx context.Context, ids []string) (map[string]item, error) {
	var data struct{ FindImages struct{ Images []image } }
	err := s.call(ctx, `query DirtyFileExtractorImages($ids:[ID!]){
  findImages(ids:$ids){images{id title visual_files{... on ImageFile{id path basename} ... on VideoFile{id path basename}}}}
 }`, map[string]any{"ids": ids}, &data)
	items := make(map[string]item, len(data.FindImages.Images))
	for _, image := range data.FindImages.Images {
		items[image.ID] = item{kind: "image", id: image.ID, title: image.Title, folderID: image.ID, folderKind: "image", files: image.Files}
	}
	return items, err
}

func (s stashClient) resolve(ctx context.Context, selections []selection, result *extractionResult) ([]item, error) {
	var items []item
	for _, selection := range selections {
		fetch, batch := s.scenes, sceneBatch
		switch selection.kind {
		case "marker":
			fetch, batch = s.markers, selectionBatch
		case "image":
			fetch, batch = s.images, selectionBatch
		}
		for offset := 0; offset < len(selection.ids); offset += batch {
			ids := selection.ids[offset:min(offset+batch, len(selection.ids))]
			found, err := fetchSelectionBatch(ctx, fetch, selection.kind, ids)
			if err != nil {
				return nil, err
			}
			for _, id := range ids {
				entry, ok := found[id]
				switch {
				case !ok:
					result.Missing = append(result.Missing, record{selection.kind + "_id": id, "reason": selection.kind + " not found"})
				case entry.clip != nil && entry.clip.Scene == nil:
					result.Missing = append(result.Missing, record{"marker_id": id, "reason": "marker has no parent scene"})
				default:
					items = append(items, entry)
				}
			}
		}
	}
	return items, nil
}

// Stash's image and marker ID lookups fail the whole batch when any selected
// record was deleted after selection. Remove only the ID Stash identified and
// retry the rest. The caller still reports every missing ID in selection order.
func fetchSelectionBatch(ctx context.Context, fetch func(context.Context, []string) (map[string]item, error), kind string, ids []string) (map[string]item, error) {
	pending := ids
	for len(pending) > 0 {
		found, err := fetch(ctx, pending)
		if err == nil || kind == "scene" {
			return found, err
		}
		entity := kind
		if kind == "marker" {
			entity = "scene marker"
		}
		trailing, ok := strings.CutPrefix(err.Error(), entity+" with id ")
		id, complete := strings.CutSuffix(trailing, " not found")
		index := slices.Index(pending, id)
		if !ok || !complete || index < 0 {
			return nil, err
		}
		pending = slices.Concat(pending[:index], pending[index+1:])
	}
	return nil, nil
}
