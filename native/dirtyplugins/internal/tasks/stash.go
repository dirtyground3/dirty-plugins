package tasks

import (
	"context"
	"errors"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// call remains replaceable by the DirtyTasks tests.
var call = func(connection *stash.Connection, query string, variables map[string]any, target any) error {
	err := connection.Call(context.Background(), 120*time.Second, query, variables, target)
	if errors.Is(err, stash.ErrUnreachable) {
		return errors.New("DirtyTasks could not reach Stash")
	}
	return err
}

// job is a running Scan or Identify that DirtyTasks follows.
type job struct {
	trigger, id, startTime string
}

// sourceJob finds the running Scan or Identify. Stash runs one job at a time,
// so any other job, including DirtyTasks' own, or none means no automation.
func sourceJob(connection *stash.Connection) (job, error) {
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
func queue(connection *stash.Connection, description string, args map[string]any) (string, error) {
	var data struct{ RunPluginTask string }
	err := call(connection, `mutation($id:ID!,$description:String,$args:Map){runPluginTask(plugin_id:$id,description:$description,args_map:$args)}`,
		map[string]any{"id": PluginID, "description": description, "args": args}, &data)
	if err == nil && data.RunPluginTask == "" {
		err = errors.New("Stash did not return a DirtyTasks job ID")
	}
	return data.RunPluginTask, err
}
