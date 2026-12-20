package extractor

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
)

func copyFile(ctx context.Context, source string, output *os.File, speed float64, report func(int64)) error {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	info, err := input.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("source file is no longer a regular file")
	}
	started := time.Now()
	buffer := make([]byte, 4*1024*1024)
	var written int64
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		size, readErr := input.Read(buffer)
		if size > 0 {
			if _, err := output.Write(buffer[:size]); err != nil {
				return err
			}
			written += int64(size)
			report(written)
			if speed > 0 {
				if err := throttle(ctx, started, float64(written)/speed); err != nil {
					return err
				}
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return readErr
		}
	}
	if err := os.Chtimes(output.Name(), info.ModTime(), info.ModTime()); err != nil {
		return err
	}
	return output.Chmod(info.Mode().Perm())
}

func throttle(ctx context.Context, started time.Time, seconds float64) error {
	for remaining := seconds - time.Since(started).Seconds(); remaining > 0; remaining = seconds - time.Since(started).Seconds() {
		timer := time.NewTimer(time.Duration(min(remaining, 60) * float64(time.Second)))
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	return nil
}

func extractClip(ctx context.Context, ffmpeg, temporary string, op operation, report func(float64)) error {
	duration := op.end - op.start
	deadline := time.Duration(max(120, min(3600, duration*20)) * float64(time.Second))
	clipContext, cancel := context.WithTimeout(ctx, deadline)
	defer cancel()
	args := []string{"-hide_banner", "-loglevel", "error", "-nostdin",
		"-ss", fmt.Sprintf("%.6f", op.start), "-i", op.source, "-t", fmt.Sprintf("%.6f", duration),
		"-map", "0:v:0", "-map", "0:a?", "-map_metadata", "0",
		"-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-b:a", "192k",
		"-movflags", "+faststart", "-progress", "pipe:1", "-nostats", "-y", temporary}
	command := exec.CommandContext(clipContext, ffmpeg, args...)
	var diagnostics media.Tail
	command.Stderr = &diagnostics
	command.Stdout = &media.Progress{Duration: duration, Update: report}
	err := media.Run(command, "normal")
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if clipContext.Err() != nil {
		return errors.New("FFmpeg marker extraction timed out")
	}
	if err != nil {
		if detail := strings.TrimSpace(diagnostics.String()); detail != "" {
			return fmt.Errorf("FFmpeg marker extraction failed: %w: %s", err, detail)
		}
		return fmt.Errorf("FFmpeg marker extraction failed: %w", err)
	}
	return nil
}

func createFolders(path string, created *[]string) error {
	if info, err := os.Stat(path); err == nil && info.IsDir() {
		return nil
	}
	parent := filepath.Dir(path)
	if parent != path {
		if err := createFolders(parent, created); err != nil {
			return err
		}
	}
	if err := os.Mkdir(path, 0o777); err != nil {
		if info, statErr := os.Stat(path); statErr == nil && info.IsDir() {
			return nil
		}
		return err
	}
	*created = append(*created, path)
	return nil
}

func discardPartial(path string) {
	if err := os.Remove(path); errors.Is(err, os.ErrPermission) {
		// A copied read-only source can leave a read-only temporary on Windows.
		_ = os.Chmod(path, 0o600)
		_ = os.Remove(path)
	}
}

// The staging file is a sibling so publication stays on the same filesystem.
// Use the normal creation mode, subject to umask, for generated marker clips.
func partialOutput(folder, suffix string) (*os.File, error) {
	path := filepath.Join(folder, ".extract-scenes-"+rand.Text()+suffix)
	return os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o666)
}
