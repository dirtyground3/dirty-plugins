package hub

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

func write(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func definition(id string) string { return `{"pluginId":"` + id + `","settings":{}}` }

func keys(values map[string]json.RawMessage) []string {
	result := []string{}
	for key := range values {
		result = append(result, key)
	}
	slices.Sort(result)
	return result
}

// testStash answers pluginsPath like Stash and records each request's credentials.
func testStash(t *testing.T, pluginsPath string, status int) (*stash.Connection, *atomic.Int32, *http.Header) {
	t.Helper()
	var calls atomic.Int32
	seen := &http.Header{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		*seen = r.Header.Clone()
		if status != http.StatusOK {
			w.WriteHeader(status)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"configuration": map[string]any{"general": map[string]any{"pluginsPath": pluginsPath}}}})
	}))
	t.Cleanup(server.Close)
	_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	connection := &stash.Connection{Scheme: "http", Host: "0.0.0.0", Port: json.Number(port), ApiKey: "private-key",
		SessionCookie: &stash.Cookie{Name: "session", Value: "private-cookie"}}
	return connection, &calls, seen
}

func TestDefinitionsSkipDuplicatesMismatchesAndMalformedFiles(t *testing.T) {
	plugins := t.TempDir()
	hub := filepath.Join(plugins, "dirtyPlugins")
	write(t, filepath.Join(hub, "dirtyPlugins.yml"), "name: DirtyPlugins")
	write(t, filepath.Join(hub, "settings-definition.json"), definition("dirtyPlugins"))
	// Package sources and manual installs may nest a package one level deeper.
	write(t, filepath.Join(plugins, "source", "dirtyRank", "dirtyRank.yml"), "")
	write(t, filepath.Join(plugins, "source", "dirtyRank", "settings-definition.json"), definition("dirtyRank"))
	for _, copy := range []string{"a", "b"} {
		write(t, filepath.Join(plugins, copy, "multiscreen.yml"), "")
		write(t, filepath.Join(plugins, copy, "settings-definition.json"), definition("multiscreen"))
	}
	write(t, filepath.Join(plugins, "stats", "dirtyStats.yml"), "")
	write(t, filepath.Join(plugins, "stats", "settings-definition.json"), definition("dirtyRank"))
	write(t, filepath.Join(plugins, "tasks", "dirtyTasks.yml"), "")
	write(t, filepath.Join(plugins, "tasks", "settings-definition.json"), "{not json")
	write(t, filepath.Join(plugins, "captions", "dirtyCaptions.yml"), "")
	write(t, filepath.Join(plugins, "other", "otherPlugin.yml"), "")
	write(t, filepath.Join(plugins, "other", "settings-definition.json"), definition("otherPlugin"))

	got := keys(definitions(hub, nil))
	if want := []string{"dirtyPlugins", "dirtyRank"}; !slices.Equal(got, want) {
		t.Fatalf("definitions = %v, want %v", got, want)
	}
}

func TestDefinitionsIgnoreFilesEscapingTheirPackage(t *testing.T) {
	plugins, outside := t.TempDir(), t.TempDir()
	write(t, filepath.Join(outside, "settings-definition.json"), definition("dirtyRank"))
	write(t, filepath.Join(plugins, "dirtyRank", "dirtyRank.yml"), "")
	link := filepath.Join(plugins, "dirtyRank", "settings-definition.json")
	if err := os.Symlink(filepath.Join(outside, "settings-definition.json"), link); err != nil {
		t.Skipf("symlinks are unavailable: %v", err)
	}
	if got := definitions(filepath.Join(plugins, "dirtyPlugins"), nil); len(got) != 0 {
		t.Fatalf("a definition outside its package was read: %v", keys(got))
	}
}

func TestDefinitionsUseStashPluginsPathWithCredentials(t *testing.T) {
	configured := t.TempDir()
	write(t, filepath.Join(configured, "dirtyStats", "dirtyStats.yml"), "")
	write(t, filepath.Join(configured, "dirtyStats", "settings-definition.json"), definition("dirtyStats"))
	connection, calls, seen := testStash(t, configured, http.StatusOK)
	got := keys(definitions(filepath.Join(t.TempDir(), "dirtyPlugins"), connection))
	if !slices.Equal(got, []string{"dirtyStats"}) || calls.Load() != 1 {
		t.Fatalf("definitions = %v after %d calls", got, calls.Load())
	}
	if seen.Get("ApiKey") != "private-key" || !strings.Contains(seen.Get("Cookie"), "session=private-cookie") {
		t.Fatalf("credentials = %q, %q", seen.Get("ApiKey"), seen.Get("Cookie"))
	}

	connection.ApiKey = ""
	pluginsPath(connection)
	if _, sent := (*seen)["Apikey"]; sent {
		t.Fatal("an empty API key must not be sent")
	}
}

func TestDefinitionsFallBackToTheHubsParentFolder(t *testing.T) {
	plugins := t.TempDir()
	write(t, filepath.Join(plugins, "dirtyRank", "dirtyRank.yml"), "")
	write(t, filepath.Join(plugins, "dirtyRank", "settings-definition.json"), definition("dirtyRank"))
	hub := filepath.Join(plugins, "dirtyPlugins")
	connection, _, _ := testStash(t, t.TempDir(), http.StatusInternalServerError)
	if got := keys(definitions(hub, connection)); !slices.Equal(got, []string{"dirtyRank"}) {
		t.Errorf("after an error status, definitions = %v", got)
	}
	if got := keys(definitions(hub, &stash.Connection{Scheme: "file", Host: "x"})); !slices.Equal(got, []string{"dirtyRank"}) {
		t.Errorf("an unsupported scheme must fall back, got %v", got)
	}
}

