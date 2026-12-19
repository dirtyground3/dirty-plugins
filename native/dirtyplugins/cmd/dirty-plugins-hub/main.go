// Command dirty-plugins-hub serves a single Stash raw plugin request.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/hub"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

const hubID = "dirtyPlugins"

// Stash sets PluginDir from the manifest. args.pluginId is only a settings target.
type caller struct {
	id, root string
}

// Routine player polls and timed autosaves only log failures.
func (c caller) quiet(mode string) bool {
	return c.id == "dirtyCaptions" || c.id == "multiscreen" && mode == "gridRecent"
}

type backend struct {
	version     int
	defaultMode string
	run         func(string, protocol.Request, string) (any, error)
}

// Only advertise implemented handlers. Each sibling can evolve independently.
var backends = map[string]backend{
	hubID: {1, "getAllSettings", hub.Run},
}

func main() {
	if auxiliary() {
		return
	}
	os.Exit(serve(os.Stdin, os.Stdout, os.Stderr))
}

func serve(stdin io.Reader, stdout, stderr io.Writer) int {
	started := time.Now()
	request, err := protocol.ReadRequest(stdin)
	var from caller
	if err == nil {
		executable, lookupErr := os.Executable()
		if lookupErr != nil {
			err = errors.New("DirtyPlugins could not locate its executable")
		} else {
			dir, _ := request.ServerConnection["PluginDir"].(string)
			from, err = locate(dir, executable)
		}
	}
	mode := "unknown"
	if err == nil {
		mode = request.Mode(backends[from.id].defaultMode)
		if !from.quiet(mode) {
			protocol.Log(stderr, 'i', from.id+" backend started: mode="+mode)
		}
		var output any
		output, err = run(mode, request, from)
		if err == nil {
			if err = protocol.WriteOutput(stdout, output); err == nil {
				if !from.quiet(mode) {
					protocol.Log(stderr, 'i', fmt.Sprintf("%s backend finished: mode=%s in %dms", from.id, mode, time.Since(started).Milliseconds()))
				}
				return 0
			}
		}
	}
	protocol.Log(stderr, 'e', fmt.Sprintf("DirtyPlugins failed: caller=%s mode=%s after %dms: %v", from.id, mode, time.Since(started).Milliseconds(), err))
	protocol.WriteError(stdout, err.Error())
	return 1
}

func dispatch(mode string, request protocol.Request, from caller) (any, error) {
	handler, ok := backends[from.id]
	if !ok {
		return nil, fmt.Errorf("Update DirtyPlugins to run the %s backend", from.id)
	}
	if minimum, supplied := request.Args["backendVersion"]; supplied {
		number, valid := minimum.(json.Number)
		version, err := strconv.Atoi(string(number))
		if !valid || err != nil || version < 1 {
			return nil, errors.New("backendVersion must be a positive integer")
		}
		if version > handler.version {
			return nil, fmt.Errorf("Update DirtyPlugins to run the %s backend", from.id)
		}
	}
	result, err := handler.run(mode, request, from.root)
	if err == nil && from.id == hubID && mode == "getAllSettings" {
		versions := make(map[string]int, len(backends))
		for id, b := range backends {
			versions[id] = b.version
		}
		result.(map[string]any)["backendVersions"] = versions
	}
	return result, err
}

// Resolve relative paths before checking identity. The caller and the hub must
// be siblings under the same package source, even when Stash runs elsewhere.
func locate(dir, executable string) (caller, error) {
	if dir == "" {
		return caller{}, errors.New("Stash did not pass the calling plugin folder")
	}
	path, err := filepath.Abs(dir)
	if err != nil {
		return caller{}, errors.New("Invalid calling plugin folder")
	}
	id := filepath.Base(path)
	info, err := os.Stat(path)
	if !hub.Managed(id) || err != nil || !info.IsDir() {
		return caller{}, errors.New("Unknown or missing Dirty plugin folder. Install the plugins together from the same source")
	}
	root := filepath.Join(filepath.Dir(path), hubID)
	want := root
	if runtime.GOOS != "windows" {
		want = filepath.Join(root, "bin")
	}
	if !sameDirectory(filepath.Dir(executable), want) {
		return caller{}, errors.New("Stash started a stray dirty-plugins-hub outside the DirtyPlugins folder. Check the package layout and Stash's working directory or PATH")
	}
	return caller{id, root}, nil
}

// sameDirectory compares the directories themselves, so relative plugin paths, symlinks
// and case-insensitive volumes need no string rules.
func sameDirectory(a, b string) bool {
	first, err := os.Stat(a)
	if err != nil {
		return false
	}
	second, err := os.Stat(b)
	return err == nil && os.SameFile(first, second)
}
