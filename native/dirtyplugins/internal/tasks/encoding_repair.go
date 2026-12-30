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
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
)

const (
	noDamage       = "No damage found"
	errNoAnswer    = encodingError("The check gave no answer")
	streamingHints = "rtp " // the tag of their tracks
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
	amount  float64   // decoded frames or seconds
	seconds float64   // where the track ends
	tracks  []float64 // the amount of each, when there are several and they were decoded one by one
}

type mediaHealth struct {
	video, audio trackHealth
	overstated   bool // the file states a longer length than its tracks have
	stuck        bool // browsers play the video only from its beginning
	mute         bool // browsers cannot play the sound
	unsure       bool // a quick check gave no answer
}

func (h mediaHealth) clean() bool { return !h.video.damaged && !h.audio.damaged && !h.overstated }

// problem says why a file needs a repair, or nothing when it needs none.
func (h mediaHealth) problem() string {
	switch {
	case h.stuck:
		return "Browsers can play it only from the beginning"
	case h.mute:
		return "Browsers cannot play its audio"
	case h.overstated:
		return "Its ending is missing"
	case h.audio.damaged:
		return "Its sound is damaged"
	case h.video.damaged:
		return "Its picture is damaged"
	}
	return ""
}

// lastsLonger tells whether subtitles or data may outlast the video and audio of a file.
func lastsLonger(info *mediaInfo) bool {
	return slices.ContainsFunc(info.Streams, func(stream mediaStream) bool {
		return stream.CodecType == "subtitle" || stream.CodecType == "data"
	})
}

// overstates tells whether a file claims to last longer than its video and audio.
func overstates(info *mediaInfo, health mediaHealth) bool {
	if lastsLonger(info) {
		return false
	}
	end := max(health.video.seconds, health.audio.seconds)
	return end > 0 && end < info.Duration*repairKeeps && info.Duration-end > 2
}

// lost marks the tracks that hold clearly less than the source could show.
func (h mediaHealth) lost(source mediaHealth) mediaHealth {
	h.video.damaged = h.video.damaged || h.video.amount == 0 || h.video.amount < source.video.amount*repairKeeps
	h.audio.damaged = h.audio.damaged || h.audio.amount < source.audio.amount*repairKeeps
	for i, amount := range source.audio.tracks {
		h.audio.damaged = h.audio.damaged || i >= len(h.audio.tracks) || h.audio.tracks[i] < amount*repairKeeps
	}
	return h
}

func hasAudio(media *mediaInfo) bool {
	return slices.ContainsFunc(media.Streams, func(stream mediaStream) bool { return stream.CodecType == "audio" })
}

// checkHealth runs the checks that the rule has on.
func (w *encodingWork) checkHealth(ctx context.Context, stage, path string, info *mediaInfo) (mediaHealth, error) {
	var health mediaHealth
	var err error
	if !w.op.Playable || path != w.op.Source { // that is known about the source only
		health, err = w.look(ctx, path, info)
	}
	picture, sound := w.everything || w.op.Rule.checks("picture"), w.everything || w.op.Rule.checks("audio")
	if err == nil {
		err = w.read(ctx, stage, path, info, &health, picture, sound)
	}
	if picture && sound && (w.everything || w.op.Rule.checks("ending")) && !lastsLonger(info) {
		health.overstated = overstates(info, health) // the whole file tells more than its last packets
	}
	return health, err
}

// read decodes the picture, the sound or both, and adds what that shows to what is known.
func (w *encodingWork) read(ctx context.Context, stage, path string, info *mediaInfo, health *mediaHealth, picture, sound bool) (err error) {
	if picture {
		if health.video, err = w.checkTracks(ctx, stage, path, "0:v"); err != nil {
			return err
		}
	}
	if sound && hasAudio(info) {
		if health.audio, err = w.checkSound(ctx, stage+" (audio)", path, info); err != nil {
			return err
		}
	}
	health.video.damaged = health.video.damaged || health.stuck
	health.audio.damaged = health.audio.damaged || health.mute
	return nil
}

