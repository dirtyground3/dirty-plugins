package tasks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"slices"
	"strconv"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
)

const (
	noDamage = "No damage found"
	// A repair may drop frames that cannot be decoded, but not lose part of the video.
	repairKeeps = 0.98
)

var (
	// With -v level+warning every message names its level.
	damageMessage = regexp.MustCompile(`\[(error|fatal|panic)\]|\[warning\].*([Cc]orrupt|discontinuity)`)
	// Common in healthy videos that were cut or joined between keyframes, or whose
	// timestamps the discarded output would not accept.
	harmlessMessage = regexp.MustCompile(`\[null @|mmco: unref short failure|co located POCs unavailable`)
)

// damageScanner notices damage in FFmpeg's messages without keeping them.
type damageScanner struct {
	line  []byte
	found bool
}

func (s *damageScanner) Write(data []byte) (int, error) {
	for _, part := range bytes.SplitAfter(data, []byte("\n")) {
		if len(s.line) < 4096 {
			s.line = append(s.line, part...)
		}
		if bytes.HasSuffix(part, []byte("\n")) {
			s.found = s.found || damageMessage.Match(s.line) && !harmlessMessage.Match(s.line)
			s.line = s.line[:0]
		}
	}
	return len(data), nil
}

// trackHealth is what decoding every video or audio track of a file showed.
type trackHealth struct {
	damaged bool
	amount  float64 // decoded frames or seconds
	seconds float64 // where the track ends
}

type mediaHealth struct {
	video, audio trackHealth
	overstated   bool // the file claims to be longer than its tracks are
}

func (h mediaHealth) clean() bool { return !h.video.damaged && !h.audio.damaged && !h.overstated }

// overstates tells whether a file claims to last longer than its video and audio.
// Subtitles may outlast both, so a file that has some is not judged.
func overstates(info *mediaInfo, health mediaHealth) bool {
	if slices.ContainsFunc(info.Streams, func(stream mediaStream) bool { return stream.CodecType == "subtitle" }) {
		return false
	}
	end := max(health.video.seconds, health.audio.seconds)
	return end > 0 && end < info.Duration*repairKeeps && info.Duration-end > 2
}

// lost marks the tracks that hold clearly less than the source could show.
func (h mediaHealth) lost(source mediaHealth) mediaHealth {
	h.video.damaged = h.video.damaged || h.video.amount < source.video.amount*repairKeeps
	h.audio.damaged = h.audio.damaged || h.audio.amount < source.audio.amount*repairKeeps
	return h
}

func hasAudio(media *mediaInfo) bool {
	return slices.ContainsFunc(media.Streams, func(stream mediaStream) bool { return stream.CodecType == "audio" })
}

func (w *encodingWork) checkHealth(ctx context.Context, stage, path string, info *mediaInfo) (mediaHealth, error) {
	var health mediaHealth
	var err error
	if health.video, err = w.checkTracks(ctx, stage, path, "0:v"); err == nil && hasAudio(info) {
		health.audio, err = w.checkTracks(ctx, stage+" (audio)", path, "0:a")
	}
	health.overstated = overstates(info, health)
	return health, err
}

func (w *encodingWork) checkTracks(ctx context.Context, stage, path, tracks string) (trackHealth, error) {
	b := w.batch
	w.report(stage, nil)
	args := []string{"-hide_banner", "-v", "level+warning", "-nostats", "-nostdin"}
	if b.limits.Profile != "sequential" {
		args = append(args, "-threads", strconv.Itoa(b.limits.Decode), "-filter_threads", "1")
	}
	quick := tracks == "0:v" && w.op.Rule.Check == "quick"
	if quick {
		// Copying as well reads every packet, which shows where the video ends.
		args = append(args, "-skip_frame", "nokey", "-i", path, "-map", tracks, "-c", "copy", "-f", "null", "-")
	} else {
		args = append(args, "-i", path)
	}
	args = append(args, "-map", tracks, "-progress", "pipe:1", "-f", "null", "-")
	progress := media.Progress{Duration: max(1, w.op.Media.Duration), Update: func(fraction float64) { w.report(stage, &fraction) }}
	var messages damageScanner
	err := b.budget.withSlots(ctx, mediaSlots{budgetValidation: 1, budgetFFmpeg: 1, budgetCPU: b.limits.Decode}, func() error {
		command := exec.CommandContext(ctx, b.tools.FFmpeg, args...)
		command.Stdout, command.Stderr = &progress, &messages
		return media.Run(command, b.limits.Priority)
	})
	if cause := context.Cause(ctx); cause != nil {
		return trackHealth{}, cause
	}
	health := trackHealth{damaged: messages.found, amount: float64(progress.Frames), seconds: progress.Seconds}
	if tracks == "0:a" || quick {
		health.amount = min(progress.Seconds, progress.Duration) // damaged timestamps may lie far ahead
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		health.damaged, err = true, nil
	}
	return health, err
}

