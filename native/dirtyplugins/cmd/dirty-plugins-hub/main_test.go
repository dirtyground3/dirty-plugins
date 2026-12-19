package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/hub"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

func TestQuietModes(t *testing.T) {
	grids := caller{id: hubID}
	captions := caller{id: "dirtyCaptions"}
	if !grids.quiet("gridRecent") || grids.quiet("gridSave") || !captions.quiet("indexStatus") || (caller{id: "multiscreen"}).quiet("gridRecent") {
		t.Fatal("only captions and recent grid autosaves should suppress routine logs")
	}
}

func TestSameDirectoryResolvesRelativePaths(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	if err := os.Mkdir("plug ins", 0o755); err != nil {
		t.Fatal(err)
	}
	if !sameDirectory("plug ins", filepath.Join(root, "plug ins")) {
		t.Fatal("a relative plugin folder must match its absolute path")
	}
	if sameDirectory(root, filepath.Join(root, "plug ins")) || sameDirectory(root, filepath.Join(root, "missing")) {
		t.Fatal("different or missing folders must not match")
	}
}

func TestCallerRouting(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	parent := filepath.Join(t.TempDir(), "source ü", "nested")
	root := filepath.Join(parent, hubID)
	bin := root
	if runtime.GOOS != "windows" {
		bin = filepath.Join(root, "bin")
	}
	if err := os.MkdirAll(bin, 0755); err != nil {
		t.Fatal(err)
	}
	t.Chdir(parent)
	exe := filepath.Join(bin, "dirty-plugins-hub")
	for _, id := range []string{"dirtyStats", "dirtyTasks", "dirtyCaptions", "dirtyRank", "extractScenes", "multiscreen"} {
		if err := os.Mkdir(id, 0755); err != nil {
			t.Fatal(err)
		}
		from, err := locate(id, exe)
		if err != nil || from.id != id || !sameDirectory(from.root, root) {
			t.Fatalf("%s: %+v %v", id, from, err)
		}
		// A sibling may not select hub operations even with the hub's ID in args.
		req := protocol.Request{Args: map[string]any{"pluginId": hubID, "settings": map[string]any{}}}
		want := "Update DirtyPlugins"
		if _, ported := backends[id]; ported {
			want = "Unsupported"
		}
		if _, err := dispatch("setSettings", req, from); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%s: %v", id, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "dirty_plugins.sqlite3")); !os.IsNotExist(err) {
		t.Fatalf("sibling opened hub storage: %v", err)
	}
	for _, dir := range []string{"", parent, "missing", filepath.Join(root, "dirtyStats")} {
		if _, err := locate(dir, exe); err == nil || strings.Contains(err.Error(), parent) {
			t.Errorf("caller %q: %v", dir, err)
		}
	}
	if _, err := locate(root, filepath.Join(parent, "stray")); err == nil || !strings.Contains(err.Error(), "stray dirty-plugins-hub") {
		t.Fatalf("stray executable: %v", err)
	}
	from, err := locate(root, exe)
	if err != nil || from.id != hubID {
		t.Fatal(from, err)
	}
	for _, v := range []any{nil, true, "1", json.Number("0"), json.Number("1.2"), json.Number("3")} {
		if _, err := dispatch("getAllSettings", protocol.Request{Args: map[string]any{"backendVersion": v}}, from); err == nil {
			t.Errorf("accepted backendVersion %v", v)
		}
	}
	for id := range backends {
		if !hub.Managed(id) {
			t.Errorf("undeclared backend %s", id)
		}
	}
	result, err := dispatch("getAllSettings", protocol.Request{Args: map[string]any{"backendVersion": json.Number("1")}}, from)
	if err != nil || result.(map[string]any)["backendVersions"].(map[string]int)[hubID] != 2 {
		t.Fatal(result, err)
	}
	alias := filepath.Join(t.TempDir(), "link")
	if os.Symlink(parent, alias) == nil {
		if _, err := locate(filepath.Join(alias, "dirtyStats"), exe); err != nil {
			t.Fatal(err)
		}
	}
}
