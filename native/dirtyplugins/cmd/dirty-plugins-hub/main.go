// Command dirty-plugins-hub serves a single Stash raw plugin request.
package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

func main() {
	os.Exit(serve(os.Stdin, os.Stdout, os.Stderr, os.Args[1:]))
}

func serve(stdin io.Reader, stdout, stderr io.Writer, args []string) int {
	started := time.Now()
	request, err := protocol.ReadRequest(stdin)
	mode := "unknown"
	if err == nil {
		mode = request.Mode("getAllSettings")
		protocol.Log(stderr, 'i', "DirtyPlugins backend started: mode="+mode)
		err = checkLocation(args, stderr)
	}
	if err == nil {
		var output any
		output, err = run(mode, request, args)
		if err == nil {
			protocol.Log(stderr, 'i', fmt.Sprintf("DirtyPlugins backend finished: mode=%s in %dms", mode, time.Since(started).Milliseconds()))
			if err = protocol.WriteOutput(stdout, output); err == nil {
				return 0
			}
		}
	}
	protocol.Log(stderr, 'e', fmt.Sprintf("DirtyPlugins failed: mode=%s after %dms: %v", mode, time.Since(started).Milliseconds(), err))
	protocol.WriteError(stdout, err.Error())
	return 1
}

// checkLocation refuses to answer from a copy outside the plugin folder. Stash looks the
// manifest command up in its working directory (./name) or on PATH (bare name) before the
// plugin folder, so a stray copy there would otherwise shadow every update.
func checkLocation(args []string, stderr io.Writer) error {
	if len(args) == 0 || args[0] == "" {
		return errors.New("Stash did not pass the DirtyPlugins plugin folder")
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	want := args[0]
	if runtime.GOOS != "windows" {
		want = filepath.Join(want, "bin")
	}
	if !sameDirectory(filepath.Dir(executable), want) {
		protocol.Log(stderr, 'e', "DirtyPlugins: Stash started "+executable+" instead of the hub in "+want)
		return errors.New("Stash started a stray dirty-plugins-hub outside the DirtyPlugins folder. Remove it from Stash's working directory or PATH")
	}
	if runtime.GOOS == "windows" {
		removeStaleExecutables(executable)
	}
	return nil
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

// Only generated package names are eligible, never an arbitrary user-named copy.
var packagedExecutable = regexp.MustCompile(`(?i)^dirty-plugins-hub-(local|[0-9a-f]{4,64})-[0-9a-f]{12}\.exe$`)

// removeStaleExecutables deletes per-build executables older than this one. Stash cannot
// delete an .exe that a running call holds open and ignores that failure, so an update
// leaves the old one behind. An old build that runs while Stash writes the new package
// sees a newer file and keeps it; one still running stays until a later call.
func removeStaleExecutables(executable string) {
	if !packagedExecutable.MatchString(filepath.Base(executable)) {
		return
	}
	own, err := os.Stat(executable)
	if err != nil {
		return
	}
	directory := filepath.Dir(executable)
	entries, err := os.ReadDir(directory)
	if err != nil {
		return
	}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.Type().IsRegular() || !packagedExecutable.MatchString(name) {
			continue
		}
		path := filepath.Join(directory, name)
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() && !os.SameFile(info, own) && info.ModTime().Before(own.ModTime()) {
			os.Remove(path)
		}
	}
}
