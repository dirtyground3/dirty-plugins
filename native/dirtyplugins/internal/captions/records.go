package captions

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"maps"
	"path/filepath"
	"slices"
	"strconv"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	anyField    = "Contains embedded captions"
	textField   = "Contains embedded text captions"
	statusField = "Caption index status"
)

var ownedFields = []string{anyField, textField, statusField}

type stashIdentity struct {
	Size    int64             `json:"size"`
	ModTime string            `json:"mtime"`
	Hashes  map[string]string `json:"hashes"`
}

// StreamFlags are persisted in the legacy flat any and text fields.
type StreamFlags struct {
	Any  bool `json:"any"`
	Text bool `json:"text"`
}

type fileRecord struct {
	*StreamFlags
	Stash       *stashIdentity  `json:"stash"`
	Fingerprint json.RawMessage `json:"fingerprint,omitempty"`
	Failed      bool            `json:"failed,omitempty"`
	Location    string          `json:"location,omitempty"`
}

type sceneRecord struct {
	Files   []string `json:"files"`
	Status  string   `json:"status"`
	Checked float64  `json:"checked"`
}

func (f sceneFile) identity() *stashIdentity {
	if f.Size == nil || f.ModTime == "" {
		return nil
	}
	size, err := f.Size.Int64()
	if err != nil {
		return nil
	}
	hashes := map[string]string{}
	for _, fp := range f.Fingerprints {
		if (fp.Type == "md5" || fp.Type == "oshash") && fp.Value != "" {
			hashes[fp.Type] = fp.Value
		}
	}
	return &stashIdentity{size, f.ModTime, hashes}
}

func matchesContent(a, b *stashIdentity) bool {
	if a == nil || b == nil || a.Size != b.Size || a.ModTime != b.ModTime {
		return false
	}
	for key, hash := range a.Hashes {
		if stored, ok := b.Hashes[key]; ok && hash != stored {
			return false
		}
	}
	return true
}

func sameIdentity(a, b *stashIdentity) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Size == b.Size && a.ModTime == b.ModTime && maps.Equal(a.Hashes, b.Hashes)
}

func digestPath(path string) string {
	hash := sha256.Sum256([]byte(path))
	return hex.EncodeToString(hash[:])
}

func location(path string) string {
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	return digestPath(path)
}

type diskFingerprint struct {
	pathKey string
	fileStat
}

func fingerprint(path string) (diskFingerprint, error) {
	info, err := statMedia(path)
	if err != nil {
		return diskFingerprint{}, err
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return diskFingerprint{}, err
	}
	return diskFingerprint{location(resolved), info}, nil
}

func (d diskFingerprint) json() json.RawMessage {
	// A mixed legacy array. Keep nanoseconds as an integer, even after decoding.
	return json.RawMessage(`["` + d.pathKey + `",` + strconv.FormatInt(d.size, 10) + "," + strconv.FormatInt(d.mtime, 10) + "]")
}

func flags(streams []subtitleStream) StreamFlags {
	return StreamFlags{Any: len(streams) > 0, Text: slices.ContainsFunc(streams, func(s subtitleStream) bool {
		return slices.Contains(textCodecs, s.Codec)
	})}
}

func (r indexStore) file(id string) (*fileRecord, error) {
	var value *fileRecord
	err := storage.Metadata(r.conn, filesNamespace, id, &value)
	return value, err
}

func validRecord(f sceneFile, id *stashIdentity, record *fileRecord) bool {
	return record != nil && matchesContent(id, record.Stash) &&
		((record.Failed && record.Location == location(f.Path)) || (!record.Failed && record.StreamFlags != nil))
}

// Refresh newly available content hashes without statting or reprobing media.
// Re-read inside the write transaction so a concurrent probe is not undone.
func (r indexStore) cached(f sceneFile, record *fileRecord) (*fileRecord, error) {
	identity := f.identity()
	if !validRecord(f, identity, record) {
		return nil, nil
	}
	if sameIdentity(record.Stash, identity) {
		return record, nil
	}
	var current *fileRecord
	err := storage.Write(r.conn, func() error {
		var err error
		current, err = r.file(f.ID)
		if err != nil {
			return err
		}
		if !validRecord(f, identity, current) {
			current = nil
			return nil
		}
		current.Stash = identity
		return storage.PutMetadata(r.conn, filesNamespace, f.ID, current)
	})
	return current, err
}

func (r indexStore) storeFile(f sceneFile, record *fileRecord) error {
	if record == nil {
		return r.delete(filesNamespace, f.ID)
	}
	return storage.PutMetadata(r.conn, filesNamespace, f.ID, record)
}

func sceneFiles(s scene) []string {
	files := make([]string, 0, len(s.Files))
	for _, f := range s.Files {
		files = append(files, f.ID)
	}
	slices.Sort(files)
	return files
}

func sameAttachments(a, b []sceneFile) bool {
	return slices.EqualFunc(a, b, func(x, y sceneFile) bool {
		return x.ID == y.ID && x.Path == y.Path && sameIdentity(x.identity(), y.identity())
	})
}

func captionFields(records []*fileRecord, failed bool) (map[string]string, bool) {
	complete := len(records) > 0
	var anyTrack, textTrack bool
	for _, record := range records {
		if record == nil || record.Failed || record.StreamFlags == nil {
			complete = false
			continue
		}
		anyTrack = anyTrack || record.Any
		textTrack = textTrack || record.Text
	}
	fields := map[string]string{statusField: "Unknown"}
	if complete {
		fields[statusField] = "Ready"
	} else if failed {
		fields[statusField] = "Error"
	}
	for field, present := range map[string]bool{anyField: anyTrack, textField: textTrack} {
		if present {
			fields[field] = "Yes"
		} else if complete {
			fields[field] = "No"
		}
	}
	return fields, complete
}

func fieldChanges(fields map[string]string, current map[string]any) (map[string]string, []string) {
	partial := map[string]string{}
	remove := []string{}
	for _, key := range ownedFields {
		if value, ok := fields[key]; ok {
			if current[key] != value {
				partial[key] = value
			}
		} else if _, ok := current[key]; ok {
			remove = append(remove, key)
		}
	}
	return partial, remove
}
