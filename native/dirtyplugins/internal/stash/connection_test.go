package stash

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestRequest(t *testing.T) {
	for _, tc := range []struct {
		host, scheme string
		port         any
		endpoint     string
	}{
		{"", "", json.Number("8080"), "http://127.0.0.1:8080/graphql"},
		{"0.0.0.0", "HTTP", "3000", "http://127.0.0.1:3000/graphql"},
		{"[::]", "https", "123", "https://127.0.0.1:123/graphql"},
		{"::1", "https", "123", "https://[::1]:123/graphql"},
		{"[::1]", "http", "9876", "http://[::1]:9876/graphql"},
		{"localhost", "ws", "8000", ""},
		{"localhost", "http", nil, ""},
		{"localhost", "http", "0", ""},
		{"localhost", "http", "65536", ""},
		{"localhost", "http", "bad", ""},
	} {
		req, err := Request(map[string]any{"Scheme": tc.scheme, "Host": tc.host, "Port": tc.port}, http.MethodGet, nil)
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
