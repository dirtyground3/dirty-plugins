package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

var ErrUnavailable = errors.New("DirtyPlugins or DirtyTasks is disabled or missing")

// CheckStart is the server-side guard for worker launches. Never trust a
// previous tab's pause flag or assume a finished package job succeeded.
// A nonempty job means the hub is currently being replaced. The caller
// must defer starting and recheck on its next attempt.
func CheckStart(ctx context.Context, connection map[string]any) (Job, error) {
	body := strings.NewReader(`{"query":"{plugins{id enabled} jobQueue{id status startTime subTasks}}"}`)
	req, err := stash.Request(connection, http.MethodPost, body)
	if err != nil {
		return Job{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := stash.Client(3 * time.Second).Do(req.WithContext(ctx))
	if err != nil {
		if ctx.Err() != nil {
			return Job{}, ctx.Err()
		}
		return Job{}, ErrNetwork
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		return Job{}, ErrAuth
	}
	var snapshot struct {
		Errors []json.RawMessage
		Data   struct {
			Plugins []struct {
				ID      string
				Enabled bool
			}
			JobQueue json.RawMessage
		}
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&snapshot) != nil || len(snapshot.Errors) > 0 {
		return Job{}, ErrNetwork
	}
	// Stash returns null when idle. A missing field is not a valid snapshot.
	var queue []Job
	if json.Unmarshal(snapshot.Data.JobQueue, &queue) != nil {
		return Job{}, ErrNetwork
	}
	for _, job := range queue {
		if job.HubStep() != "" {
			return job, nil
		}
	}
	var hub, tasks bool
	for _, plugin := range snapshot.Data.Plugins {
		switch plugin.ID {
		case "dirtyPlugins":
			hub = plugin.Enabled
		case "dirtyTasks":
			tasks = plugin.Enabled
		}
	}
	if !hub || !tasks {
		return Job{}, ErrUnavailable
	}
	return Job{}, nil
}
