package tasks

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"slices"
	"strconv"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
)

func gpuArgs(encoder string, gpu *int) []string {
	if gpu != nil && strings.HasSuffix(encoder, "_nvenc") {
		return []string{"-gpu", strconv.Itoa(*gpu)}
	}
	return nil
}

func qualityArgs(encoder string, value, maxRate float64) []string {
	crf := strconv.Itoa(int(value))
	var args []string
	switch {
	case strings.HasPrefix(encoder, "lib"):
		args = []string{"-crf:v:0", crf}
	case strings.HasSuffix(encoder, "_nvenc"):
		args = []string{"-rc:v:0", "vbr", "-cq:v:0", crf, "-b:v:0", "0"}
	case strings.HasSuffix(encoder, "_qsv"):
		args = []string{"-global_quality:v:0", crf}
	case strings.HasSuffix(encoder, "_amf"):
		args = []string{"-rc:v:0", "cqp", "-qp_i:v:0", crf, "-qp_p:v:0", crf}
	}
	if maxRate > 0 && (strings.HasPrefix(encoder, "lib") || strings.HasSuffix(encoder, "_nvenc")) {
		args = append(args, "-maxrate:v:0", strconv.FormatInt(int64(maxRate), 10), "-bufsize:v:0", strconv.FormatInt(int64(2*maxRate), 10))
	}
	return args
}

func seekableKeyframes(encoder string) []string {
	idr := "-forced-idr:v:0"
	if strings.HasSuffix(encoder, "_qsv") || strings.HasSuffix(encoder, "_amf") {
		idr = "-forced_idr:v:0"
	}
	return []string{"-force_key_frames:v:0", "expr:gte(t,n_forced*2)", idr, "1"}
}

