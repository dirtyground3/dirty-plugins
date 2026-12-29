package main

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

const asProgram = "DIRTY_PLUGINS_TEST_PROGRAM"

// The test binary stands in for the program, so its whole call can be tested.
func TestMain(m *testing.M) {
	if os.Getenv(asProgram) != "" {
		main()
	}
	os.Exit(m.Run())
}

// installed is a plugins folder with the program where this system has it.
type installed struct {
	*testing.T
	plugins, program string
}

type answer struct {
	code          int
	output, error string
	log           string
}

func newInstalled(t *testing.T) installed {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	t.Setenv(asProgram, "1")
	plugins := filepath.Join(t.TempDir(), "private ü")
	program := filepath.Join(programDir(plugins), "dirty-plugins-hub")
	if runtime.GOOS == "windows" {
		program += ".exe"
	}
	for _, folder := range []string{filepath.Join(plugins, hubID), filepath.Dir(program)} {
		if err := os.MkdirAll(folder, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	from, err := os.Open(self)
	if err != nil {
		t.Fatal(err)
	}
	defer from.Close()
	to, err := os.OpenFile(program, os.O_CREATE|os.O_WRONLY, 0o755)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(to, from); err != nil {
		t.Fatal(err)
	}
	if err := to.Close(); err != nil {
		t.Fatal(err)
	}
	return installed{t, plugins, program}
}

// call sends one request as Stash does, for the plugin in folder.
func (i installed) call(folder, args string) answer {
	i.Helper()
	dir, _ := json.Marshal(folder)
	var stdout, stderr strings.Builder
	process := exec.Command(i.program)
	process.Stdin = strings.NewReader(`{"server_connection":{"PluginDir":` + string(dir) + `},"args":` + args + `}`)
	process.Stdout, process.Stderr = &stdout, &stderr
	process.Run()
	var envelope struct{ Output, Error string }
	if err := json.Unmarshal([]byte(stdout.String()), &envelope); err != nil {
		i.Errorf("%s answered %q: %v; %s", args, stdout.String(), err, stderr.String())
	}
	return answer{process.ProcessState.ExitCode(), envelope.Output, envelope.Error, stderr.String()}
}

func (i installed) hub(args string) answer {
	i.Helper()
	return i.call(filepath.Join(i.plugins, hubID), args)
}

func TestProgramAnswersAndLogsEachCall(t *testing.T) {
	i := newInstalled(t)
	const grid = `"name":"Evening ü","rows":1,"columns":2,"data":"{}"`
	saved := i.hub(`{"mode":"gridSave",` + grid + `}`)
	if saved.code != 0 || !strings.Contains(saved.output, "Evening") || !strings.Contains(saved.log, "\x01d\x02dirtyPlugins backend finished: mode=gridSave") {
		t.Errorf("saved = %+v", saved)
	}
	// The player repeats its autosave, so the log hears of it only when it fails.
	if autosave := i.hub(`{"mode":"gridRecent","keep":5,` + grid + `}`); autosave.code != 0 || autosave.log != "" {
		t.Errorf("autosave = %+v", autosave)
	}
	if refused := i.hub(`{"mode":"gridDelete"}`); refused.code != 1 || refused.error != "Unknown saved grid" || !strings.Contains(refused.log, "\x01e\x02") {
		t.Errorf("refused = %+v", refused)
	}
	stray := i.call(filepath.Join(i.plugins, "missing", hubID), `{"mode":"getAllSettings"}`)
	if stray.code != 1 || stray.error == "" || strings.Contains(stray.error+stray.log, "private") {
		t.Errorf("a call from elsewhere = %+v", stray)
	}
	if err := os.WriteFile(filepath.Join(i.plugins, hubID, "dirty_plugins.sqlite3"), []byte("no database"), 0o600); err != nil {
		t.Fatal(err)
	}
	broken := i.hub(`{"mode":"gridList"}`)
	if broken.code != 1 || broken.error != "DirtyMultiscreen could not use its saved grids" || !strings.Contains(broken.log, "not a database") {
		t.Errorf("broken = %+v", broken)
	}
}

// Two tabs that save settings at once: one wins, the other is told to reload.
func TestProgramsSavingAtOnceKeepOneWinner(t *testing.T) {
	i := newInstalled(t)
	i.hub(`{"mode":"getAllSettings"}`)
	var answers [4]answer
	var wait sync.WaitGroup
	for n := range answers {
		wait.Go(func() {
			answers[n] = i.hub(`{"mode":"setSettings","pluginId":"dirtyRank","settings":{"a":1},"expectedRevision":0}`)
		})
	}
	wait.Wait()
	won := 0
	for _, a := range answers {
		if a.code == 0 {
			won++
		} else if !strings.Contains(a.error, "changed in another session") {
			t.Errorf("a save failed with %+v", a)
		}
	}
	if won != 1 {
		t.Errorf("%d saves won", won)
	}
}
