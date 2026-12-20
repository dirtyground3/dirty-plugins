package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"syscall"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

const extractionWorkerArg = "--extract-worker"

// Stash stops raw jobs with Process.Kill. Keep cleanup in a worker that
// detects the hub process closing its end of a dedicated liveness pipe.
func superviseExtraction(executable string, request protocol.Request, stdout, stderr io.Writer) (int, error) {
	command := exec.Command(executable, extractionWorkerArg)
	// Copy through Go-owned pipes so the worker never holds Stash's pipes open.
	command.Stdout = struct{ io.Writer }{stdout}
	command.Stderr = struct{ io.Writer }{stderr}
	stdin, err := command.StdinPipe()
	if err != nil {
		return 1, err
	}
	defer stdin.Close()
	if err := command.Start(); err != nil {
		return 1, err
	}
	if err := json.NewEncoder(stdin).Encode(request); err != nil {
		_ = stdin.Close()
		_ = command.Wait()
		return 1, fmt.Errorf("could not send the extraction request to the worker: %w", err)
	}
	if err := command.Wait(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() >= 0 {
			return exit.ExitCode(), nil
		}
		return 1, fmt.Errorf("extraction worker exited unexpectedly: %w", err)
	}
	return 0, nil
}

func serveExtractionWorker() int {
	// Logging after the parent exits must not terminate the worker before cleanup.
	signal.Ignore(syscall.SIGPIPE)
	input := bufio.NewReader(os.Stdin)
	request, err := input.ReadBytes('\n')
	if err != nil {
		return 1
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		_, _ = io.Copy(io.Discard, input)
		cancel()
	}()
	return serve(ctx, bytes.NewReader(request), os.Stdout, os.Stderr, true)
}
