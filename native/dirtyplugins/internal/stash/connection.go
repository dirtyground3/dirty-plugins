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

// Request provides the same URL and credentials for GraphQL operations and subscriptions.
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

// Renewed follows the session cookie that Stash refreshes on each response.
// It returns a copy carrying the new value and the session's lifetime, or nil
// when the response renews nothing. The caller's map is never modified.
func Renewed(connection map[string]any, resp *http.Response) (map[string]any, time.Duration) {
	cookie, _ := connection["SessionCookie"].(map[string]any)
	name, _ := cookie["Name"].(string)
	value, _ := cookie["Value"].(string)
	// Request sends a cookie only with both parts, so only then is there one to renew.
	if name == "" || value == "" || resp == nil {
		return nil, 0
	}
	var latest *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == name && c.Value != "" && c.MaxAge > 0 {
			latest = c // The last header wins, as in a browser.
		}
	}
	if latest == nil {
		return nil, 0
	}
	next := make(map[string]any, len(connection))
	for k, v := range connection {
		next[k] = v
	}
	renewed := make(map[string]any, len(cookie))
	for k, v := range cookie {
		renewed[k] = v
	}
	renewed["Value"] = latest.Value
	next["SessionCookie"] = renewed
	return next, time.Duration(min(latest.MaxAge, maxSession)) * time.Second
}

// A larger Max-Age would overflow a Duration. Renewal at half of it is moot anyway.
const maxSession = 30 * 24 * 3600

// Reuse the connection pool across worker retries. Never forward a Stash
// session or API key through a proxy or redirect.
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
