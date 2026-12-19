package hub

import (
	"errors"
	"testing"
)

func TestVolumeLocationMeasuresTheResolvedTarget(t *testing.T) {
	notMapped := func(string) (string, error) { return "", errors.New("not a network drive") }
	mapped := func(drive string) (string, error) {
		if drive == "Z:" {
			return `\\nas\Media`, nil
		}
		return notMapped(drive)
	}
	for _, test := range []struct {
		name, path string
		directory  bool
		network    func(string) (string, error)
		want       sourceVolume
	}{
		{"mounted volume", `\\?\Volume{1234}\media`, true, notMapped,
			sourceVolume{`\\?\volume{1234}`, `\\?\Volume{1234}\media`}},
		// A file, or a file symlink resolved to another volume, is measured at its target's folder.
		{"file target", `\\?\Volume{5678}\media\clip.mp4`, false, notMapped,
			sourceVolume{`\\?\volume{5678}`, `\\?\Volume{5678}\media`}},
		{"share", `\\?\UNC\nas\Media\films`, true, notMapped,
			sourceVolume{`\\nas\media`, `\\?\UNC\nas\Media\films`}},
		// A mapped drive and the share behind it are one volume.
		{"mapped drive", `\\?\Z:\films`, true, mapped,
			sourceVolume{`\\nas\media`, `\\?\UNC\nas\Media\films`}},
		{"local drive", `\\?\C:\media`, true, notMapped,
			sourceVolume{`\\?\c:`, `\\?\C:\media`}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := volumeLocation(test.path, test.directory, test.network); got != test.want {
				t.Fatalf("volumeLocation(%q) = %#v, want %#v", test.path, got, test.want)
			}
		})
	}
}

func TestExtendedVolumePath(t *testing.T) {
	for path, want := range map[string]string{
		`C:\media`:            `\\?\C:\media`,
		`\\nas\Media\films`:   `\\?\UNC\nas\Media\films`,
		`\\?\Volume{1}\media`: `\\?\Volume{1}\media`,
	} {
		if got := extendedVolumePath(path); got != want {
			t.Errorf("extendedVolumePath(%q) = %q, want %q", path, got, want)
		}
	}
}
