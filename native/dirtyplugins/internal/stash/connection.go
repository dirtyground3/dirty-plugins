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

// Connection is the server_connection Stash passes to a plugin.
type Connection struct {
	Scheme        string      `json:"Scheme"`
	Host          string      `json:"Host"`
	Port          json.Number `json:"Port"`
	ApiKey        string      `json:"ApiKey"`
	SessionCookie *Cookie     `json:"SessionCookie"`
	PluginDir     string      `json:"PluginDir"`
}

// Cookie is the session Stash signed the plugin in with.
type Cookie struct {
	Name  string `json:"Name"`
	Value string `json:"Value"`
}

// Request provides the URL and credentials for GraphQL calls back to Stash.
func (c *Connection) Request(method string, body io.Reader) (*http.Request, error) {
	// PluginDir alone identifies the caller but provides no server endpoint.
	// Never contact an unrelated Stash running on the default port.
	if c == nil || c.Port == "" {
		return nil, ErrEndpoint
	}
	host := strings.Trim(c.Host, "[]")
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	scheme := strings.ToLower(c.Scheme)
	if scheme == "" {
		scheme = "http"
	}
	if scheme != "http" && scheme != "https" {
		return nil, ErrEndpoint
	}
	port := c.Port.String()
	if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
		return nil, ErrEndpoint
	}
	endpoint := url.URL{Scheme: scheme, Host: net.JoinHostPort(host, port), Path: "/graphql"}
	req, err := http.NewRequest(method, endpoint.String(), body)
	if err != nil {
		return nil, ErrEndpoint
	}
	if c.ApiKey != "" {
		req.Header.Set("ApiKey", c.ApiKey)
	}
	if cookie := c.SessionCookie; cookie != nil && cookie.Name != "" && cookie.Value != "" {
		req.AddCookie(&http.Cookie{Name: cookie.Name, Value: cookie.Value})
	}
	return req, nil
}

// Renew adopts the session Stash renews on each request, so a long task stays signed in.
func (c *Connection) Renew(resp *http.Response) {
	if c == nil || c.SessionCookie == nil || c.SessionCookie.Name == "" {
		return
	}
	for _, renewed := range resp.Cookies() {
		if renewed.Name == c.SessionCookie.Name && renewed.Value != "" && renewed.MaxAge > 0 {
			c.SessionCookie.Value = renewed.Value
		}
	}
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
