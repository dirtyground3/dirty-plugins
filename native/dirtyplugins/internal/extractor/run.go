package extractor

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const PluginID = "extractScenes"

type extractionResult struct {
	Destination  string   `json:"destination"`
	DryRun       bool     `json:"dry_run"`
	Scenes       int      `json:"scenes_requested"`
	Markers      int      `json:"markers_requested"`
	Images       int      `json:"images_requested"`
	CopiedCount  int      `json:"files_copied"`
	Clips        int      `json:"marker_clips_extracted"`
	SkippedCount int      `json:"files_skipped"`
	MissingCount int      `json:"files_missing"`
	FailedCount  int      `json:"files_failed"`
	Copied       []record `json:"copied"`
	Skipped      []record `json:"skipped"`
	Missing      []record `json:"missing"`
	Failed       []record `json:"failed"`
}

func Run(ctx context.Context, mode string, request protocol.Request, root string, log io.Writer) (any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if mode != "copy" {
		return nil, fmt.Errorf("Unsupported DirtyFileExtractor operation mode: %s", mode)
	}
	var args copyRequest
	if err := request.Decode(&args); err != nil {
		return nil, err
	}
	selections, total, err := args.selections()
	if err != nil {
		return nil, err
	}
	value, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		raw, err := storage.Values(conn, PluginID)
		if err != nil {
			return nil, err
		}
		return readOptions(raw)
	})
	if err != nil {
		return nil, err
	}
	opt := value.(options)
	result := extractionResult{Destination: opt.root, DryRun: opt.dry, Copied: []record{}, Skipped: []record{}, Missing: []record{}, Failed: []record{}}
	for _, selection := range selections {
		switch selection.kind {
		case "scene":
			result.Scenes = len(selection.ids)
		case "marker":
			result.Markers = len(selection.ids)
		case "image":
			result.Images = len(selection.ids)
		}
	}
	progress := func(value float64) { protocol.Log(log, 'p', strconv.FormatFloat(min(1, max(0, value)), 'f', -1, 64)) }
	progress(0)
	protocol.Log(log, 'i', fmt.Sprintf("Preparing %d selected items", total))
	client := stashClient{request.ServerConnection}
	items, err := client.resolve(ctx, selections, &result)
	if err != nil {
		return nil, err
	}
	plan, err := makePlan(ctx, items, opt, &result)
	if err != nil {
		return nil, err
	}
	protocol.Log(log, 'i', fmt.Sprintf("Resolved %d files for destination %s", len(plan.operations), opt.root))
	for _, entry := range result.Missing {
		logUnprocessed(log, 'e', "Missing", entry)
	}
	for _, entry := range result.Skipped {
		logUnprocessed(log, 'i', "Skipped", entry)
	}
	ffmpeg := markerEncoder(ctx, client)
	if err := plan.execute(ctx, opt, &result, ffmpeg, log, progress); err != nil {
		return nil, err
	}
	result.CopiedCount, result.SkippedCount, result.MissingCount, result.FailedCount = len(result.Copied), len(result.Skipped), len(result.Missing), len(result.Failed)
	progress(1)
	protocol.Log(log, 'i', fmt.Sprintf("DirtyFileExtractor finished: %d copied, %d skipped, %d missing, %d failed", result.CopiedCount, result.SkippedCount, result.MissingCount, result.FailedCount))
	return result, nil
}

func markerEncoder(ctx context.Context, client stashClient) func() (string, error) {
	// Resolve once, even when several markers all fail for lack of FFmpeg.
	return sync.OnceValues(func() (string, error) {
		var configuration stash.MediaConfiguration
		if err := client.call(ctx, stash.MediaToolsQuery, nil, &configuration); err != nil {
			return "", err
		}
		if path := configuration.FFmpeg(); path != "" {
			return path, nil
		}
		return "", errors.New("FFmpeg is required to extract markers but was not found. Set FFmpeg Executable Path in Stash's settings")
	})
}

func logUnprocessed(log io.Writer, level byte, status string, entry record) {
	label := "file"
	for _, kind := range []string{"scene", "marker", "image"} {
		if id := entry[kind+"_id"]; id != "" {
			label = kind + " " + id
			break
		}
	}
	if source := entry["source"]; source != "" {
		label += " (" + source + ")"
	}
	reason := entry["reason"]
	switch reason {
	case "skip":
		reason = "a file with that name already exists and the collision policy is skip"
	case "same-file":
		reason = "the destination is a source file"
	}
	protocol.Log(log, level, fmt.Sprintf("%s %s: %s", status, label, reason))
}

