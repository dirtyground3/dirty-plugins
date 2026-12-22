package stash

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRequest(t *testing.T) {
	for _, tc := range []struct {
		host, scheme string
		port         json.Number
		endpoint     string
	}{
		{"", "", json.Number("8080"), "http://127.0.0.1:8080/graphql"},
		{"0.0.0.0", "HTTP", "3000", "http://127.0.0.1:3000/graphql"},
		{"[::]", "https", "123", "https://127.0.0.1:123/graphql"},
		{"::1", "https", "123", "https://[::1]:123/graphql"},
		{"[::1]", "http", "9876", "http://[::1]:9876/graphql"},
		{"localhost", "ws", "8000", ""},
		{"localhost", "http", "", ""},
		{"localhost", "http", "0", ""},
		{"localhost", "http", "65536", ""},
		{"localhost", "http", "bad", ""},
	} {
		req, err := (&Connection{Scheme: tc.scheme, Host: tc.host, Port: tc.port}).Request(http.MethodGet, nil)
		if tc.endpoint == "" {
			if req != nil || err != ErrEndpoint {
				t.Errorf("%+v: invalid endpoint accepted", tc)
			}
		} else if err != nil || req.URL.String() != tc.endpoint {
			t.Errorf("%+v: got %v, %v", tc, req, err)
		}
	}
	if Client(0).Transport.(*http.Transport).Proxy != nil {
		t.Error("proxy enabled")
	}
}

// A redirect or a proxy would hand the Stash session or API key to another server.
func TestClientDoesNotFollowRedirects(t *testing.T) {
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("the request reached another server")
	}))
	defer elsewhere.Close()
	server := httptest.NewServer(http.RedirectHandler(elsewhere.URL, http.StatusTemporaryRedirect))
	defer server.Close()
	response, err := Client(0).Get(server.URL)
	if err != nil || response.StatusCode != http.StatusTemporaryRedirect {
		t.Fatalf("redirect answered %v, %v", response, err)
	}
	response.Body.Close()
}
