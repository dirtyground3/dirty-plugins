package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestHubStep(t *testing.T) {
	for _, step := range []string{"Installing dirtyPlugins", "Updating dirtyPlugins", "Uninstalling dirtyPlugins"} {
		for _, status := range []string{"READY", "RUNNING", "STOPPING", "FINISHED", "CANCELLED", "FAILED"} {
			job := Job{Status: status, SubTasks: []string{"Updating dirtyRank", step}}
			active := status == "RUNNING" || status == "STOPPING"
			if got := job.HubStep(); (active && got != step) || (!active && got != "") {
				t.Errorf("%+v => %q", job, got)
			}
		}
	}
	if step := (Job{Status: "RUNNING", SubTasks: []string{"Updating dirtyPluginsX", "Updating dirtyTasks", "Updating DirtyPlugins", "Removing dirtyPlugins"}}).HubStep(); step != "" {
		t.Fatal(step)
	}
}

func TestCompletion(t *testing.T) {
	job := Job{ID: "52", Description: "Scanning...", StartTime: "2026-10-19T13:02:54Z", Status: "FINISHED"}
	for _, trigger := range []string{"scan", "generate"} {
		if trigger == "generate" {
			job.Description = "Generating..."
		}
		got, ok := (jobEvent{"REMOVE", job}).completion()
		if !ok || got != (Automation{"queueAutomation", trigger, job.ID, job.StartTime}) {
			t.Fatal(got)
		}
	}
	for _, change := range []func(*jobEvent){
		func(e *jobEvent) { e.Job.ID = "" },
		func(e *jobEvent) { e.Job.StartTime = "" },
		func(e *jobEvent) { e.Job.Status = "CANCELLED" },
		func(e *jobEvent) { e.Job.Status = "FAILED" },
		func(e *jobEvent) { e.Job.Description = "Generating... internal" },
		func(e *jobEvent) { e.Type = "UPDATE" },
	} {
		e := jobEvent{"REMOVE", job}
		change(&e)
		if _, ok := e.completion(); ok {
			t.Errorf("accepted %+v", e)
		}
	}
}

func endpoint(t *testing.T, h http.HandlerFunc) map[string]any {
	t.Helper()
	server := httptest.NewServer(h)
	t.Cleanup(server.Close)
	host, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	return map[string]any{"Host": host, "Port": json.Number(port), "ApiKey": "test-key", "SessionCookie": map[string]any{"Name": "session", "Value": "test-session"}}
}

func TestSubscribe(t *testing.T) {
	for _, tc := range []struct{ protocol, start, event string }{
		{"graphql-ws", "start", "data"}, {"graphql-transport-ws", "subscribe", "next"},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			connInfo := endpoint(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/graphql" || r.Header.Get("ApiKey") != "test-key" || r.Header.Get("Cookie") != "session=test-session" {
					t.Error("wrong endpoint or missing credentials")
				}
				conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{tc.protocol}})
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.CloseNow()
				read := func(kind string) message {
					var m message
					if err := wsjson.Read(ctx, conn, &m); err != nil || m.Type != kind {
						t.Errorf("expected %s, got %+v (%v)", kind, m, err)
					}
					return m
				}
				write := func(data string) {
					if err := conn.Write(ctx, websocket.MessageText, []byte(data)); err != nil {
						t.Error(err)
					}
				}
				read("connection_init")
				write(`{"type":"connection_ack"}`)
				start := read(tc.start)
				if start.ID != "jobs" || !strings.Contains(string(start.Payload), "subTasks") {
					t.Error("subscription missing package steps")
				}
				write(`{"type":"ka"}`)
				write(`{"type":"ping","payload":{"n":3}}`)
				if string(read("pong").Payload) != `{"n":3}` {
					t.Error("ping payload lost")
				}
				write(`{"type":"ping"}`)
				if string(read("pong").Payload) != "{}" {
					t.Error("expected object for an empty ping")
				}
				event := func(body string) {
					write(`{"id":"jobs","type":"` + tc.event + `","payload":{"data":{"jobsSubscribe":` + body + `}}}`)
				}
				event(`{"type":"UPDATE","job":{"status":"RUNNING","subTasks":["Installing dirtyStats"]}}`)
				event(`{"type":"REMOVE","job":{"id":"3","startTime":"stamp","description":"Scanning...","status":"FINISHED"}}`)
				event(`{"type":"UPDATE","job":{"id":"4","startTime":"now","status":"RUNNING","subTasks":["Updating dirtyPlugins"]}}`)
			})
			ready := 0
			var actions []Automation
			job, err := Subscribe(ctx, connInfo, func() error { ready++; return nil }, func(a Automation) error { actions = append(actions, a); return nil })
			if err != nil || ready != 1 || job.ID != "4" || job.StartTime != "now" || len(actions) != 1 || actions[0] != (Automation{"queueAutomation", "scan", "3", "stamp"}) {
				t.Fatalf("ready=%d job=%+v actions=%+v err=%v", ready, job, actions, err)
			}
		})
	}
}

func TestSubscriptionFailures(t *testing.T) {
	for _, tc := range []struct {
		name, reply string
		want        error
	}{
		{"auth", "", ErrAuth}, {"redirect", "", ErrWebSocket}, {"lost connection", "", ErrNetwork},
		{"graphql", `{"type":"data","id":"jobs","payload":{"errors":[{"message":"private"}]}}`, ErrWebSocket},
		{"invalid", "private", ErrWebSocket}, {"cancel", "", context.Canceled},
		{"duplicate ack", `{"type":"connection_ack"}`, ErrWebSocket},
		{"other subscription", `{"type":"data","id":"other","payload":{"data":{"jobsSubscribe":{}}}}`, ErrWebSocket},
		{"null event", `{"type":"next","id":"jobs","payload":{"data":{"jobsSubscribe":null}}}`, ErrWebSocket},
		{"complete", `{"type":"complete","id":"jobs"}`, ErrWebSocket},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			info := endpoint(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/graphql" {
					t.Error("followed a redirect")
					return
				}
				switch tc.name {
				case "auth":
					http.Error(w, "private", 403)
					return
				case "redirect":
					http.Redirect(w, r, "/private", 302)
					return
				}
				conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"graphql-ws"}})
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.CloseNow()
				for _, reply := range []string{`{"type":"connection_ack"}`, tc.reply} {
					if _, _, err := conn.Read(ctx); err != nil {
						return
					}
					if reply != "" {
						conn.Write(ctx, websocket.MessageText, []byte(reply))
					}
				}
			})
			_, err := Subscribe(ctx, info, func() error {
				if tc.name == "cancel" {
					cancel()
				}
				return nil
			}, func(Automation) error { t.Error("unexpected automation"); return nil })
			if !errors.Is(err, tc.want) {
				t.Fatalf("expected %v, got %v", tc.want, err)
			}
		})
	}
}

func TestCancelledWrite(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := send(ctx, nil, message{Type: "pong"}); err != context.Canceled {
		t.Fatalf("got %v", err)
	}
}

func TestRejectUntrustedCertificate(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("untrusted request reached handler") }))
	defer server.Close()
	host, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	info := map[string]any{"Scheme": "https", "Host": host, "Port": port}
	_, err := Subscribe(t.Context(), info, func() error { return nil }, func(Automation) error { return nil })
	if err != ErrCertificate {
		t.Fatalf("got %v", err)
	}
}
