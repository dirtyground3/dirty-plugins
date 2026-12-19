// Package stash builds authenticated connections to the Stash that invoked the plugin.
package stash

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

var ErrEndpoint = errors.New("invalid Stash endpoint")

// Request provides the URL and credentials for GraphQL calls back to Stash.
func Request(connection map[string]any, method string, body io.Reader) (*http.Request, error) {
	// PluginDir alone identifies the caller but provides no server endpoint.
	// Never contact an unrelated Stash running on the default port.
	if connection["Port"] == nil {
		return nil, ErrEndpoint
	}
	host, _ := connection["Host"].(string)
	host = strings.Trim(host, "[]")
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	scheme, _ := connection["Scheme"].(string)
	scheme = strings.ToLower(scheme)
	if scheme == "" {
		scheme = "http"
	}
	if scheme != "http" && scheme != "https" {
		return nil, ErrEndpoint
	}
	port, _ := connection["Port"].(string)
	if number, ok := connection["Port"].(json.Number); ok {
		port = number.String()
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return nil, ErrEndpoint
	}
	endpoint := url.URL{Scheme: scheme, Host: net.JoinHostPort(host, port), Path: "/graphql"}
	req, err := http.NewRequest(method, endpoint.String(), body)
	if err != nil {
		return nil, ErrEndpoint
	}
	if key, _ := connection["ApiKey"].(string); key != "" {
		req.Header.Set("ApiKey", key)
	}
	cookie, _ := connection["SessionCookie"].(map[string]any)
	name, _ := cookie["Name"].(string)
	value, _ := cookie["Value"].(string)
	if name != "" && value != "" {
		req.AddCookie(&http.Cookie{Name: name, Value: value})
	}
	return req, nil
}

// Never forward a Stash session or API key through a proxy or redirect.
var directTransport = func() *http.Transport {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return transport
}()

func Client(timeout time.Duration) *http.Client {
	return &http.Client{
		Transport:     directTransport,
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}