func TestRunValidatesBeforeOpeningTheDatabase(t *testing.T) {
	root := t.TempDir()
	request := func(args string) protocol.Request {
		parsed, err := protocol.ReadRequest(strings.NewReader(`{"args":` + args + `}`))
		if err != nil {
			t.Fatal(err)
		}
		return parsed
	}
	for args, want := range map[string]string{
		`{}`:                                     "Unsupported DirtyPlugins operation mode: nope",
		`{"pluginId":"otherPlugin"}`:             "Unsupported Dirty plugin: otherPlugin",
		`{"pluginId":"dirtyRank","settings":[]}`: "Settings must be an object",
		`{"pluginId":"dirtyRank","settings":{},"expectedRevision":"7.5"}`: "expectedRevision must be an integer",
	} {
		mode := "setSettings"
		if args == `{}` {
			mode = "nope"
		}
		if _, err := Run(mode, request(args), root); err == nil || err.Error() != want {
			t.Errorf("Run(%s, %s) = %v, want %s", mode, args, err, want)
		}
	}
	if entries, _ := os.ReadDir(root); len(entries) != 0 {
		t.Fatalf("validation failures created files: %v", entries)
	}
}

func TestGetAllSettingsSkipsDiscoveryOnlyForFalse(t *testing.T) {
	root := filepath.Join(t.TempDir(), "dirtyPlugins")
	connection, calls, _ := testStash(t, t.TempDir(), http.StatusOK)
	for _, test := range []struct {
		definitions string
		want        bool
	}{{"false", false}, {"0", true}, {"null", true}, {`"false"`, true}} {
		before := calls.Load()
		request := protocol.Request{ServerConnection: connection, Args: map[string]any{}}
		json.Unmarshal([]byte(`{"definitions":`+test.definitions+`}`), &request.Args)
		result, err := Run("getAllSettings", request, root)
		if err != nil {
			t.Fatal(err)
		}
		_, included := result.(map[string]any)["settingsDefinitions"]
		if included != test.want || (calls.Load() > before) != test.want {
			t.Errorf("definitions=%s: included %v after %d Stash calls", test.definitions, included, calls.Load()-before)
		}
	}
}

func TestExpectedRevisionMatchesPythonInt(t *testing.T) {
	for _, test := range []struct {
		value any
		want  string
	}{
		{nil, ""}, {true, "1"}, {false, "0"}, {" 7 ", "7"}, {"+7", "7"},
		{json.Number("7.9"), "7"}, {json.Number("-7.9"), "-7"}, {json.Number("1e3"), "1000"}, {json.Number("1e-400"), "0"}, {json.Number("-0"), "0"},
		{json.Number("123456789012345678901234567890"), "123456789012345678901234567890"},
	} {
		if got, err := expectedRevision(test.value); err != nil || got != test.want {
			t.Errorf("expectedRevision(%#v) = %q, %v; want %q", test.value, got, err, test.want)
		}
	}
	for _, value := range []any{"7.5", "seven", "", []any{}, map[string]any{}, json.Number("1e400")} {
		if _, err := expectedRevision(value); err == nil {
			t.Errorf("expectedRevision(%#v) must fail", value)
		}
	}
}

func TestPluginsPathNeverFollowsRedirectsOrTrustsGraphQLErrors(t *testing.T) {
	var forwarded atomic.Int32
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { forwarded.Add(1) }))
	defer elsewhere.Close()
	for name, handler := range map[string]http.HandlerFunc{
		"a redirect": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, elsewhere.URL+"/graphql", http.StatusTemporaryRedirect)
		},
		"GraphQL errors": func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte(`{"errors":[{"message":"denied"}],"data":{"configuration":{"general":{"pluginsPath":"/elsewhere"}}}}`))
		},
		"a malformed body": func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("{")) },
	} {
		server := httptest.NewServer(handler)
		_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
		got := pluginsPath(&stash.Connection{Scheme: "HTTP", Host: "127.0.0.1", Port: json.Number(port), ApiKey: "private-key"})
		server.Close()
		if got != "" {
			t.Errorf("after %s, pluginsPath = %q", name, got)
		}
	}
	if forwarded.Load() != 0 {
		t.Fatal("a redirect carried the request to another server")
	}
}

func TestALinkedFolderNamedLikeAManifestIsNotAPackage(t *testing.T) {
	plugins := t.TempDir()
	write(t, filepath.Join(plugins, "dirtyRank", "dirtyRank.yml"), "")
	write(t, filepath.Join(plugins, "dirtyRank", "settings-definition.json"), definition("dirtyRank"))
	os.Mkdir(filepath.Join(plugins, "other"), 0o755)
	if err := os.Symlink(t.TempDir(), filepath.Join(plugins, "other", "dirtyRank.yml")); err != nil {
		t.Skipf("symlinks are unavailable: %v", err)
	}
	if got := keys(definitions(filepath.Join(plugins, "dirtyPlugins"), nil)); !slices.Equal(got, []string{"dirtyRank"}) {
		t.Fatalf("definitions = %v", got)
	}
}

func TestUnsupportedPluginNamesTheValueLikePython(t *testing.T) {
	for args, want := range map[string]string{`{"pluginId":123}`: "123", `{"pluginId":true}`: "True", `{"pluginId":null}`: ""} {
		request, _ := protocol.ReadRequest(strings.NewReader(`{"args":` + args + `}`))
		if _, err := Run("getSettings", request, t.TempDir()); err == nil || err.Error() != "Unsupported Dirty plugin: "+want {
			t.Errorf("%s: %v", args, err)
		}
	}
}
