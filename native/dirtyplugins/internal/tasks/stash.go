package tasks

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// call sends one GraphQL request to the Stash that started this process.
var call = func(connection map[string]any, query string, variables map[string]any, target any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": variables})
	if err != nil {
		return err
	}
	req, err := stash.Request(connection, http.MethodPost, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := stash.Client(120 * time.Second).Do(req)
	if err != nil {
		return errors.New("DirtyTasks could not reach Stash")
	}
	defer resp.Body.Close()
	renewSession(connection, resp)
	var result struct {
		Errors []struct{ Message string }
		Data   json.RawMessage
	}
	if resp.StatusCode != http.StatusOK || decodeAll(json.NewDecoder(io.LimitReader(resp.Body, 256<<20)), &result) != nil {
		return fmt.Errorf("Stash answered with HTTP %d", resp.StatusCode)
	}
	if len(result.Errors) > 0 {
		messages := make([]string, len(result.Errors))
		for i, e := range result.Errors {
			messages[i] = e.Message
		}
		return errors.New(strings.Join(messages, "; "))
	}
	return json.Unmarshal(result.Data, target)
}

// renewSession adopts the session Stash renews on each request, so a long task
// stays signed in, like the Python client.
func renewSession(connection map[string]any, resp *http.Response) {
	cookie, _ := connection["SessionCookie"].(map[string]any)
	name, _ := cookie["Name"].(string)
	if name == "" {
		return
	}
	for _, renewed := range resp.Cookies() {
		if renewed.Name == name && renewed.Value != "" && renewed.MaxAge > 0 {
			cookie["Value"] = renewed.Value
		}
	}
}

// job is a running Scan or Identify that DirtyTasks follows.
type job struct {
	trigger, id, startTime string
}

// sourceJob finds the running Scan or Identify. Stash runs one job at a time,
// so any other job, including DirtyTasks' own, or none means no automation.
func sourceJob(connection map[string]any) (job, error) {
	var data struct {
		JobQueue []struct {
			ID          string
			Status      string
			Description string
			StartTime   string
		}
	}
	if err := call(connection, "{jobQueue{id status description startTime}}", nil, &data); err != nil {
		return job{}, err
	}
	for _, j := range data.JobQueue {
		if j.Status != "RUNNING" || j.StartTime == "" {
			continue
		}
		switch j.Description {
		case "Scanning...":
			return job{"scan", j.ID, j.StartTime}, nil
		case "Identifying...":
			return job{"identify", j.ID, j.StartTime}, nil
		}
	}
	return job{}, nil
}

// queue adds one DirtyTasks job; Stash starts it after the jobs ahead of it.
func queue(connection map[string]any, description string, args map[string]any) (string, error) {
	var data struct{ RunPluginTask string }
	err := call(connection, `mutation($id:ID!,$description:String,$args:Map){runPluginTask(plugin_id:$id,description:$description,args_map:$args)}`,
		map[string]any{"id": PluginID, "description": description, "args": args}, &data)
	if err == nil && data.RunPluginTask == "" {
		err = errors.New("Stash did not return a DirtyTasks job ID")
	}
	return data.RunPluginTask, err
}
