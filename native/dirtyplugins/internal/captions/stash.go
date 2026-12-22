package captions

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const fileFields = "id path size mod_time fingerprints{type value}"
const sceneFields = "id custom_fields files{" + fileFields + "}"
const mutationID = "dirtyCaptions:index:v1"

type sceneFile struct {
	ID, Path     string
	Size         *json.Number
	ModTime      string `json:"mod_time"`
	Fingerprints []struct{ Type, Value string }
}

type scene struct {
	ID     string
	Fields map[string]any `json:"custom_fields"`
	Files  []sceneFile
}

type client struct {
	ctx        context.Context
	connection *stash.Connection
}

func (c client) call(query string, variables map[string]any, target any) error {
	return c.connection.Call(c.ctx, 120*time.Second, query, variables, target)
}

func (c client) scene(id string) (*scene, error) {
	var data struct{ FindScene *scene }
	err := c.call("query($id:ID!){findScene(id:$id){"+sceneFields+"}}", map[string]any{"id": id}, &data)
	return data.FindScene, err
}

func (c client) page(cursor int64) ([]scene, int, error) {
	var data struct {
		FindScenes struct {
			Scenes []scene
			Count  int
		}
	}
	err := c.call(`query($filter:FindFilterType!,$scene:SceneFilterType!){
  findScenes(filter:$filter,scene_filter:$scene){count scenes{`+sceneFields+`}}
 }`, map[string]any{
		"filter": map[string]any{"per_page": 100, "page": 1, "sort": "id", "direction": "ASC"},
		"scene":  map[string]any{"id": map[string]any{"value": cursor, "modifier": "GREATER_THAN"}},
	}, &data)
	return data.FindScenes.Scenes, data.FindScenes.Count, err
}

func (c client) update(id string, partial map[string]string, remove []string) error {
	return c.call(`mutation($input:SceneUpdateInput!){sceneUpdate(input:$input){id}}`, map[string]any{"input": map[string]any{
		"id": id, "clientMutationId": mutationID, "custom_fields": map[string]any{"partial": partial, "remove": remove},
	}}, &struct{ SceneUpdate struct{ ID string } }{})
}

func (c client) queue(token string) (string, error) {
	var data struct{ RunPluginTask string }
	err := c.call(`mutation($id:ID!,$description:String,$args:Map){runPluginTask(plugin_id:$id,description:$description,args_map:$args)}`,
		map[string]any{"id": PluginID, "description": "DirtyCaptions: refresh caption index", "args": map[string]any{"mode": "indexWorker", "token": token}}, &data)
	if err == nil && data.RunPluginTask == "" {
		err = fmt.Errorf("Stash did not return a caption-index job ID")
	}
	return data.RunPluginTask, err
}

func (c client) hasJob(id string) (bool, error) {
	var data struct{ JobQueue []struct{ ID string } }
	if err := c.call("{jobQueue{id}}", nil, &data); err != nil {
		return false, err
	}
	for _, job := range data.JobQueue {
		if job.ID == id {
			return true, nil
		}
	}
	return false, nil
}

func (c client) tools() (stash.MediaConfiguration, error) {
	var data stash.MediaConfiguration
	err := c.call(stash.MediaToolsQuery, nil, &data)
	return data, err
}

// addTime is when a job was queued. Stash forgets finished jobs after a while; the answer is then empty.
func (c client) addTime(jobID string) (string, error) {
	var data struct{ FindJob *struct{ AddTime string } }
	if err := c.call("query($id:ID!){findJob(input:{id:$id}){addTime}}", map[string]any{"id": jobID}, &data); err != nil || data.FindJob == nil {
		return "", err
	}
	return data.FindJob.AddTime, nil
}
