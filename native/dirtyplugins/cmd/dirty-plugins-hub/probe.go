//go:build hubprobe

package main

import (
	"database/sql"
	"io"
	"os"
	"runtime"
	"slices"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/tasks"
)

// Version identifies the probe build; the install test sets it with -ldflags -X.
var Version = "dev"

// Record each automation plan and run its backup, if any, on the fixture.
func init() {
	perform := tasks.Perform
	tasks.Perform = func(conn *sql.Conn, path string, connection *stash.Connection, plan tasks.Plan, log io.Writer) (any, error) {
		err := storage.Write(conn, func() error {
			var runs []tasks.Plan
			if err := storage.Metadata(conn, "dirtyTasks.probe", "runs", &runs); err != nil {
				return err
			}
			return storage.PutMetadata(conn, "dirtyTasks.probe", "runs", append(runs, plan))
		})
		if err != nil || !slices.Contains(plan.Actions, "backup") {
			return plan, err
		}
		plan.Actions = []string{"backup"}
		return perform(conn, path, connection, plan, log)
	}
}

func run(mode string, request protocol.Request, from caller) (any, error) {
	switch mode {
	case "automationRuns":
		return storage.WithDatabase(from.root, func(conn *sql.Conn, _ string) (any, error) {
			runs := []tasks.Plan{}
			return runs, storage.Metadata(conn, "dirtyTasks.probe", "runs", &runs)
		})
	case "probe":
		return probe(request, from)
	case "sleep":
		// Holds the executable open so the install test can update the package meanwhile.
		var args struct{ Seconds float64 }
		if err := request.Decode(&args); err != nil {
			return nil, err
		}
		time.Sleep(time.Duration(args.Seconds * float64(time.Second)))
		return probe(request, from)
	default:
		return dispatch(mode, request, from)
	}
}

func probe(request protocol.Request, from caller) (any, error) {
	executable, err := os.Executable()
	if err != nil {
		return nil, err
	}
	working, _ := os.Getwd()
	sqliteVersion, err := sqliteVersion()
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"backend":          "go",
		"version":          Version,
		"goos":             runtime.GOOS,
		"goarch":           runtime.GOARCH,
		"executable":       executable,
		"arguments":        os.Args[1:],
		"caller":           from.id,
		"hubRoot":          from.root,
		"workingDirectory": working,
		"pluginDir":        request.ServerConnection.PluginDir,
		"sqlite":           sqliteVersion,
		"pid":              os.Getpid(),
		"localTime":        time.Now().Format("2006-01-02T15:04:05"),
	}, nil
}

func sqliteVersion() (string, error) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return "", err
	}
	defer db.Close()
	var version string
	err = db.QueryRow("select sqlite_version()").Scan(&version)
	return version, err
}
