//go:build windows || linux

package media

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestMediaChildStopsWithParent(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "heartbeat")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	parent := helperCommand(ctx, "parent", marker)
	if err := parent.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = parent.Process.Kill()
		_ = parent.Wait()
	}()
	deadline := time.Now().Add(5 * time.Second)
	for heartbeatSize(marker) < 3 {
		if time.Now().After(deadline) {
			t.Fatal("media child did not start")
		}
		time.Sleep(25 * time.Millisecond)
	}
	if err := parent.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = parent.Wait()
	time.Sleep(100 * time.Millisecond)
	stopped := heartbeatSize(marker)
	time.Sleep(200 * time.Millisecond)
	if heartbeatSize(marker) != stopped {
		t.Fatal("media child continued writing after its parent was killed")
	}
}

func TestMediaCancellation(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "heartbeat")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	child := helperCommand(ctx, "child", marker)
	finished := make(chan error, 1)
	go func() { finished <- Run(child, "normal") }()
	deadline := time.Now().Add(5 * time.Second)
	for heartbeatSize(marker) < 3 {
		select {
		case err := <-finished:
			t.Fatalf("media child exited before cancellation: %v", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("media child did not start")
		}
		time.Sleep(25 * time.Millisecond)
	}
	cancel()
	select {
	case err := <-finished:
		var exit *exec.ExitError
		if !errors.As(err, &exit) {
			t.Fatalf("media child was not stopped: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("media child did not stop after cancellation")
	}
}

func helperCommand(ctx context.Context, mode, marker string) *exec.Cmd {
	command := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestMediaProcessHelper$")
	command.Env = append(os.Environ(), "DIRTY_MEDIA_HELPER="+mode, "DIRTY_MEDIA_MARKER="+marker)
	return command
}

func heartbeatSize(marker string) int64 {
	info, err := os.Stat(marker)
	if err != nil {
		return 0
	}
	return info.Size()
}

func TestMediaProcessHelper(t *testing.T) {
	mode, marker := os.Getenv("DIRTY_MEDIA_HELPER"), os.Getenv("DIRTY_MEDIA_MARKER")
	switch mode {
	case "parent":
		if err := Run(helperCommand(context.Background(), "child", marker), "normal"); err != nil {
			t.Fatal(err)
		}
	case "child":
		file, err := os.OpenFile(marker, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		for range 120 {
			if _, err := file.Write([]byte(".")); err != nil {
				t.Fatal(err)
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
}
