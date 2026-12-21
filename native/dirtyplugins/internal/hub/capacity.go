package hub

import (
	"errors"
	"slices"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/disk"
)

type volumeCapacity struct {
	Sources []string `json:"sources"`
	Total   uint64   `json:"total"`
}

type capacityError struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}

type capacityResult struct {
	Total   uint64           `json:"total"`
	Volumes []volumeCapacity `json:"volumes"`
	Errors  []capacityError  `json:"errors"`
}

type sourceVolume struct {
	id   string
	path string
}

func sourceCapacity(paths []string) (capacityResult, error) {
	if paths == nil || slices.Contains(paths, "") {
		return capacityResult{}, errors.New("Source paths must be a list of nonempty strings")
	}
	// Keep source order and report partial results when a source is inaccessible.
	result := capacityResult{Volumes: []volumeCapacity{}, Errors: []capacityError{}}
	seen := make(map[string]bool)
	volumes := make(map[string]int)
	for _, path := range paths {
		if seen[path] {
			continue
		}
		seen[path] = true
		volume, err := identifyVolume(path)
		if err == nil {
			if i, ok := volumes[volume.id]; ok {
				result.Volumes[i].Sources = append(result.Volumes[i].Sources, path)
				continue
			}
			var total uint64
			total, _, err = disk.Usage(volume.path)
			if err == nil {
				volumes[volume.id] = len(result.Volumes)
				result.Volumes = append(result.Volumes, volumeCapacity{[]string{path}, total})
				result.Total += total
				continue
			}
		}
		result.Errors = append(result.Errors, capacityError{path, err.Error()})
	}
	return result, nil
}