// checkSound decodes all audio tracks. A repair compares two files, so it takes several one by one:
// together they only tell where the longest ends.
func (w *encodingWork) checkSound(ctx context.Context, stage, path string, info *mediaInfo) (all trackHealth, err error) {
	count := 0
	for _, stream := range info.Streams {
		if stream.CodecType == "audio" {
			count++
		}
	}
	if count < 2 || w.op.CheckOnly {
		return w.checkTracks(ctx, stage, path, "0:a")
	}
	for i := range count {
		track, err := w.checkTracks(ctx, stage, path, "0:a:"+strconv.Itoa(i))
		if err != nil {
			return all, err
		}
		all.damaged = all.damaged || track.damaged
		all.amount, all.seconds = max(all.amount, track.amount), max(all.seconds, track.seconds)
		all.tracks = append(all.tracks, track.amount)
	}
	return all, nil
}

// look runs the checks that take a moment, without reading the file in full.
func (w *encodingWork) look(ctx context.Context, path string, info *mediaInfo) (health mediaHealth, err error) {
	rule := w.op.Rule
	health.mute = rule.checks("sound") && unplayableSound(info)
	for _, check := range []struct {
		name  string
		found *bool
		run   func(context.Context, string, *mediaInfo) (bool, error)
	}{{"jumps", &health.stuck, w.cannotJump}, {"ending", &health.overstated, w.endsEarly}} {
		if !rule.checks(check.name) {
			continue
		}
		if *check.found, err = check.run(ctx, path, info); err == errNoAnswer {
			health.unsure = true
		} else if err != nil {
			return health, err
		}
	}
	return health, nil
}

// ask has ffprobe read a small part of a file.
func (w *encodingWork) ask(ctx context.Context, path string, args ...string) ([]byte, error) {
	var answer bytes.Buffer
	err := runProbe(ctx, w.batch.tools.FFprobe, path, w.batch.limits.Priority, &answer, args...)
	if cause := context.Cause(ctx); cause != nil {
		return nil, cause
	}
	if err != nil {
		return nil, errNoAnswer // which says nothing against the file, nor for it
	}
	return answer.Bytes(), nil
}

// videoStart is the time of the first picture, which a jump into the file counts from.
func videoStart(video *mediaStream) float64 {
	start, _ := strconv.ParseFloat(video.StartTime, 64)
	return max(0, start)
}

// endsEarly finds a file that has nothing where its video should end.
func (w *encodingWork) endsEarly(ctx context.Context, path string, info *mediaInfo) (bool, error) {
	video := mainVideo(info.Streams)
	length, err := strconv.ParseFloat(video.Duration, 64)
	if err != nil || length <= 0 {
		if length = info.Duration; lastsLonger(info) {
			return false, nil
		}
	}
	start := videoStart(video)
	// ffprobe goes back to the last jump point, so it also shows a video that ends a little early.
	// Without a number of packets some FFmpeg versions now and then stop before the first.
	packets, err := w.ask(ctx, path, "-read_intervals", strconv.FormatFloat(start+max(0, length-2), 'f', 3, 64)+"%+#1000000",
		"-show_entries", "packet=codec_type,pts_time", "-of", "csv=p=0")
	if err != nil {
		return false, err
	}
	for line := range strings.Lines(string(packets)) {
		if kind, at, _ := strings.Cut(strings.TrimSpace(line), ","); kind == "video" || kind == "audio" {
			at, _, _ = strings.Cut(at, ",")
			if seconds, err := strconv.ParseFloat(at, 64); err == nil && seconds >= start+min(length*repairKeeps, length-2) {
				return false, nil
			}
		}
	}
	return true, nil
}

// unplayableSound finds a video that plays in browsers only while Stash converts its sound
// live, a stream that cannot go on once it is interrupted. The track that plays decides.
func unplayableSound(info *mediaInfo) bool {
	var played *mediaStream
	for i, stream := range info.Streams {
		if stream.CodecType == "audio" && (played == nil || played.Disposition["default"] == 0 && stream.Disposition["default"] != 0) {
			played = &info.Streams[i]
		}
	}
	return played != nil && slices.Contains(browserVideo, info.Codec) && !slices.Contains(browserAudio, played.CodecName)
}

