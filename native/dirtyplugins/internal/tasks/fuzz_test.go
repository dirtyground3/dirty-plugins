package tasks

import (
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

// checkName fails for a name that Windows, the strictest system, does not accept.
func checkName(t *testing.T, name string, most int) {
	t.Helper()
	switch {
	case name == "" || name == "." || name == "..":
		t.Errorf("%q names no file", name)
	case invalidPathChars.MatchString(name):
		t.Errorf("%q has a character a name cannot have", name)
	case strings.HasSuffix(name, ".") || strings.HasSuffix(name, " "):
		t.Errorf("%q ends in a dot or space", name)
	case reservedNames[strings.ToUpper(strings.TrimSuffix(name, ".mp4"))]:
		t.Errorf("%q is a device on Windows", name)
	case utf8.RuneCountInString(name) > most:
		t.Errorf("%q is longer than %d characters", name, most)
	}
}

// Whatever a scene is called, its new folder stays inside the source and every name is valid.
func FuzzOrganizedNames(f *testing.F) {
	f.Add("Beach Day", "Studio", "{date} - {studio} - {title}", uint8(180))
	f.Add("../../Windows", "..", "{title}", uint8(16))
	f.Add("CON", "nul.", "{title}", uint8(40))
	f.Add("a/b\\c:d*e?", " . ", "({title}) [{studio}] {unknown}", uint8(255))
	f.Add("👩‍👩‍👧 é\u2028\x1f", "\u3000", "{title}.{extension}", uint8(20))
	f.Fuzz(func(t *testing.T, title, studio, pattern string, length uint8) {
		// Stash's answers and the settings are decoded from JSON, so they are valid UTF-8.
		title, studio, pattern = strings.ToValidUTF8(title, ""), strings.ToValidUTF8(studio, ""), strings.ToValidUTF8(pattern, "")
		scene := organizationScene{ID: "7", Title: title, Date: "2026-12-28"}
		scene.Studio = &struct {
			Name         string `json:"name"`
			ParentStudio *struct {
				Name string `json:"name"`
			} `json:"parent_studio"`
		}{Name: studio}
		file := sceneFile{ID: "9", Path: filepath.FromSlash("/library/clip.mp4"), Basename: "clip.mp4"}
		root := filepath.FromSlash("/library")
		variables := sceneVariables(file, root, sceneTemplateVariables(scene, ", "))

		// A folder level with these characters is refused when the settings are saved.
		levels := []string{"{studio}", invalidPathChars.ReplaceAllString(pattern, ""), "{title}"}
		if folder := renderFolder(root, levels, variables); folder.err == "" {
			inside, err := filepath.Rel(root, folder.value)
			names := strings.Split(inside, string(filepath.Separator))
			if err != nil || len(names) != len(levels) {
				t.Fatalf("%q is not %d folders below %q", folder.value, len(levels), root)
			}
			for _, name := range names {
				checkName(t, name, 240)
			}
		}
		chosen, most := 0, maxFilename
		if length > 0 {
			chosen = max(minFilename, int(length))
			most = chosen
		}
		for _, goos := range []string{"windows", "linux"} {
			name := renderFilename(file.Basename, pattern, variables, filenameLimit(goos, chosen, root))
			if name.err != "" || name.value == file.Basename {
				continue
			}
			checkName(t, name.value, most)
			if !strings.HasSuffix(name.value, ".mp4") {
				t.Errorf("%q lost its extension", name.value)
			}
			if goos == "linux" && len(name.value) > maxFilename {
				t.Errorf("%q takes %d bytes", name.value, len(name.value))
			}
		}
	})
}
