//go:build hubprobe

package main

import (
	"database/sql"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

// Version identifies the probe build; the install test sets it with -ldflags -X.
var Version = "dev"

func run(mode string, request protocol.Request, from caller) (any, error) {
	switch mode {
	case "startListener", "restartListener", "listenerStatus", "listenerLock", "queueAutomation", "checkSchedules", "listenerProbe":
		if from.id == "dirtyTasks" {
			return probeListener(mode, request, from)
		}
		return dispatch(mode, request, from)
	case "probe":
		return probe(request, from)
	case "sleep":
		// Holds the executable open so the install test can update the package meanwhile.
		seconds, _ := strconv.ParseFloat(fmt.Sprint(request.Args["seconds"]), 64)
		time.Sleep(time.Duration(seconds * float64(time.Second)))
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
		"pluginDir":        request.ServerConnection["PluginDir"],
		"sqlite":           sqliteVersion,
		"pid":              os.Getpid(),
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