// cannotJump finds an H.264 video whose jump points are ordinary pictures. FFmpeg starts
// from them without a message, but a browser shows nothing until a true one comes.
func (w *encodingWork) cannotJump(ctx context.Context, path string, info *mediaInfo) (bool, error) {
	if info.Codec != "h264" {
		return false, nil
	}
	video := mainVideo(info.Streams)
	points := make([]string, 0, 3)
	for _, part := range []float64{0.2, 0.5, 0.8} {
		points = append(points, strconv.FormatFloat(videoStart(video)+info.Duration*part, 'f', 3, 64)+"%+#1")
	}
	pictures, err := w.ask(ctx, path, "-select_streams", strconv.Itoa(video.Index), "-read_intervals", strings.Join(points, ","),
		"-show_entries", "frame=key_frame", "-of", "csv=p=0")
	return bytes.Count(pictures, []byte("0")) > 1, err // one bad join is no reason to re-encode
}

// findDamage reads the whole file and changes nothing.
func (w *encodingWork) findDamage(ctx context.Context) error {
	op := w.op
	if err := unchangedSource(op); err != nil {
		return err
	}
	health, err := w.checkHealth(ctx, "Looking for damage", op.Source, op.Media)
	if err != nil {
		return err
	}
	if op.Status, op.Reason = "found", health.problem(); op.Reason == "" {
		return w.leave(health)
	}
	return nil
}

// leave ends the work on a file without damage, unless a check gave no answer.
func (w *encodingWork) leave(health mediaHealth) error {
	if health.unsure {
		return errNoAnswer
	}
	w.op.Status, w.op.Reason, w.skip = "unchanged", noDamage, noDamage
	return nil
}

func (w *encodingWork) checkTracks(ctx context.Context, stage, path, tracks string) (trackHealth, error) {
	b := w.batch
	w.report(stage, nil)
	args := []string{"-hide_banner", "-v", "level+warning", "-nostats", "-nostdin"}
	if b.limits.Profile != "sequential" {
		args = append(args, "-threads", strconv.Itoa(b.limits.Decode), "-filter_threads", "1")
	}
	quick := tracks == "0:v" && (w.op.Rule.Check == "quick" || !w.op.Rule.checks("picture")) && !w.everyFrame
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
	if tracks != "0:v" || quick {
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
	op.Remade, op.NoHints, op.KeepOriginal = "", false, false
	source, err := w.checkHealth(ctx, "Looking for damage", op.Source, op.Media)
	if err != nil {
		return err
	}
	if source.clean() {
		return w.leave(source)
	}
	if everyFrame := op.Rule.replaces() && op.Rule.Check == "quick"; everyFrame || len(op.Rule.Skip) > 0 {
		// Compare all of both files, and every frame when the original will be deleted.
		w.everything, w.everyFrame = true, op.Rule.replaces()
		stage := "Checking the whole file"
		if w.everyFrame {
			stage = "Checking every frame"
		}
		if err := w.read(ctx, stage, op.Source, op.Media, &source, everyFrame || !op.Rule.checks("picture"), !op.Rule.checks("audio")); err != nil {
			return err
		}
		if !lastsLonger(op.Media) {
			source.overstated = overstates(op.Media, source)
		}
		if source.clean() { // the short look was wrong
			return w.leave(source)
		}
	}
	// Other programs may still read a track that FFmpeg cannot.
	op.KeepOriginal = op.Rule.replaces() && hasAudio(op.Media) && (source.audio.amount == 0 || slices.Contains(source.audio.tracks, 0))
	switch {
	case op.Rule.Direct:
		op.Remade, _ = nextRepair("", source, hasAudio(op.Media))
	case source.stuck || source.mute: // a copy would keep these
		kept := mediaHealth{video: trackHealth{damaged: source.stuck}, audio: trackHealth{damaged: source.mute}}
		op.Remade, _ = nextRepair("", kept, hasAudio(op.Media))
	}
	for {
		err := w.encodeWithProfile(ctx)
		if cause := context.Cause(ctx); cause != nil {
			return cause
		}
		if err != nil && op.makesHints() {
			// FFmpeg cannot make hints for every codec, and they are no reason to give up a repair.
			op.NoHints = true
			if err := op.cleanupOutput(); err != nil {
				return err
			}
			continue
		}
		health := source // an attempt that fails says nothing new
		if err == nil {
			result, err := op.Rule.probe(ctx, w.batch.tools.FFprobe, op.Output, w.batch.limits.Priority)
			if err != nil {
				return err
			}
			if health, err = w.checkHealth(ctx, "Checking the result", op.Output, result); err != nil {
				return err
			}
			if health.unsure {
				return encodingError("Could not check the repaired file; original retained")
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
