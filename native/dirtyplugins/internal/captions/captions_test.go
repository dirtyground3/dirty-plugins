package captions

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func TestMain(m *testing.M) {
	switch os.Getenv("DIRTY_CAPTION_UNIT_CHILD") {
	case "sleep":
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "oversized":
		_, _ = io.WriteString(os.Stdout, strings.Repeat("x", 100000))
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "slow-ffmpeg":
		// Answer the probe with one text stream, then hang in the conversion.
		if slices.Contains(os.Args[1:], "-select_streams") {
			_, _ = io.WriteString(os.Stdout, `{"streams":[{"index":0,"codec_name":"subrip"}]}`)
			os.Exit(0)
		}
		time.Sleep(30 * time.Second)
		os.Exit(0)
	}
	if probe := os.Getenv("DIRTY_CAPTION_FIXTURE_FFPROBE"); probe != "" {
		os.Exit(fixtureProbe(probe))
	}
	os.Exit(m.Run())
}

// Test binary stand-in for FFprobe lets the disposable Stash fixture stop a
// probe at a known point. Every other invocation delegates to real FFprobe.
func fixtureProbe(binary string) int {
	arm := os.Getenv("DIRTY_CAPTION_FIXTURE_ARM")
	if slices.Contains(os.Args[1:], "-select_streams") {
		for deadline := time.Now().Add(40 * time.Second); time.Now().Before(deadline); {
			if _, err := os.Stat(arm); err != nil {
				break
			}
			file, err := os.OpenFile(os.Getenv("DIRTY_CAPTION_FIXTURE_HEARTBEAT"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				return 1
			}
			_, writeErr := file.WriteString(".")
			if err := file.Close(); err != nil || writeErr != nil {
				return 1
			}
			time.Sleep(30 * time.Millisecond)
		}
	}
	command := exec.Command(binary, os.Args[1:]...)
	command.Stdout, command.Stderr = os.Stdout, os.Stderr
	if err := command.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() >= 0 {
			return exit.ExitCode()
		}
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func TestToolOutputLimitAndDeadline(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		mode     string
		duration time.Duration
		text     string
	}{
		{"sleep", 200 * time.Millisecond, "timed out"},
		{"oversized", 5 * time.Second, "exceeds the 8 MiB limit"},
	} {
		t.Run(test.mode, func(t *testing.T) {
			t.Setenv("DIRTY_CAPTION_UNIT_CHILD", test.mode)
			started := time.Now()
			result, err := runTool(t.Context(), test.duration, 32, executable)
			if err == nil || !strings.Contains(err.Error(), test.text) || len(result) != 0 {
				t.Fatalf("tool output %q, %v", result, err)
			}
			if time.Since(started) > 7*time.Second {
				t.Fatal("child did not stop promptly")
			}
		})
	}
}

func TestLegacyFileMetadataSkipsDiskAndDetectsChangedHashes(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	_, err := storage.WithDatabase(t.TempDir(), func(conn *sql.Conn, _ string) (any, error) {
		root := t.TempDir()
		file := sceneFile{ID: "7", Path: filepath.Join(root, "unavailable.mkv"), Size: pointer(json.Number("2048")), ModTime: "2026-01-02T03:04:05Z"}
		legacy := `{"any":false,"text":false,"fingerprint":["old-path",2048,1767323045000000001],"stash":{"size":2048,"mtime":"2026-01-02T03:04:05Z","hashes":{"oshash":"old"}}}`
		if _, err := conn.ExecContext(t.Context(), "INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)", filesNamespace, file.ID, legacy); err != nil {
			return nil, err
		}
		r := indexStore{conn}
		previous, err := r.file(file.ID)
		if err != nil {
			return nil, err
		}
		file.Fingerprints = append(file.Fingerprints, struct{ Type, Value string }{"oshash", "old"}, struct{ Type, Value string }{"md5", "added"})
		updated, err := r.cached(file, previous)
		if err != nil || updated == nil || updated.Any || updated.Stash.Hashes["md5"] != "added" ||
			string(updated.Fingerprint) != `["old-path",2048,1767323045000000001]` {
			t.Fatalf("cached record %+v, %v", updated, err)
		}
		file.Fingerprints[1].Value = "changed"
		changed, err := r.cached(file, updated)
		if err != nil || changed != nil {
			t.Fatalf("changed record was reused: %+v, %v", changed, err)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestOwnedFieldsKeepVerifiedPositives(t *testing.T) {
	known := &fileRecord{StreamFlags: &StreamFlags{Any: true}}
	current := map[string]any{"personal": "keep", anyField: "Yes", textField: "No", statusField: "Ready"}
	desired, complete := captionFields([]*fileRecord{known, {Failed: true}}, true)
	partial, remove := fieldChanges(desired, current)
	if complete || desired[anyField] != "Yes" || desired[statusField] != "Error" ||
		len(partial) != 1 || partial[statusField] != "Error" || !slices.Equal(remove, []string{textField}) {
		t.Fatalf("desired %v, partial %v, remove %v, complete %v", desired, partial, remove, complete)
	}
}

func TestPendingAcknowledgementPreservesNewHook(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	_, err := storage.WithDatabase(t.TempDir(), func(conn *sql.Conn, _ string) (any, error) {
		r := indexStore{conn}
		if err := r.enqueue("7"); err != nil {
			return nil, err
		}
		old, err := r.pending()
		if err != nil {
			return nil, err
		}
		if len(old) != 1 {
			t.Fatalf("pending: %v", old)
		}
		if err := r.enqueue("7"); err != nil {
			return nil, err
		}
		if err := r.acknowledge(old[0]); err != nil {
			return nil, err
		}
		remaining, err := r.pending()
		if err != nil {
			return nil, err
		}
		if len(remaining) != 1 || remaining[0].revision == old[0].revision {
			t.Fatalf("pending after stale acknowledgement: %v", remaining)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// The job's state is cancelled before a completed probe can publish fields.
func TestCancelledLeaseReusesCompletedProbe(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	_, err := storage.WithDatabase(t.TempDir(), func(conn *sql.Conn, _ string) (any, error) {
		w := indexWorker{service: service{client: client{ctx: context.Background()}, indexStore: indexStore{conn}}, token: "lease"}
		if _, err := w.change(func(state *indexState) error { state.Token, state.Cancel = "lease", true; return nil }); err != nil {
			return nil, err
		}
		file := sceneFile{ID: "9"}
		if err := w.storeInspected(file, &fileRecord{StreamFlags: &StreamFlags{Any: true}}); err != nil {
			return nil, err
		}
		if err := w.storeInspected(file, &fileRecord{Failed: true}); !errors.Is(err, errInactive) {
			t.Fatalf("failed probe on cancelled lease: %v", err)
		}
		record, err := w.file(file.ID)
		if err != nil || record == nil || !record.Any || record.Failed {
			t.Fatalf("saved file: %+v, %v", record, err)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// fakeStash answers the GraphQL requests the index makes. The first media
// configuration request fails like a transient Stash error.
func fakeStash(t *testing.T) (*stash.Connection, *atomic.Int32) {
	t.Helper()
	var configCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Query string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		switch {
		case strings.Contains(body.Query, "configuration"):
			if configCalls.Add(1) == 1 {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"configuration": map[string]any{
				"general": map[string]any{"ffprobePath": "/opt/ffprobe"}}}})
		case strings.Contains(body.Query, "runPluginTask"):
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"runPluginTask": "42"}})
		default:
			w.WriteHeader(http.StatusNotImplemented)
		}
	}))
	t.Cleanup(server.Close)
	_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	return &stash.Connection{Scheme: "http", Host: "127.0.0.1", Port: json.Number(port)}, &configCalls
}

func TestProbeToolRetriesAfterTransientStashError(t *testing.T) {
	connection, calls := fakeStash(t)
	tool := service{client: client{ctx: t.Context(), connection: connection}}.probeTool()
	if path, err := tool(); err == nil || path != "" {
		t.Fatalf("first lookup: %q, %v", path, err)
	}
	for range 2 {
		if path, err := tool(); err != nil || path != "/opt/ffprobe" {
			t.Fatalf("retried lookup: %q, %v", path, err)
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("configuration requests: %d, want 2 (a found path is remembered)", calls.Load())
	}
}

// Cancel, then Refresh before the queued job starts: the old lease is still
// held, so the job releasing it must queue the refresh.
func TestCancelledJobQueuesRefreshThatArrivedBeforeItStarted(t *testing.T) {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	connection, _ := fakeStash(t)
	_, err := storage.WithDatabase(t.TempDir(), func(conn *sql.Conn, _ string) (any, error) {
		s := service{client: client{ctx: t.Context(), connection: connection}, indexStore: indexStore{conn}, log: io.Discard}
		if _, err := s.change(func(state *indexState) error {
			state.Token, state.Expires, state.Status = "old", nowSeconds()+leaseSeconds, pointer("Queued")
			state.Cancel, state.Paused, state.Full = true, false, true
			return nil
		}); err != nil {
			return nil, err
		}
		if _, err := s.worker("old"); err != nil {
			return nil, err
		}
		state, err := s.state()
		if err != nil {
			return nil, err
		}
		if state.Token == "" || state.Token == "old" || state.Cancel || state.JobID == nil || *state.JobID != "42" ||
			state.Status == nil || *state.Status != "Queued" {
			t.Fatalf("refresh was not queued: %+v", state)
		}
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestScanKeyKeepsItsStoredFormAndStaysJSON(t *testing.T) {
	if key := scanKey("12", "2026-12-21T10:00:00+01:00"); key != `["12", "2026-12-21T10:00:00+01:00"]` {
		t.Fatalf("key %s", key)
	}
	var pair [2]string
	if err := json.Unmarshal([]byte(scanKey("12", "a\x01\x7fb")), &pair); err != nil || pair != [2]string{"12", "a\x01\x7fb"} {
		t.Fatalf("control characters: %v, %q", err, pair)
	}
}

// A cancelled playback request during FFmpeg ends the request instead of
// becoming a retryable track warning.
func TestPlaybackCancelledDuringConversionReturnsCancellation(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("DIRTY_CAPTION_UNIT_CHILD", "slow-ffmpeg")
	media := filepath.Join(t.TempDir(), "scene.mkv")
	if err := os.WriteFile(media, []byte("media"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(300*time.Millisecond, cancel)
	var result playback
	var log strings.Builder
	started := time.Now()
	err = result.load(ctx, executable, executable, media, &log, func([]subtitleStream, fileStat) {})
	if !errors.Is(err, context.Canceled) || len(result.Warnings) != 0 || result.Retryable || log.Len() != 0 {
		t.Fatalf("load: %v, warnings %q, retryable %v, log %q", err, result.Warnings, result.Retryable, log.String())
	}
	if time.Since(started) > 7*time.Second {
		t.Fatal("FFmpeg did not stop promptly")
	}
}
