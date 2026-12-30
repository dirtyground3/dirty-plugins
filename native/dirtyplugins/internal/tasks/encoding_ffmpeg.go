package tasks

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"path/filepath"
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

// speedArgs trades encoding time for better compression.
func speedArgs(encoder, speed string) []string {
	if strings.HasPrefix(encoder, "lib") {
		return []string{"-preset:v:0", cmp.Or(speed, "medium")}
	}
	step := slices.Index(encodingSpec.Speeds, encodingChoice[string]{speed})
	switch {
	case step < 0:
		return nil
	case strings.HasSuffix(encoder, "_nvenc"):
		return []string{"-preset:v:0", "p" + strconv.Itoa(step+1)}
	case strings.HasSuffix(encoder, "_amf"):
		return []string{"-quality:v:0", []string{"speed", "balanced", "quality"}[min(step/3, 2)]}
	default:
		return []string{"-preset:v:0", speed}
	}
}

// videoArgs are the encoder's settings, the same for quality samples and the
// encode itself; otherwise a measured quality would not hold for the output.
func videoArgs(op *encodingOperation, encoder string, rate []string) []string {
	args := slices.Concat(rate, speedArgs(encoder, op.Rule.Speed), seekableKeyframes(encoder))
	if pixels := pixelFormat(encoder, op.Rule.Bits); pixels != "" {
		args = append(args, "-pix_fmt:v:0", pixels)
	}
	extra, _ := extraOptions(op.Rule.Options) // checked when saved and planned
	return append(args, extra...)
}

// videoFilters puts the profile's own filters first, where deinterlacing and
// denoising see every frame, and scales last.
func videoFilters(op *encodingOperation, scale string) string {
	extra, _ := extraFilters(op.Rule.Filters)
	fps := ""
	if op.FPS != "" {
		fps = "fps=" + op.FPS
	}
	return strings.Join(slices.DeleteFunc([]string{extra, fps, scale}, func(part string) bool { return part == "" }), ",")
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
	if op.Rule.repair() {
		args = append(args, "-fflags", "+genpts", "-err_detect", "ignore_err")
	}
	args = append(args, "-i", op.Source, "-map", "0", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy", "-c:v:0", encoder)
	for _, stream := range op.Media.Streams {
		if op.Rule.optional(stream) {
			args = append(args, "-map", "-0:"+strconv.Itoa(stream.Index))
		}
	}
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
			args = append(args, videoArgs(op, encoder, qualityArgs(encoder, *op.CRF, op.Media.Bitrate))...)
		} else {
			args = append(args, videoArgs(op, encoder, []string{"-b:v:0", strconv.FormatInt(int64(operationMbps(op)*1e6), 10)})...)
		}
		scale := ""
		if op.Dimensions[0] != op.Media.Width || op.Dimensions[1] != op.Media.Height {
			scale = fmt.Sprintf("scale=%d:%d", op.Dimensions[0], op.Dimensions[1])
		}
		if filters := videoFilters(op, scale); filters != "" {
			args = append(args, "-filter:v:0", filters)
		}
	}
	audio := 0
	for _, stream := range op.Media.Streams {
		if stream.CodecType != "audio" {
			continue
		}
		gain := 0.0
		if audio < len(op.Gains) {
			gain = op.Gains[audio]
		}
		if op.outputCodec(stream) != stream.CodecName || gain != 0 || op.remakes("audio") {
			arg := ":a:" + strconv.Itoa(audio)
			args = append(args, "-c"+arg, "aac", "-b"+arg, strconv.Itoa(aacBitrate(stream)), "-filter"+arg, op.repairFilter(stream)+"aresample=async=1"+gainFilter(gain))
		}
		audio++
	}
	if op.Muxer == "mp4" || op.Muxer == "mov" {
		flags := "+faststart"
		if op.makesHints() {
			flags += "+rtphint"
		}
		args = append(args, "-movflags", flags)
	}
	return append(args, "-progress", "pipe:1", "-f", op.Muxer, op.Output), nil
}

func runFFmpeg(ctx context.Context, ffmpeg, priority string, args []string, output io.Writer) (string, error) {
	command := exec.CommandContext(ctx, ffmpeg, args...)
	var tail media.Tail
	command.Stderr, command.Stdout = &tail, output
	err := media.Run(command, priority)
	if cause := context.Cause(ctx); cause != nil {
		return "", cause
	}
	return tail.String(), err
}

// ffmpegFailure is FFmpeg's reason as the panel shows it, without the folder of the file it worked on.
func ffmpegFailure(stderr, source string) error {
	const limit = 2000
	folder, _ := filepath.Split(source)
	if folder != "" {
		stderr = strings.ReplaceAll(stderr, folder, "")
	}
	if len(stderr) > limit {
		_, stderr, _ = strings.Cut(stderr[len(stderr)-limit:], "\n")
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
	if op.Rule.audioOnly() || op.Rule.repair() && !op.remakes("video") {
		codec = source.Codec
	}
	if result.Codec != codec {
		return encodingError("Output video codec failed validation")
	}
	if result.Width != op.Dimensions[0] || result.Height != op.Dimensions[1] ||
		!op.Rule.repair() && math.Abs(result.Duration-source.Duration) > max(0.25, source.Duration*0.001) {
		return encodingError("Output dimensions or duration failed validation")
	}
	if video := mainVideo(result.Streams); video == nil ||
		op.FPS != "" && math.Abs(frameRate(video.AvgFrameRate)-filterRate(op.FPS)) > filterRate(op.FPS)*0.02 ||
		op.Rule.Bits != 0 && !op.Rule.audioOnly() && strings.Contains(video.PixFmt, "10") != (op.Rule.Bits == 10) {
		return encodingError("Output frame rate or color failed validation")
	}
	type streamKey struct {
		kind, codec, tag, timecode string
	}
	keys := func(streams []mediaStream, original bool) []streamKey {
		var ordinary, data []streamKey
		for _, stream := range streams {
			if op.Rule.optional(stream) {
				continue
			}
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
					key.codec = op.outputCodec(stream)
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