func (op *encodingOperation) remakes(kind string) bool {
	return op.Remade == kind || op.Remade == "both"
}

// repairFilter keeps damaged audio encodable: a broken frame may claim other
// channels or hold samples that are not numbers, and either stops FFmpeg.
func (op *encodingOperation) repairFilter(stream mediaStream) string {
	layouts := []string{"mono", "stereo", "2.1", "4.0", "5.0", "5.1", "6.1", "7.1"}
	if !op.remakes("audio") {
		return ""
	}
	filter := "aformat=sample_fmts=s16,"
	if stream.Channels < 1 || stream.Channels > len(layouts) {
		return filter
	}
	pan := "pan=" + layouts[stream.Channels-1]
	for channel := range stream.Channels {
		pan += fmt.Sprintf("|c%d=c%d", channel, channel)
	}
	return pan + "," + filter
}

func (op *encodingOperation) repairStage() string {
	switch {
	case op.remakes("video"):
		return "Re-encoding the damaged video"
	case op.remakes("audio"):
		return "Re-encoding the damaged audio"
	}
	return "Copying into a clean file"
}

// nextRepair adds what is still damaged to what the last attempt re-encoded.
// When that changes nothing, everything is re-encoded; false means it already was.
func nextRepair(remade string, health mediaHealth, audio bool) (string, bool) {
	all := "video"
	if audio {
		all = "both"
	}
	if remade == all {
		return remade, false
	}
	video := health.video.damaged || remade == "video"
	sound := audio && (health.audio.damaged || remade == "audio")
	next := ""
	switch {
	case video && sound:
		next = "both"
	case video:
		next = "video"
	case sound:
		next = "audio"
	}
	if next == remade {
		next = all
	}
	return next, true
}

// repair does the least that gives a file without errors: nothing for a healthy
// one, then a copy, then re-encoding only the video or the audio, then both.
// A direct repair starts by re-encoding what is damaged.
func (w *encodingWork) repair(ctx context.Context) error {
	op := w.op
	op.Remade = ""
	source, err := w.checkHealth(ctx, "Looking for damage", op.Source, op.Media)
	if err != nil {
		return err
	}
	if source.clean() {
		op.Status, op.Reason, w.skip = "unchanged", noDamage, noDamage
		return nil
	}
	if op.Rule.Direct {
		op.Remade, _ = nextRepair("", source, hasAudio(op.Media))
	}
	for {
		err := w.encodeWithProfile(ctx)
		if cause := context.Cause(ctx); cause != nil {
			return cause
		}
		health := source // an attempt that fails says nothing new
		if err == nil {
			result, err := probeMedia(ctx, w.batch.tools.FFprobe, op.Output, w.batch.limits.Priority)
			if err != nil {
				return err
			}
			if health, err = w.checkHealth(ctx, "Checking the result", op.Output, result); err != nil {
				return err
			}
			if health = health.lost(source); health.clean() {
				return nil
			}
		}
		next, more := nextRepair(op.Remade, health, hasAudio(op.Media))
		if !more {
			if err != nil {
				return err
			}
			return encodingError("Too damaged to repair; original retained")
		}
		if err := op.cleanupOutput(); err != nil {
			return err
		}
		op.Remade = next
	}
}
