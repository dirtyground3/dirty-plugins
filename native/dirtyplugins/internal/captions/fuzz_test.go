package captions

import (
	"encoding/json"
	"maps"
	"reflect"
	"slices"
	"testing"
)

// Whatever custom fields a scene has, the index changes only its own and is then done. A second
// change would start the scene's update hook again, without end.
func FuzzOwnedFields(f *testing.F) {
	f.Add([]byte{1, 3}, false, `{"personal":"keep","Caption index status":"Ready"}`)
	f.Add([]byte{0, 4}, true, `{"Contains embedded captions":"Yes","Contains embedded text captions":["No"]}`)
	f.Add([]byte{}, false, `{"Contains embedded captions":null,"caption index status":1}`)
	f.Add([]byte{8}, true, `{}`)
	f.Fuzz(func(t *testing.T, files []byte, failed bool, stored string) {
		var current map[string]any
		if json.Unmarshal([]byte(stored), &current) != nil || current == nil {
			return
		}
		var records []*fileRecord
		known := len(files) > 0
		for _, bits := range files {
			record := &fileRecord{StreamFlags: &StreamFlags{Any: bits&1 != 0, Text: bits&2 != 0}, Failed: bits&4 != 0}
			if bits&8 != 0 {
				record = nil // not read yet
			}
			known = known && record != nil && !record.Failed
			records = append(records, record)
		}
		fields, complete := captionFields(records, failed)
		if complete != known {
			t.Errorf("complete is %v for %v", complete, files)
		}
		for name, value := range fields {
			if value == "No" && !known {
				t.Errorf("%q says No although a file is unknown", name)
			}
		}
		partial, remove := fieldChanges(fields, current)
		updated := maps.Clone(current)
		for _, name := range remove {
			delete(updated, name)
		}
		for name, value := range partial {
			updated[name] = value
		}
		for name, value := range current {
			if !slices.Contains(ownedFields, name) && !reflect.DeepEqual(updated[name], value) {
				t.Errorf("the scene's own field %q changed", name)
			}
		}
		for _, name := range ownedFields {
			want, wanted := fields[name]
			if got, found := updated[name]; found != wanted || wanted && got != want {
				t.Errorf("%q is %v, want %q", name, got, want)
			}
		}
		if again, removed := fieldChanges(fields, updated); len(again)+len(removed) > 0 {
			t.Errorf("a second update would still change %v and remove %v", again, removed)
		}
	})
}
