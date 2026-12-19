package tasks

import (
	"database/sql"
	"encoding/json"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func withTasks(t *testing.T, background bool, test func(db *sql.Conn, path string)) {
	t.Helper()
	execution := map[string]any{}
	if background {
		execution["listener"] = "python" // The saved value of the legacy background option.
	}
	_, err := storage.WithDatabase(t.TempDir(), func(db *sql.Conn, path string) (any, error) {
		if _, err := storage.Replace(db, pluginID, map[string]any{"execution": execution}, ""); err != nil {
			return nil, err
		}
		test(db, path)
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func save(t *testing.T, db *sql.Conn, o owner) {
	t.Helper()
	if err := storage.PutMetadata(db, settingsNS, "listener", o); err != nil {
		t.Fatal(err)
	}
}

func TestStatusAndOwnership(t *testing.T) {
	withTasks(t, true, func(db *sql.Conn, path string) {
		stale := nowSeconds() - 3600
		// A worker that died while reconnecting must not report that issue forever.
		save(t, db, owner{Health: Health{State: "reconnecting", Failed: true, Issue: "network"}, Token: "a", Updated: stale})
		if got, err := Status(db, path); err != nil || got != (Health{State: "offline"}) {
			t.Fatalf("dead worker: %+v %v", got, err)
		}
		// Ownership follows the token and mode, not the heartbeat: a worker
		// resuming from sleep may renew until another claim replaces it.
		if ok, err := owned(db, "a"); !ok || err != nil {
			t.Fatalf("stale holder lost ownership: %v %v", ok, err)
		}
		if ok, _ := owned(db, "b"); ok {
			t.Fatal("another token owns the claim")
		}
		if ok, _ := owned(db, ""); ok {
			t.Fatal("an empty token owns the claim")
		}
		// A launch that just failed keeps its issue for the settings panel.
		save(t, db, owner{Health: Health{State: "offline", Failed: true, Issue: "launch"}, Token: "a", Updated: nowSeconds()})
		if got, _ := Status(db, path); got.Issue != "launch" || !got.Failed {
			t.Fatalf("failed launch: %+v", got)
		}
		// A worker that reported its lock is running only while the lock is held.
		save(t, db, owner{Health: Health{State: "connected"}, Token: "a", Updated: nowSeconds(), Locked: true})
		if got, _ := Status(db, path); got.State != "offline" {
			t.Fatalf("unlocked worker reported %+v", got)
		}
		f, busy := lock(path)
		if f == nil || busy {
			t.Skip("this filesystem has no file locks")
		}
		defer func() { unlock(f); f.Close() }()
		if !Held(path) {
			t.Fatal("Held missed a held lock")
		}
		if got, _ := Status(db, path); got.State != "connected" {
			t.Fatalf("locked worker reported %+v", got)
		}
		if ok, _ := Accept(db, path, nil); ok {
			t.Fatal("the browser took over from a connected worker")
		}
	})
	withTasks(t, false, func(db *sql.Conn, path string) {
		save(t, db, owner{Health: Health{State: "connected"}, Token: "a", Updated: nowSeconds()})
		if ok, _ := owned(db, "a"); ok {
			t.Fatal("a worker kept ownership in Browser mode")
		}
		if got, _ := Status(db, path); got.State != "browser" {
			t.Fatalf("browser mode reported %+v", got)
		}
		if ok, _ := Accept(db, path, nil); !ok {
			t.Fatal("browser mode refused the browser")
		}
		token := "a"
		if ok, _ := Accept(db, path, &token); ok {
			t.Fatal("browser mode accepted a worker")
		}
		// Browser mode never touches the executable or Stash.
		if got, err := Ensure(t.Context(), db, path, map[string]any{}, false); err != nil || got.State != "browser" {
			t.Fatalf("ensure in browser mode: %+v %v", got, err)
		}
	})
}

func TestPick(t *testing.T) {
	for _, tc := range []struct {
		name                              string
		alive, recheck, paused, due, turn bool
		pending                           int
		start, take                       bool
	}{
		{"idle", true, false, false, false, false, 0, false, false},
		{"due schedule", true, false, false, true, false, 0, true, false},
		{"completion first", true, false, false, true, false, 2, true, true},
		{"overdue schedule after a completion", true, false, false, true, true, 2, true, false},
		{"completion after a completion when nothing is due", true, false, false, false, true, 2, true, true},
		{"failure pause", true, false, true, true, false, 2, false, false},
		{"reconnect check skips the pause", true, true, true, false, false, 0, true, false},
		{"stale heartbeat waits even after reconnect", false, true, false, true, false, 1, false, false},
	} {
		if start, take := pick(tc.alive, tc.recheck, tc.paused, tc.due, tc.turn, tc.pending); start != tc.start || take != tc.take {
			t.Errorf("%s: start=%v take=%v", tc.name, start, take)
		}
	}
}

func TestDecodeResult(t *testing.T) {
	for raw, ok := range map[string]bool{
		`"{\"output\":{\"next\":5}}"`:  true,
		`{"output":{"revoked":true}}`:  true,
		`{"error":null,"next":5}`:      true,
		`{"error":"","next":5}`:        true,
		`{"error":"failed"}`:           false,
		`{"output":{"error":{"x":1}}}`: false,
		`null`:                         false,
	} {
		if _, err := decodeResult(json.RawMessage(raw)); (err == nil) != ok {
			t.Errorf("%s: %v", raw, err)
		}
	}
}
