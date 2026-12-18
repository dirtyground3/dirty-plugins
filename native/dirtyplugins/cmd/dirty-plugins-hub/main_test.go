package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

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

func TestCheckLocationRefusesAStrayCopy(t *testing.T) {
	var log bytes.Buffer
	err := checkLocation([]string{t.TempDir()}, &log)
	if err == nil || !strings.Contains(err.Error(), "stray dirty-plugins-hub") || !strings.Contains(log.String(), "\x01e\x02") {
		t.Fatalf("checkLocation = %v, log %q", err, log.String())
	}
	if err := checkLocation(nil, &log); err == nil {
		t.Fatal("a missing plugin folder argument must fail")
	}
}

func TestRemoveStaleExecutablesKeepsNewerBuilds(t *testing.T) {
	directory := t.TempDir()
	now := time.Now()
	files := map[string]time.Duration{
		"dirty-plugins-hub-local-000000000001.exe":   -2 * time.Hour,
		"dirty-plugins-hub-abc1234-000000000002.EXE": -time.Hour,
		"dirty-plugins-hub-abc1234-000000000003.exe": 0,
		"dirty-plugins-hub-abc1234-000000000004.exe": time.Hour, // mid-update
		"dirty-plugins-hub-my-backup.exe":            -time.Hour,
		"dirty-plugins-hub.exe":                      -time.Hour,
		"dirty-plugins-hub-go-0":                     -time.Hour,
		"other.exe":                                  -time.Hour,
	}
	for name, age := range files {
		path := filepath.Join(directory, name)
		if err := os.WriteFile(path, nil, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, now.Add(age), now.Add(age)); err != nil {
			t.Fatal(err)
		}
	}
	removeStaleExecutables(filepath.Join(directory, "dirty-plugins-hub-abc1234-000000000003.exe"))
	var left []string
	entries, _ := os.ReadDir(directory)
	for _, entry := range entries {
		left = append(left, entry.Name())
	}
	want := "dirty-plugins-hub-abc1234-000000000003.exe dirty-plugins-hub-abc1234-000000000004.exe " +
		"dirty-plugins-hub-go-0 dirty-plugins-hub-my-backup.exe dirty-plugins-hub.exe other.exe"
	if strings.Join(left, " ") != want {
		t.Fatalf("left %v, want %s", left, want)
	}
}
