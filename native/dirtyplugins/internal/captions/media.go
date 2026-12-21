package captions

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

const maxBytes = 8 << 20
const maxTracks = 16

var textCodecs = []string{
	"mov_text", "subrip", "srt", "webvtt", "ass", "ssa", "text", "microdvd",
	"sami", "realtext", "subviewer", "subviewer1", "mpl2", "jacosub", "vplayer", "pjs",
}

type captionError string

func (e captionError) Error() string { return string(e) }

type publicError struct{ error }

func (e publicError) PublicMessage() string {
	var safe captionError
	if errors.As(e.error, &safe) {
		return safe.Error()
	}
	return "Could not read embedded captions. Check the Stash log and retry."
}

type subtitleStream struct {
	Index       int
	Codec       string `json:"codec_name"`
	Tags        struct{ Language, Title string }
	Disposition struct{ Default, Forced int }
}

type captionTrack struct {
	Index    int    `json:"index"`
	Codec    string `json:"codec"`
	Language string `json:"language"`
	Title    string `json:"title"`
	Default  bool   `json:"default"`
	Forced   bool   `json:"forced"`
	VTT      string `json:"vtt"`
}

type playback struct {
	SceneID   string         `json:"sceneId"`
	FileID    string         `json:"fileId"`
	Tracks    []captionTrack `json:"tracks"`
	Warnings  []string       `json:"warnings"`
	Retryable bool           `json:"retryable"`
}

type cappedOutput struct {
	content bytes.Buffer
	limit   int
	stop    context.CancelCauseFunc
}

var errCaptionLimit = captionError("Embedded caption data exceeds the 8 MiB limit.")

func (w *cappedOutput) Write(p []byte) (int, error) {
	if len(p) > w.limit-w.content.Len() {
		w.stop(errCaptionLimit)
		return 0, errCaptionLimit
	}
	return w.content.Write(p)
}

func runTool(ctx context.Context, timeout time.Duration, limit int, binary string, args ...string) ([]byte, error) {
	ctx, timeoutCancel := context.WithTimeout(ctx, timeout)
	defer timeoutCancel()
	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	stdout := cappedOutput{limit: limit, stop: stop}
	var stderr media.Tail
	command := exec.CommandContext(ctx, binary, args...)
	command.Stdout, command.Stderr = &stdout, &stderr
	err := media.Run(command, "normal")
	switch cause := context.Cause(ctx); {
	case errors.Is(cause, context.DeadlineExceeded):
		return nil, captionError("Caption extraction timed out. Try again or check the media storage.")
	case cause != nil:
		return nil, cause
	case err != nil:
		detail := stderr.String()
		detail = detail[max(0, len(detail)-4096):]
		return nil, fmt.Errorf("Caption tool failed: %w: %s", err, strings.ToValidUTF8(strings.TrimSpace(detail), "�"))
	default:
		return stdout.content.Bytes(), nil
	}
}

func probeSubtitles(ctx context.Context, ffprobe, path string) ([]subtitleStream, error) {
	raw, err := runTool(ctx, 30*time.Second, 1<<20, ffprobe, "-v", "error", "-select_streams", "s", "-show_entries",
		"stream=index,codec_name:stream_tags=language,title:stream_disposition=default,forced", "-of", "json", path)
	if err != nil {
		return nil, err
	}
	var result *struct{ Streams json.RawMessage }
	if err := json.Unmarshal(raw, &result); err != nil || result == nil {
		return nil, captionError("ffprobe returned invalid subtitle metadata.")
	}
	var decoded []*subtitleStream
	if result.Streams != nil && (bytes.Equal(result.Streams, []byte("null")) || json.Unmarshal(result.Streams, &decoded) != nil) {
		return nil, captionError("ffprobe returned invalid subtitle metadata.")
	}
	streams := make([]subtitleStream, 0, len(decoded))
	for _, stream := range decoded {
		if stream == nil {
			return nil, captionError("ffprobe returned invalid subtitle metadata.")
		}
		streams = append(streams, *stream)
	}
	return streams, nil
}

type fileStat struct{ size, mtime int64 }

func statMedia(path string) (fileStat, error) {
	info, err := os.Stat(path)
	if err != nil {
		return fileStat{}, err
	}
	if !info.Mode().IsRegular() {
		return fileStat{}, captionError("The scene file is unavailable on the Stash server.")
	}
	return fileStat{info.Size(), info.ModTime().UnixNano()}, nil
}

func (p *playback) load(ctx context.Context, ffprobe, ffmpeg, path string, log io.Writer, record func([]subtitleStream, fileStat)) error {
	ctx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	original, err := statMedia(path)
	if err != nil {
		return captionError("The scene file is unavailable on the Stash server.")
	}
	streams, err := probeSubtitles(ctx, ffprobe, path)
	if err != nil {
		return err
	}
	record(streams, original)
	var text, unsupported []subtitleStream
	for _, stream := range streams {
		if slices.Contains(textCodecs, stream.Codec) {
			text = append(text, stream)
		} else {
			unsupported = append(unsupported, stream)
		}
	}
	if len(unsupported) > 0 {
		codecs := make([]string, 0, len(unsupported))
		for _, stream := range unsupported {
			codecs = append(codecs, cmp.Or(stream.Codec, "unknown"))
		}
		slices.Sort(codecs)
		p.Warnings = append(p.Warnings, "Unsupported embedded subtitle formats: "+strings.Join(slices.Compact(codecs), ", ")+". Only text subtitles are supported.")
	}
	if len(text) > maxTracks {
		text = text[:maxTracks]
		p.Warnings = append(p.Warnings, "Only the first 16 embedded text tracks were loaded.")
	}
	total := 0
	for _, stream := range text {
		if ctx.Err() != nil {
			if errors.Is(ctx.Err(), context.Canceled) {
				return ctx.Err()
			}
			p.Retryable = true
			p.Warnings = append(p.Warnings, "Caption extraction timed out. Check the media storage and retry.")
			break
		}
		if total >= maxBytes {
			p.Warnings = append(p.Warnings, "The 8 MiB caption limit was reached.")
			break
		}
		data, err := runTool(ctx, 120*time.Second, maxBytes-total, ffmpeg, "-hide_banner", "-v", "error", "-nostdin", "-i", path,
			"-map", "0:"+strconv.Itoa(stream.Index), "-c:s", "webvtt", "-f", "webvtt", "pipe:1")
		if errors.Is(err, context.Canceled) {
			return err
		}
		vtt := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
		if err == nil && (!utf8.Valid(vtt) || !bytes.HasPrefix(vtt, []byte("WEBVTT"))) {
			err = captionError("Caption conversion did not return WebVTT.")
		}
		if err != nil {
			protocol.Log(log, 'e', fmt.Sprintf("DirtyCaptions stream %d: %v", stream.Index, err))
			p.Warnings = append(p.Warnings, fmt.Sprintf("Could not load embedded subtitle track %d. Check the Stash log and retry.", stream.Index))
			p.Retryable = true
			continue
		}
		if !bytes.Contains(vtt, []byte("-->")) {
			continue
		}
		total += len(data)
		p.Tracks = append(p.Tracks, captionTrack{Index: stream.Index, Codec: stream.Codec, Language: cmp.Or(stream.Tags.Language, "und"),
			Title: stream.Tags.Title, Default: stream.Disposition.Default != 0, Forced: stream.Disposition.Forced != 0, VTT: string(vtt)})
	}
	if latest, err := statMedia(path); err != nil || latest != original {
		return captionError("The scene file changed during caption extraction. Reload the scene and try again.")
	}
	return nil
}
