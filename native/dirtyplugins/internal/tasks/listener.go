package tasks

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const (
	pluginID       = "dirtyTasks"
	settingsNS     = "dirtyTasks.settings"
	WorkerArgument = "--dirty-tasks-worker"
)

type Health struct {
	State  string `json:"state"`
	Failed bool   `json:"failed"`
	Issue  string `json:"issue,omitempty"`
}

type owner struct {
	Health
	Token   string  `json:"token"`
	Updated float64 `json:"updated"`
	Build   string  `json:"build"`
	Locked  bool    `json:"locked"`
}

func newToken() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func nowSeconds() float64 { return float64(time.Now().UnixMilli()) / 1000 }

func background(db *sql.Conn) (bool, error) {
	var execution struct{ Listener string }
	err := storage.Section(db, pluginID, "execution", &execution)
	// Preserve the saved value from the legacy background option.
	return execution.Listener == "python", err
}

func current(db *sql.Conn) (owner, error) {
	var o owner
	err := storage.Metadata(db, settingsNS, "listener", &o)
	return o, err
}

func (o owner) fresh() bool {
	age := nowSeconds() - o.Updated
	return o.Token != "" && age >= 0 && age < 50 && (o.State != "starting" || o.Locked || age < 30)
}

// Closing the file releases the lock, including on an unclean exit.
// Unsupported filesystems rely on the token and heartbeat alone.
func lock(path string) (file *os.File, busy bool) {
	f, err := os.OpenFile(path+".dirtytasks-listener.lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, false
	}
	ok, err := tryLock(f)
	if ok {
		return f, false
	}
	f.Close()
	return nil, err == nil
}

// Held reports whether a process holds the worker lock right now.
// Development probes use it to confirm that a worker has exited.
func Held(path string) bool {
	f, held := lock(path)
	if f != nil {
		unlock(f)
		f.Close()
	}
	return held
}

func (o owner) running(path string) bool {
	if !o.fresh() || o.State == "offline" {
		return false
	}
	if !o.Locked {
		return true
	}
	// Another tab's probe holds the lock only for an instant, so retry briefly.
	for try := range 4 {
		f, held := lock(path)
		if f != nil {
			unlock(f)
			f.Close()
			return false
		}
		if !held {
			return true // The filesystem lost lock support: trust the heartbeat.
		}
		if try < 3 {
			time.Sleep(20 * time.Millisecond)
		}
	}
	return true
}

func Status(db *sql.Conn, path string) (Health, error) {
	enabled, err := background(db)
	if err != nil || !enabled {
		return Health{State: "browser"}, err
	}
	o, err := current(db)
	if err != nil {
		return Health{}, err
	}
	if o.State == "offline" && o.fresh() {
		return o.Health, nil // A launch that just failed keeps its issue.
	}
	if !o.running(path) {
		// A dead worker's last issue no longer describes anything.
		return Health{State: "offline"}, nil
	}
	return o.Health, nil
}

// Accept checks both the saved mode and the worker's private capability.
// A disconnected worker must not suppress the browser's completion handler.
func Accept(db *sql.Conn, path string, token *string) (bool, error) {
	enabled, err := background(db)
	if err != nil {
		return false, err
	}
	if !enabled {
		return token == nil, nil
	}
	o, err := current(db)
	if err != nil {
		return false, err
	}
	if token != nil {
		return *token == o.Token && o.fresh() && o.State != "offline", nil
	}
	return o.State != "connected" || o.Failed || !o.running(path), nil
}

var errRevoked = errors.New("listener ownership changed")

func (o owner) publish(db *sql.Conn) error {
	return storage.Write(db, func() error {
		prior, err := current(db)
		if err != nil {
			return err
		}
		if prior.Token != o.Token || o.Token == "" {
			return errRevoked
		}
		o.Updated = nowSeconds()
		return storage.PutMetadata(db, settingsNS, "listener", o)
	})
}

func claim(db *sql.Conn, path, build string, restart bool) (owner, bool, error) {
	var next owner
	spawn := false
	err := storage.Write(db, func() error {
		enabled, err := background(db)
		if err != nil {
			return err
		}
		if !enabled {
			next.State = "browser"
			return storage.PutMetadata(db, settingsNS, "listener", struct{}{})
		}
		next, err = current(db)
		if err != nil {
			return err
		}
		if !restart && next.Build == build && next.running(path) {
			return nil
		}
		next = owner{Health: Health{State: "starting"}, Token: newToken(), Updated: nowSeconds(), Build: build}
		spawn = true
		return storage.PutMetadata(db, settingsNS, "listener", next)
	})
	return next, spawn, err
}

func Ensure(ctx context.Context, db *sql.Conn, path string, connection map[string]any, restart bool) (Health, error) {
	enabled, err := background(db)
	if err != nil {
		return Health{}, err
	}
	// Only a checked background request is allowed to launch a process.
	if !enabled {
		return Health{State: "browser"}, nil
	}
	active, err := CheckStart(ctx, connection)
	if err != nil {
		return Health{}, err
	}
	if active.HubStep() != "" {
		return Health{State: "offline"}, nil
	}
	exe, err := os.Executable()
	if err != nil {
		return Health{}, errors.New("cannot locate DirtyPlugins")
	}
	info, err := os.Stat(exe)
	if err != nil {
		return Health{}, errors.New("cannot locate DirtyPlugins")
	}
	build := fmt.Sprintf("go-%d-%d", info.Size(), info.ModTime().UnixNano())
	o, launch, err := claim(db, path, build, restart)
	if err != nil || !launch {
		return o.Health, err
	}
	if err = spawnWorker(exe, o.Token, connection); err != nil {
		o.Health = Health{State: "offline", Failed: true, Issue: "launch"}
		_ = o.publish(db) // Another tab may already have replaced this claim.
		return Status(db, path)
	}
	return o.Health, nil
}

func spawnWorker(exe, token string, connection map[string]any) error {
	cmd := exec.Command(exe, WorkerArgument)
	cmd.SysProcAttr = detached()
	pipe, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		pipe.Close()
		return err
	}
	// Standard output and error go to the null device. Only this pipe carries
	// credentials. A short-lived Stash operation must not wait on the worker.
	err = json.NewEncoder(pipe).Encode(map[string]any{"server_connection": connection, "args": map[string]string{"token": token}})
	closeErr := pipe.Close()
	if err != nil || closeErr != nil {
		cmd.Process.Kill()
		cmd.Wait()
		return errors.New("listener pipe failed")
	}
	return cmd.Process.Release()
}
