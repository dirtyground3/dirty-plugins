package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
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

const pageSize = 100

// eachPage reads a Stash list page by page, sorted by ID. read fetches one page
// and returns how many rows it holds and how many the whole list has.
func eachPage(read func(filter map[string]any) (rows, total int, err error)) error {
	for page, seen := 1, 0; ; page++ {
		rows, total, err := read(pageFilter(page))
		seen += rows
		if err != nil || rows == 0 || seen >= total {
			return err
		}
	}
}

func pageFilter(page int) map[string]any {
	return map[string]any{"page": page, "per_page": pageSize, "sort": "id", "direction": "ASC"}
}

// eachScenePage reads every scene, or only the given IDs. No list means the
// whole library; an empty list means no scenes.
func eachScenePage[T any](connection *stash.Connection, only []int64, fields string, each func(scenes []T, total int) error) error {
	read := func(variables map[string]any) ([]T, int, error) {
		var data struct {
			FindScenes struct {
				Count  int
				Scenes []T
			}
		}
		err := call(connection, "query DirtyTasksScenes($ids:[ID!],$filter:FindFilterType!) { findScenes(ids:$ids, filter:$filter) { count scenes { "+
			fields+" } } }", variables, &data)
		return data.FindScenes.Scenes, data.FindScenes.Count, err
	}
	if only == nil {
		return eachPage(func(filter map[string]any) (int, int, error) {
			scenes, total, err := read(map[string]any{"filter": filter})
			if err == nil && len(scenes) > 0 {
				err = each(scenes, total)
			}
			return len(scenes), total, err
		})
	}
	for batch := range slices.Chunk(only, pageSize) {
		ids := make([]string, len(batch))
		for i, id := range batch {
			ids[i] = fmt.Sprint(id)
		}
		scenes, _, err := read(map[string]any{"ids": ids, "filter": pageFilter(1)})
		if err == nil {
			err = each(scenes, len(only))
		}
		if err != nil {
			return err
		}
	}
	return nil
}

type stashJob struct{ ID, Status, Description, StartTime, AddTime string }

func jobQueue(connection *stash.Connection) ([]stashJob, error) {
	var data struct{ JobQueue json.RawMessage }
	if err := call(connection, "{jobQueue{id status description startTime addTime}}", nil, &data); err != nil {
		return nil, err
	}
	// Stash returns null for an empty queue. A missing field is not an answer.
	var jobs []stashJob
	if data.JobQueue == nil || json.Unmarshal(data.JobQueue, &jobs) != nil {
		return nil, errors.New("Could not check the task status in Stash. Try again.")
	}
	return jobs, nil
}

// taskActive tells whether a task whose description contains one of the texts is
// queued or running. Stash prefixes descriptions, for example "Running plugin task: ...".
func taskActive(connection *stash.Connection, texts ...string) (bool, error) {
	jobs, err := jobQueue(connection)
	return slices.ContainsFunc(jobs, func(j stashJob) bool {
		return !slices.Contains([]string{"FINISHED", "FAILED", "CANCELLED"}, j.Status) &&
			slices.ContainsFunc(texts, func(text string) bool { return strings.Contains(j.Description, text) })
	}), err
}

// job is a running Scan or Identify that DirtyTasks follows.
type job struct {
	trigger, id, startTime, addTime string
}

// sourceJob finds the running Scan or Identify. Stash runs one job at a time,
// so any other job, including DirtyTasks' own, or none means no automation.
func sourceJob(connection *stash.Connection) (job, error) {
	jobs, err := jobQueue(connection)
	if err != nil {
		return job{}, err
	}
	for _, j := range jobs {
		if j.Status != "RUNNING" || j.StartTime == "" {
			continue
		}
		switch j.Description {
		case "Scanning...":
			return job{"scan", j.ID, j.StartTime, j.AddTime}, nil
		case "Identifying...":
			return job{"identify", j.ID, j.StartTime, j.AddTime}, nil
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
