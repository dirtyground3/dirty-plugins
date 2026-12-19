// Package tasks implements the DirtyTasks backend.
package tasks

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

const jobsQuery = "subscription { jobsSubscribe { type job { id description status startTime subTasks } } }"

// Only public failure categories may reach listener status. Transport errors
// can include credentials, private URLs or a server-supplied response body.
var (
	ErrAuth        = errors.New("auth")
	ErrCertificate = errors.New("certificate")
	ErrWebSocket   = errors.New("websocket")
	ErrNetwork     = errors.New("network")
)

type Job struct {
	ID          string   `json:"id"`
	Description string   `json:"description"`
	Status      string   `json:"status"`
	StartTime   string   `json:"startTime"`
	SubTasks    []string `json:"subTasks"`
}

// HubStep also works on a jobQueue snapshot when deciding whether to start a worker.
func (j Job) HubStep() string {
	// Stash can still be writing files after cancellation is requested.
	if j.Status == "RUNNING" || j.Status == "STOPPING" {
		for _, step := range j.SubTasks {
			switch step {
			case "Installing dirtyPlugins", "Updating dirtyPlugins", "Uninstalling dirtyPlugins":
				return step
			}
		}
	}
	return ""
}

type Automation struct {
	Mode      string `json:"mode"`
	Trigger   string `json:"automationTrigger"`
	JobID     string `json:"sourceJobId"`
	StartTime string `json:"sourceStartTime"`
}

type jobEvent struct {
	Type string
	Job  Job
}

func (e jobEvent) completion() (Automation, bool) {
	job := e.Job
	if e.Type != "REMOVE" || job.Status != "FINISHED" || job.ID == "" || job.StartTime == "" {
		return Automation{}, false
	}
	var trigger string
	switch job.Description {
	case "Scanning...":
		trigger = "scan"
	case "Generating...":
		trigger = "generate"
	default:
		return Automation{}, false
	}
	return Automation{"queueAutomation", trigger, job.ID, job.StartTime}, true
}

type message struct {
	Type    string          `json:"type"`
	ID      string          `json:"id,omitempty"`
	Payload json.RawMessage `json:"payload"`
}

func send(ctx context.Context, conn *websocket.Conn, m message) error {
	data, err := json.Marshal(m)
	if err != nil {
		return ErrWebSocket
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if conn.Write(writeCtx, websocket.MessageText, data) != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrNetwork
	}
	return nil
}

// Subscribe returns the running hub job immediately on a package change.
// Both callbacks are required and should only enqueue work. Waiting on SQLite can block Windows
// from replacing the executable. The owner handles reconnects on error.
func Subscribe(ctx context.Context, connection map[string]any, ready func() error, notify func(Automation) error) (Job, error) {
	req, err := stash.Request(connection, http.MethodGet, nil)
	if err != nil {
		return Job{}, err
	}
	conn, resp, err := websocket.Dial(ctx, req.URL.String(), &websocket.DialOptions{
		HTTPClient: stash.Client(35 * time.Second), HTTPHeader: req.Header,
		Subprotocols: []string{"graphql-ws", "graphql-transport-ws"},
	})
	if err != nil {
		var cert *tls.CertificateVerificationError
		switch {
		case ctx.Err() != nil:
			return Job{}, ctx.Err()
		case errors.As(err, &cert):
			return Job{}, ErrCertificate
		case resp == nil:
			return Job{}, ErrNetwork
		case resp.StatusCode == 401 || resp.StatusCode == 403:
			return Job{}, ErrAuth
		default:
			return Job{}, ErrWebSocket
		}
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1 << 20)
	op := "start"
	switch conn.Subprotocol() {
	case "graphql-ws":
	case "graphql-transport-ws":
		op = "subscribe"
	default:
		return Job{}, ErrWebSocket
	}
	if err := send(ctx, conn, message{Type: "connection_init", Payload: json.RawMessage("{}")}); err != nil {
		return Job{}, err
	}
	connected := false
	deadline := time.Now().Add(35 * time.Second)
	for {
		// Keepalives must not extend the initial connection_ack deadline.
		if connected {
			deadline = time.Now().Add(35 * time.Second)
		}
		idle, cancel := context.WithDeadline(ctx, deadline)
		kind, data, err := conn.Read(idle)
		cancel()
		if ctx.Err() != nil {
			return Job{}, ctx.Err()
		}
		if err != nil {
			return Job{}, ErrNetwork
		}
		var msg message
		if kind != websocket.MessageText || json.Unmarshal(data, &msg) != nil {
			return Job{}, ErrWebSocket
		}
		switch msg.Type {
		case "connection_ack":
			if connected {
				return Job{}, ErrWebSocket
			}
			query, _ := json.Marshal(map[string]string{"query": jobsQuery})
			if err := send(ctx, conn, message{op, "jobs", query}); err != nil {
				return Job{}, err
			}
			connected = true
			if err := ready(); err != nil {
				return Job{}, err
			}
		case "ping":
			if len(msg.Payload) == 0 || string(msg.Payload) == "null" {
				msg.Payload = json.RawMessage("{}")
			}
			if err := send(ctx, conn, message{Type: "pong", Payload: msg.Payload}); err != nil {
				return Job{}, err
			}
		case "ka", "pong":
		case "data", "next":
			var payload struct {
				Errors []json.RawMessage
				Data   struct{ JobsSubscribe *jobEvent }
			}
			if !connected || msg.ID != "jobs" || json.Unmarshal(msg.Payload, &payload) != nil || len(payload.Errors) > 0 || payload.Data.JobsSubscribe == nil {
				return Job{}, ErrWebSocket
			}
			event := payload.Data.JobsSubscribe
			if event.Job.HubStep() != "" {
				return event.Job, nil
			}
			if action, ok := event.completion(); ok {
				if err := notify(action); err != nil {
					return Job{}, err
				}
			}
		default:
			return Job{}, ErrWebSocket
		}
	}
}
