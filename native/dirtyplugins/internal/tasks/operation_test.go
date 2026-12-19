package tasks

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

func TestOperationRenewsSession(t *testing.T) {
	var cookies []string
	header := "session=renewed; Path=/; Max-Age=3600; HttpOnly"
	info := endpoint(t, func(w http.ResponseWriter, r *http.Request) {
		cookies = append(cookies, r.Header.Get("Cookie"))
		if header != "" {
			w.Header().Add("Set-Cookie", "other=x; Max-Age=60")
			w.Header().Add("Set-Cookie", header)
		}
		// Stash returns the plugin's output as a JSON string.
		fmt.Fprint(w, `{"data":{"runPluginOperation":"{\"output\":{\"next\":123}}"}}`)
	})
	client := stash.Client(5 * time.Second)
	result, err := operation(t.Context(), info, map[string]any{"mode": "checkSchedules"}, client)
	if err != nil || result.Next != 123 || result.session != time.Hour {
		t.Fatalf("result=%+v err=%v", result, err)
	}
	if got := result.connection["SessionCookie"].(map[string]any)["Value"]; got != "renewed" {
		t.Fatalf("renewed cookie %v", got)
	}
	if info["SessionCookie"].(map[string]any)["Value"] != "test-session" || result.connection["ApiKey"] != "test-key" {
		t.Fatal("the caller's connection changed or lost its key")
	}
	// A response without a lifetime renews nothing.
	header = "session=ignored; Path=/"
	again, err := operation(t.Context(), result.connection, map[string]any{"mode": "checkSchedules"}, client)
	if err != nil || again.connection != nil || again.session != 0 {
		t.Fatalf("again=%+v err=%v", again, err)
	}
	if len(cookies) != 2 || cookies[0] != "session=test-session" || cookies[1] != "session=renewed" {
		t.Fatalf("cookies sent %q", cookies)
	}
}

func TestRenewedWithoutSession(t *testing.T) {
	resp := &http.Response{Header: http.Header{"Set-Cookie": {"session=x; Max-Age=60"}}}
	if next, age := stash.Renewed(map[string]any{"ApiKey": "k"}, resp); next != nil || age != 0 {
		t.Fatal("an API key connection adopted a cookie")
	}
	// Request sends no cookie without a value, so there is nothing to renew.
	if next, _ := stash.Renewed(map[string]any{"SessionCookie": map[string]any{"Name": "session", "Value": ""}}, resp); next != nil {
		t.Fatal("an empty session adopted a cookie")
	}
	signedIn := map[string]any{"SessionCookie": map[string]any{"Name": "session", "Value": "v"}}
	for _, header := range []string{"session=; Max-Age=60", "session=x; Max-Age=-1", "session=x; Max-Age=0"} {
		resp.Header["Set-Cookie"] = []string{header}
		if next, _ := stash.Renewed(signedIn, resp); next != nil {
			t.Errorf("%q renewed the session", header)
		}
	}
	resp.Header["Set-Cookie"] = []string{"session=first; Max-Age=60", "session=last; Max-Age=99999999999"}
	next, age := stash.Renewed(signedIn, resp)
	if next["SessionCookie"].(map[string]any)["Value"] != "last" || age != 30*24*time.Hour {
		t.Fatalf("got %v, %v", next, age)
	}
}

func TestOperationRenewsOnGraphQLError(t *testing.T) {
	info := endpoint(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Set-Cookie", "session=renewed; Max-Age=600")
		fmt.Fprint(w, `{"errors":[{"message":"failed"}]}`)
	})
	result, err := operation(t.Context(), info, map[string]any{}, stash.Client(5*time.Second))
	if err == nil || result.connection == nil || result.session != 10*time.Minute {
		t.Fatalf("result=%+v err=%v", result, err)
	}
}