func (p extractionPlan) execute(ctx context.Context, opt options, result *extractionResult, ffmpeg func() (string, error), log io.Writer, progress func(float64)) error {
	var created []string
	defer func() {
		for _, folder := range slices.Backward(created) {
			if info, err := os.Lstat(folder); err == nil && info.IsDir() {
				_ = os.Remove(folder)
			}
		}
	}()
	var totalBytes, completed int64
	clips := false
	for _, op := range p.operations {
		totalBytes += op.size
		clips = clips || op.kind == "marker"
	}
	count := len(p.operations)
	lastReport := time.Time{}
	for index, op := range p.operations {
		if err := ctx.Err(); err != nil {
			return err
		}
		reportCopy := func(copied int64) {
			if !clips && totalBytes > 0 && time.Since(lastReport) >= 500*time.Millisecond {
				progress(float64(completed+copied) / float64(totalBytes))
				lastReport = time.Now()
			}
		}
		reportClip := func(value float64) { progress((float64(index) + value) / float64(count)) }
		prefix := fmt.Sprintf("[%d/%d]", index+1, count)
		if !opt.dry {
			err := createFolders(filepath.Dir(op.destination), &created)
			if err == nil {
				err = p.write(ctx, opt, &op, ffmpeg, reportCopy, reportClip, log, prefix)
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if err != nil {
				protocol.Log(log, 'e', fmt.Sprintf("%s Failed %s: %v", prefix, op.source, err))
				result.Failed = append(result.Failed, record{"source": op.source, "destination": op.destination, "kind": op.kind, "error": err.Error()})
				continue
			}
			if op.action == "skip" || op.action == "same-file" {
				entry := record{"source": op.source, "reason": op.action}
				if op.kind == "marker" {
					entry["marker_id"] = op.id
				}
				result.Skipped = append(result.Skipped, entry)
				logUnprocessed(log, 'i', "Skipped", entry)
				continue
			}
		}
		completed += op.size
		if !clips && totalBytes > 0 {
			progress(float64(completed) / float64(totalBytes))
		} else {
			reportClip(1)
		}
		protocol.Log(log, 'i', fmt.Sprintf("%s Finished %s", prefix, op.destination))
		result.Copied = append(result.Copied, record{"source": op.source, "destination": op.destination, "action": op.action, "kind": op.kind})
		if op.kind == "marker" {
			result.Clips++
		}
	}
	return ctx.Err()
}

func (p extractionPlan) write(ctx context.Context, opt options, op *operation, ffmpeg func() (string, error), reportCopy func(int64), reportClip func(float64), log io.Writer, prefix string) error {
	delete(p.names, outputKey(op.destination))
	// Recheck the filesystem after planning. Non-overwrite calls reserve the
	// final name so a concurrent copy cannot publish to the same destination.
	var reserved os.FileInfo
	if opt.policy != "overwrite" {
		for {
			destination, action := p.destination(*op, op.destination, opt.policy)
			if action != "copy" && action != "extract" {
				op.action = action
			}
			op.destination = destination
			if op.action == "skip" || op.action == "same-file" {
				return nil
			}
			file, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o666)
			if errors.Is(err, os.ErrExist) {
				if err := ctx.Err(); err != nil {
					return err
				}
				continue
			}
			if err != nil {
				return err
			}
			var statErr error
			reserved, statErr = file.Stat()
			closeErr := file.Close()
			if statErr != nil {
				return statErr
			}
			defer func() {
				if ownsReservation(destination, reserved) {
					_ = os.Remove(destination)
				}
			}()
			if closeErr != nil {
				return closeErr
			}
			break
		}
	} else {
		_, action := p.destination(*op, op.destination, opt.policy)
		if action == "same-file" {
			op.action = action
			return nil
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	suffix := ".part"
	if op.kind == "marker" {
		suffix += ".mp4"
	}
	output, err := partialOutput(filepath.Dir(op.destination), suffix)
	if err != nil {
		return err
	}
	defer discardPartial(output.Name())
	if op.kind == "marker" {
		if err := output.Close(); err != nil {
			return err
		}
		protocol.Log(log, 'i', fmt.Sprintf("%s Extracting marker %s (%g–%g seconds) from %s -> %s", prefix, op.id, op.start, op.end, op.source, op.destination))
		path, err := ffmpeg()
		if err != nil {
			return err
		}
		if err := extractClip(ctx, path, output.Name(), *op, reportClip); err != nil {
			return err
		}
	} else {
		protocol.Log(log, 'i', fmt.Sprintf("%s Copying %s -> %s (%d bytes)", prefix, op.source, op.destination, op.size))
		copyErr := copyFile(ctx, op.source, output, opt.bytesPerSecond, reportCopy)
		if closeErr := output.Close(); copyErr != nil || closeErr != nil {
			return errors.Join(copyErr, closeErr)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if reserved != nil && !ownsReservation(op.destination, reserved) {
		return fmt.Errorf("Destination %s changed during extraction. Re-run the extraction to resolve collisions", op.destination)
	}
	if opt.policy == "overwrite" && p.protectsSource(op.source, op.destination) {
		op.action = "same-file"
		return nil
	}
	return os.Rename(output.Name(), op.destination)
}

func ownsReservation(path string, reserved os.FileInfo) bool {
	current, err := os.Lstat(path)
	return err == nil && current.Size() == 0 && os.SameFile(reserved, current)
}
