package hub

import "errors"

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

func sourceCapacity(raw any) (capacityResult, error) {
	list, ok := raw.([]any)
	if !ok {
		return capacityResult{}, errors.New("Source paths must be a list of nonempty strings")
	}
	paths := make([]string, len(list))
	for i, value := range list {
		path, ok := value.(string)
		if !ok || path == "" {
			return capacityResult{}, errors.New("Source paths must be a list of nonempty strings")
		}
		paths[i] = path
	}
	return capacities(paths, identifyVolume, readVolumeCapacity), nil
}

// Keep source order and report partial results when a source is inaccessible.
func capacities(paths []string, identify func(string) (sourceVolume, error), usage func(string) (uint64, error)) capacityResult {
	result := capacityResult{Volumes: []volumeCapacity{}, Errors: []capacityError{}}
	seen := make(map[string]bool)
	volumes := make(map[string]int)
	for _, path := range paths {
		if seen[path] {
			continue
		}
		seen[path] = true
		volume, err := identify(path)
		if err == nil {
			if i, ok := volumes[volume.id]; ok {
				result.Volumes[i].Sources = append(result.Volumes[i].Sources, path)
				continue
			}
			var total uint64
			total, err = usage(volume.path)
			if err == nil {
				volumes[volume.id] = len(result.Volumes)
				result.Volumes = append(result.Volumes, volumeCapacity{[]string{path}, total})
				result.Total += total
				continue
			}
		}
		result.Errors = append(result.Errors, capacityError{path, err.Error()})
	}
	return result
}
