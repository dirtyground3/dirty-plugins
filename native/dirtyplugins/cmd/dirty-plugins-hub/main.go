// Command dirty-plugins-hub serves a single Stash raw plugin request.
package main

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/captions"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/extractor"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/hub"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/rank"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/tasks"
)

const hubID = "dirtyPlugins"

// Stash sets PluginDir from the manifest. args.pluginId is only a settings target.
type caller struct {
	id, root string
	log      io.Writer
	ctx      context.Context
}

// Routine player polls, timed autosaves and DirtyTasks, whose hooks run once
// per changed scene, only log failures.
func (c caller) quiet(mode string) bool {
	return c.id == captions.PluginID || c.id == tasks.PluginID || c.id == hubID && mode == "gridRecent"
}

type backend struct {
	version     int
	defaultMode string
	run         func(mode string, request protocol.Request, from caller) (any, error)
	exitCode    func(output any) int // nil: a written result exits 0
}

// Only advertise implemented handlers. Each sibling can evolve independently.
var backends = map[string]backend{
	hubID: {2, "getAllSettings", func(mode string, request protocol.Request, from caller) (any, error) {
		return hub.Run(mode, request, from.root)
	}, nil},
	tasks.PluginID: {1, "", func(mode string, request protocol.Request, from caller) (any, error) {
		return tasks.Run(mode, request, from.root, from.log)
	}, tasks.ExitCode},
	rank.PluginID: {1, "record", func(mode string, request protocol.Request, from caller) (any, error) {
		return rank.Run(mode, request, from.root, from.log)
	}, nil},
	captions.PluginID: {1, "", func(mode string, request protocol.Request, from caller) (any, error) {
		return captions.Run(from.ctx, mode, request, from.root, from.log)
	}, nil},
	extractor.PluginID: {1, "copy", func(mode string, request protocol.Request, from caller) (any, error) {
		return extractor.Run(from.ctx, mode, request, from.root, from.log)
	}, nil},
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == mediaWorkerArg {
		os.Exit(serveMediaWorker())
	}
	os.Exit(serve(context.Background(), os.Stdin, os.Stdout, os.Stderr, false))
}

func serve(ctx context.Context, stdin io.Reader, stdout, stderr io.Writer, worker bool) int {
	started := time.Now()
	request, err := protocol.ReadRequest(stdin)
	var from caller
	var executable string
	if err == nil {
		var lookupErr error
		executable, lookupErr = os.Executable()
		if lookupErr != nil {
			err = errors.New("DirtyPlugins could not locate its executable")
		} else {
			dir := request.ServerConnection.PluginDir
			from, err = locate(dir, executable)
			from.log, from.ctx = stderr, ctx

		}
	}
	mode := "unknown"
	if err == nil && !worker {
		checkSchedules(from, request.ServerConnection)
		if needsMediaWorker(from.id, request) {
			code, workerErr := superviseMedia(executable, request, stdout, stderr)
			if workerErr == nil {
				return code
			}
			err = workerErr
		}
	}
	if err == nil && worker && !needsMediaWorker(from.id, request) {
		err = errors.New("The media worker requires a media operation")
	}

	if err == nil {
		mode = cmp.Or(request.Mode, backends[from.id].defaultMode)
		// Both lines only help to find a call that is slow or hangs.
		if !from.quiet(mode) {
			protocol.Log(stderr, 'd', from.id+" backend started: mode="+mode)
		}
		var output any
		output, err = run(mode, request, from)
		if err == nil {
			if err = protocol.WriteOutput(stdout, output); err == nil {
				if !from.quiet(mode) {
					protocol.Log(stderr, 'd', fmt.Sprintf("%s backend finished: mode=%s in %dms", from.id, mode, time.Since(started).Milliseconds()))
				}
				if exit := backends[from.id].exitCode; exit != nil {
					return exit(output)
				}
				return 0
			}
		}
	}
	protocol.Log(stderr, 'e', fmt.Sprintf("DirtyPlugins failed: caller=%s mode=%s after %dms: %v", from.id, mode, time.Since(started).Milliseconds(), err))
	protocol.WriteError(stdout, protocol.PublicMessage(err))
	return 1
}

func dispatch(mode string, request protocol.Request, from caller) (any, error) {
	handler, ok := backends[from.id]
	if !ok {
		return nil, fmt.Errorf("Update DirtyPlugins to run the %s backend", from.id)
	}
	if minimum := request.BackendVersion; minimum != nil {
		if *minimum < 1 {
			return nil, errors.New("backendVersion must be a positive integer")
		}
		if *minimum > handler.version {
			return nil, fmt.Errorf("Update DirtyPlugins to run the %s backend", from.id)
		}
	}
	if from.log == nil {
		from.log = io.Discard
	}
	if from.ctx == nil {
		from.ctx = context.Background()
	}
	result, err := handler.run(mode, request, from)
	if err == nil && from.id == hubID && mode == "getAllSettings" {
		versions := make(map[string]int, len(backends))
		for id, b := range backends {
			versions[id] = b.version
		}
		result.(map[string]any)["backendVersions"] = versions
	}
	return result, err
}

// Every call, from any plugin, queues the DirtyTasks schedules that are due.
// The common case is one read; a failure never fails the call itself.
// Without DirtyTasks or a database there are no schedules, and none is created.
func checkSchedules(from caller, connection *stash.Connection) {
	if _, err := os.Stat(filepath.Join(filepath.Dir(from.root), tasks.PluginID)); err != nil {
		return
	}
	_, err := storage.WithExistingDatabase(from.root, func(conn *sql.Conn, _ string) (any, error) {
		queued, err := tasks.CheckDue(conn, connection)
		if len(queued) > 0 {
			protocol.Log(from.log, 'i', "DirtyTasks queued its scheduled "+strings.Join(queued, ", ")+".")
		}
		return nil, err
	})
	if err != nil {
		protocol.Log(from.log, 'w', "DirtyTasks schedule check: "+err.Error())
	}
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
	if !sameDirectory(filepath.Dir(executable), programDir(filepath.Dir(path))) {
		return caller{}, errors.New("Stash started a stray dirty-plugins-hub outside the DirtyPlugins folder. Check the package layout and Stash's working directory or PATH")
	}
	return caller{id: id, root: root}, nil
}

// programDir is where this system's program belongs: Windows' ships with the hub, every other
// system's is a package beside it.
func programDir(plugins string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(plugins, hubID)
	}
	return filepath.Join(plugins, "program-"+hubID+"-"+runtime.GOOS+"-"+runtime.GOARCH)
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

func needsMediaWorker(id string, request protocol.Request) bool {
	if id == extractor.PluginID {
		return true
	}
	return id == captions.PluginID && (request.Mode == "captions" || request.Mode == "indexWorker")
}