func encodingCommand(op *encodingOperation, limits encodingLimits) ([]string, error) {
	args := []string{"-hide_banner", "-v", "error", "-nostdin", "-n", "-noautorotate"}
	encoder := op.Encoder
	software := strings.HasPrefix(encoder, "lib")
	if limits.Profile != "sequential" {
		decode := limits.Decode
		if software {
			decode = min(decode, limits.Threads)
		} else if encoder == "copy" {
			decode = 1
		}
		args = append(args, "-threads", strconv.Itoa(decode), "-filter_threads", strconv.Itoa(max(1, decode/2)))
	}
	args = append(args, "-i", op.Source, "-map", "0", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy", "-c:v:0", encoder)
	if op.Muxer == "mp4" && slices.ContainsFunc(op.Media.Streams, timecodeStream) {
		value, err := mp4Timecode(op.Media)
		if err != nil {
			return nil, err
		}
		args = append(args, "-map", "-0:d", "-metadata:s:v:0", "timecode="+value, "-write_tmcd", "1")
	}
	if limits.Profile != "sequential" {
		threads := 1
		if software {
			threads = limits.Threads
		}
		args = append(args, "-threads:v:0", strconv.Itoa(threads))
	}
	args = append(args, gpuArgs(encoder, limits.GPU)...)
	if encoder != "copy" {
		if op.CRF != nil {
			args = append(args, qualityArgs(encoder, *op.CRF, op.Media.Bitrate)...)
		} else {
			args = append(args, "-b:v:0", strconv.FormatInt(int64(operationMbps(op)*1e6), 10))
		}
		if op.Dimensions[0] != op.Media.Width || op.Dimensions[1] != op.Media.Height {
			args = append(args, "-filter:v:0", fmt.Sprintf("scale=%d:%d", op.Dimensions[0], op.Dimensions[1]))
		}
		args = append(args, seekableKeyframes(encoder)...)
	}
	audio := 0
	for _, stream := range op.Media.Streams {
		if stream.CodecType != "audio" {
			continue
		}
		if outputCodec(stream, op.Rule) != stream.CodecName {
			arg := ":a:" + strconv.Itoa(audio)
			args = append(args, "-c"+arg, "aac", "-b"+arg, strconv.Itoa(aacBitrate(stream)), "-filter"+arg, "aresample=async=1")
		}
		audio++
	}
	if software {
		args = append(args, "-preset", "medium")
	}
	if op.Muxer == "mp4" || op.Muxer == "mov" {
		args = append(args, "-movflags", "+faststart")
	}
	return append(args, "-progress", "pipe:1", "-f", op.Muxer, op.Output), nil
}

type tinyTail struct {
	data  []byte
	limit int
}

func (t *tinyTail) Write(p []byte) (int, error) {
	if len(p) >= t.limit {
		t.data = append(t.data[:0], p[len(p)-t.limit:]...)
	} else {
		if len(t.data)+len(p) > t.limit {
			t.data = append(t.data[:0], t.data[len(t.data)+len(p)-t.limit:]...)
		}
		t.data = append(t.data, p...)
	}
	return len(p), nil
}

type ffmpegProgress struct {
	line     []byte
	duration float64
	update   func(float64)
	drop     bool
}

func (p *ffmpegProgress) Write(data []byte) (int, error) {
	size := len(data)
	for len(data) > 0 {
		line, rest, complete := bytes.Cut(data, []byte("\n"))
		if len(p.line)+len(line) > 256 {
			p.drop = true
		}
		if !p.drop {
			p.line = append(p.line, line...)
		}
		if complete {
			if value, ok := bytes.CutPrefix(bytes.TrimSpace(p.line), []byte("out_time_us=")); ok && !p.drop {
				if timestamp, err := strconv.ParseInt(string(value), 10, 64); err == nil {
					p.update(min(1, max(0, float64(timestamp)/1e6/max(p.duration, 1))))
				}
			}
			p.line, p.drop = p.line[:0], false
		}
		data = rest
	}
	return size, nil
}

func runFFmpeg(ctx context.Context, ffmpeg, priority string, args []string, output io.Writer) (string, error) {
	command := exec.CommandContext(ctx, ffmpeg, args...)
	tail := tinyTail{limit: 64 << 10}
	command.Stderr, command.Stdout = &tail, output
	err := media.Run(command, priority)
	if cause := context.Cause(ctx); cause != nil {
		return "", cause
	}
	return string(tail.data), err
}

func ffmpegFailure(stderr string) error {
	if len(stderr) > 2000 {
		stderr = stderr[len(stderr)-2000:]
	}
	return encodingError(cmp.Or(strings.ToValidUTF8(strings.TrimSpace(stderr), "�"), "FFmpeg failed"))
}

func hardwareFailure(stderr string) bool {
	lower := strings.ToLower(stderr)
	mentions := func(word string) bool { return strings.Contains(lower, word) }
	return !slices.ContainsFunc([]string{"no space", "permission denied", "invalid data"}, mentions) &&
		slices.ContainsFunc([]string{"device", "nvenc", "cuda", "amf", "mfx", "qsv", "encoder"}, mentions)
}

func verifyEncodedMedia(op *encodingOperation, result *mediaInfo) error {
	source := op.Media
	codec := op.Rule.Codec
	if op.Rule.audioOnly() {
		codec = source.Codec
	}
	if result.Codec != codec {
		return encodingError("Output video codec failed validation")
	}
	if result.Width != op.Dimensions[0] || result.Height != op.Dimensions[1] ||
		math.Abs(result.Duration-source.Duration) > max(0.25, source.Duration*0.001) {
		return encodingError("Output dimensions or duration failed validation")
	}
	type streamKey struct {
		kind, codec, tag, timecode string
	}
	keys := func(streams []mediaStream, original bool) []streamKey {
		var ordinary, data []streamKey
		for _, stream := range streams {
			key := streamKey{kind: stream.CodecType, codec: stream.CodecName}
			switch stream.CodecType {
			case "data":
				key.tag, key.timecode = stream.CodecTagString, stream.Tags["timecode"]
				data = append(data, key)
				continue
			case "video":
				key.codec = "video"
			default:
				if original {
					key.codec = outputCodec(stream, op.Rule)
				}
			}
			ordinary = append(ordinary, key)
		}
		return append(ordinary, data...)
	}
	if !slices.Equal(keys(source.Streams, true), keys(result.Streams, false)) || len(source.Chapters) != len(result.Chapters) {
		return encodingError("Output stream/chapters preservation failed validation")
	}
	if op.Muxer == "mp4" && slices.ContainsFunc(source.Streams, timecodeStream) {
		before, beforeErr := mp4Timecode(source)
		after, afterErr := mp4Timecode(result)
		first, second := mainVideo(source.Streams), mainVideo(result.Streams)
		if errors.Join(beforeErr, afterErr) != nil || before != after || frameRate(first.AvgFrameRate) != frameRate(second.AvgFrameRate) {
			return encodingError("Output timecode preservation failed validation")
		}
	}
	return nil
}
