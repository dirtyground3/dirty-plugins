package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

// launcher is a plugins folder with the hub's shell launcher, on a pretended system.
type launcher struct {
	*testing.T
	shell, plugins, tools string
	needed                *regexp.Regexp // how the hub's page finds the package to install
}

func newLauncher(t *testing.T) launcher {
	shell, err := exec.LookPath("sh")
	if err != nil {
		t.Skip("needs a POSIX shell")
	}
	page, err := os.ReadFile("../../../../plugins/DirtyPlugins/src/program.ts")
	if err != nil {
		t.Fatal(err)
	}
	needed := regexp.MustCompile(`(?m)^const NEEDED = /(.+)/;\r?$`).FindSubmatch(page)
	if needed == nil {
		t.Fatal("program.ts no longer says how it finds the package")
	}
	base := t.TempDir()
	l := launcher{t, shell, filepath.Join(base, "plug ins ü"), filepath.Join(base, "tools"), regexp.MustCompile(string(needed[1]))}
	l.copyTo(filepath.Join(l.plugins, "dirtyPlugins"))
	l.write(filepath.Join(l.plugins, "dirtyPlugins", "dirtyPlugins.yml"), "name: DirtyPlugins\n")
	l.write(filepath.Join(l.plugins, "dirtyPlugins", "program-version"), "200\n")
	l.system("Linux", "x86_64")
	return l
}

func (l launcher) write(path, contents string) {
	l.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		l.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o755); err != nil {
		l.Fatal(err)
	}
}

func (l launcher) copyTo(folder string) {
	l.Helper()
	script, err := os.ReadFile("../../launcher/dirty-plugins-hub")
	if err != nil {
		l.Fatal(err)
	}
	l.write(filepath.Join(folder, "dirty-plugins-hub"), string(script))
}

func (l launcher) system(name, machine string) {
	l.Helper()
	l.write(filepath.Join(l.tools, "uname"), "#!/bin/sh\n[ \"$1\" = -m ] && echo "+machine+" || echo "+name+"\n")
}

// install adds a program that fails without a request, as the real one does.
func (l launcher) install(name, version string) {
	l.Helper()
	l.write(filepath.Join(l.plugins, name, "dirty-plugins-hub"), "#!/bin/sh\nrequest=$(cat)\necho \""+name+" $# $request\"\n[ -n \"$request\" ]\n")
	l.write(filepath.Join(l.plugins, name, "version"), version)
}

// launch starts the launcher as Stash does: by its path from the calling plugin, with the request on stdin.
func (l launcher) launch(folder, command string) (stdout, stderr string, err error) {
	l.Helper()
	var out, log strings.Builder
	process := exec.Command(l.shell, "-c", `PATH="$(cd "$1" && pwd):$PATH"; shift; exec "$@"`, "sh",
		filepath.ToSlash(l.tools), filepath.ToSlash(folder)+"/"+command, "one argument")
	process.Stdin, process.Stdout, process.Stderr = strings.NewReader("request"), &out, &log
	err = process.Run()
	return strings.TrimSpace(out.String()), log.String(), err
}

func (l launcher) fromPlugin() (stdout, stderr string, err error) {
	l.Helper()
	caller := filepath.Join(l.plugins, "dirtyRank")
	if err := os.MkdirAll(caller, 0o755); err != nil {
		l.Fatal(err)
	}
	return l.launch(caller, "../dirtyPlugins/dirty-plugins-hub")
}

// refused checks a failed call and the package its message asks the page to install, if any.
func (l launcher) refused(stdout, stderr string, err error, text, install string) {
	l.Helper()
	var answer struct{ Error string }
	if err == nil || json.Unmarshal([]byte(stdout), &answer) != nil {
		l.Fatalf("answered %q, %v; %s", stdout, err, stderr)
	}
	if !strings.Contains(answer.Error, text) || !strings.Contains(stderr, answer.Error) || strings.Contains(answer.Error, "plug ins") {
		l.Errorf("message %q, log %q; want %q", answer.Error, stderr, text)
	}
	asked := ""
	if match := l.needed.FindStringSubmatch(answer.Error); match != nil {
		asked = match[1]
	}
	if asked != install {
		l.Errorf("%q asks for %q, want %q", answer.Error, asked, install)
	}
}

func TestLauncherRunsThisSystemsProgram(t *testing.T) {
	l := newLauncher(t)
	for _, c := range [][3]string{{"Linux", "x86_64", "linux-amd64"}, {"Linux", "aarch64", "linux-arm64"},
		{"Darwin", "x86_64", "darwin-amd64"}, {"Darwin", "arm64", "darwin-arm64"}} {
		name := "program-dirtyPlugins-" + c[2]
		l.system(c[0], c[1])
		stdout, stderr, err := l.fromPlugin()
		l.refused(stdout, stderr, err, "still needs its program", name)
		l.install(name, "200\n")
		if stdout, stderr, err := l.fromPlugin(); err != nil || stdout != name+" 1 request" {
			t.Errorf("%s: %q, %v; %s", name, stdout, err, stderr)
		}
	}
}

func TestLauncherAsksAgainForAnOldProgram(t *testing.T) {
	l := newLauncher(t)
	const name = "program-dirtyPlugins-linux-amd64"
	for _, version := range []string{"199\n", ""} {
		l.install(name, version)
		stdout, stderr, err := l.fromPlugin()
		l.refused(stdout, stderr, err, "needs a newer program", name)
	}
	l.install(name, "201\n")
	if stdout, stderr, err := l.fromPlugin(); err != nil {
		t.Errorf("a newer program: %q, %v; %s", stdout, err, stderr)
	}
}

// Installing the program again would not help with these, so none is asked for.
func TestLauncherNamesProblemsAnInstallCannotFix(t *testing.T) {
	l := newLauncher(t)
	const name = "program-dirtyPlugins-linux-amd64"
	l.install(name, "200\n")
	l.system("Linux", "riscv64")
	stdout, stderr, err := l.fromPlugin()
	l.refused(stdout, stderr, err, "no program for this system (Linux riscv64)", "")
	l.system("Linux", "x86_64")
	stray := filepath.Join(filepath.Dir(l.plugins), "work")
	l.copyTo(stray)
	stdout, stderr, err = l.launch(stray, "dirty-plugins-hub")
	l.refused(stdout, stderr, err, "stray dirty-plugins-hub", "")
}

func TestLauncherRestoresALostExecutePermission(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows files have no execute permission")
	}
	l := newLauncher(t)
	const name = "program-dirtyPlugins-linux-amd64"
	l.install(name, "200\n")
	if err := os.Chmod(filepath.Join(l.plugins, name, "dirty-plugins-hub"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Stash may not change a file that belongs to another account.
	chmod := filepath.Join(l.tools, "chmod")
	l.write(chmod, "#!/bin/sh\nexit 1\n")
	stdout, stderr, err := l.fromPlugin()
	l.refused(stdout, stderr, err, "is not executable", "")
	if err := os.Remove(chmod); err != nil {
		t.Fatal(err)
	}
	// Trying the program first leaves the request for the real call.
	if stdout, stderr, err := l.fromPlugin(); err != nil || stdout != name+" 1 request" {
		t.Errorf("%q, %v; %s", stdout, err, stderr)
	}
}
