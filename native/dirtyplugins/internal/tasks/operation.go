package tasks

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

type operationResult struct {
	Revoked bool    `json:"revoked"`
	Next    float64 `json:"next"`
	Health
	// A renewed session from the response, for the worker loop to adopt.
	connection map[string]any
	session    time.Duration
}

// Only a present, non-empty error counts, as in the Python listener.
func failed(raw json.RawMessage) bool {
	switch string(bytes.TrimSpace(raw)) {
	case "", "null", "false", `""`:
		return false
	}
	return true
}

func decodeResult(raw json.RawMessage) (operationResult, error) {
	for range 5 {
		var text string
		if len(raw) > 0 && raw[0] == '"' && json.Unmarshal(raw, &text) == nil {
			raw = bytes.TrimSpace([]byte(text))
			continue
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil || fields == nil || failed(fields["error"]) {
			break
		}
		if output, ok := fields["output"]; ok {
			raw = output
			continue
		}
		var result operationResult
		if json.Unmarshal(raw, &result) == nil {
			return result, nil
		}
		break
	}
	return operationResult{}, ErrNetwork
}

// Route the worker through the installed plugin. The receiver rechecks the
// token before acting, even if ownership changed while this call was in flight.
func operation(ctx context.Context, connection map[string]any, args map[string]any, client *http.Client) (operationResult, error) {
	body, err := json.Marshal(map[string]any{
		"query":     `mutation($args:Map!){runPluginOperation(plugin_id:"dirtyTasks",args:$args)}`,
		"variables": map[string]any{"args": args},
	})
	if err != nil {
		return operationResult{}, ErrNetwork
	}
	req, err := stash.Request(connection, http.MethodPost, bytes.NewReader(body))
	if err != nil {
		return operationResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req.WithContext(ctx))
	if err != nil {
		return operationResult{}, ErrNetwork
	}
	defer resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		return operationResult{}, ErrAuth
	}
	if resp.StatusCode != 200 {
		return operationResult{}, ErrNetwork
	}
	// Stash renews the session even when the operation itself fails.
	renewed, session := stash.Renewed(connection, resp)
	var result struct {
		Errors []json.RawMessage
		Data   struct{ RunPluginOperation json.RawMessage }
	}
	decoded, err := operationResult{}, ErrNetwork
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&result) == nil && len(result.Errors) == 0 {
		decoded, err = decodeResult(result.Data.RunPluginOperation)
	}
	decoded.connection, decoded.session = renewed, session
	return decoded, err
}

func dispatch(ctx context.Context, connection map[string]any, token string, a Automation) (operationResult, error) {
	active, err := CheckStart(ctx, connection)
	if err != nil {
		return operationResult{}, err
	}
	if active.HubStep() != "" {
		return operationResult{Revoked: true}, nil
	}
	args := map[string]any{"listenerToken": token, "mode": "checkSchedules"}
	if a.Mode == "queueAutomation" {
		args["mode"] = a.Mode
		args["automationTrigger"] = a.Trigger
		args["sourceJobId"] = a.JobID
		args["sourceStartTime"] = a.StartTime
	}
	return operation(ctx, connection, args, stash.Client(20*time.Second))
}
