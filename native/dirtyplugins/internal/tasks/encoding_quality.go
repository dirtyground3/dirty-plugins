package tasks

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type sampleWindow struct{ start, duration float64 }

func sampleWindows(duration float64) []sampleWindow {
	if duration <= float64(qualitySampleSeconds*len(qualitySamplePoints)) {
		return []sampleWindow{{0, max(0.5, duration)}}
	}
	windows := make([]sampleWindow, len(qualitySamplePoints))
	for i, point := range qualitySamplePoints {
		windows[i] = sampleWindow{max(0, duration*point-float64(qualitySampleSeconds)/2), qualitySampleSeconds}
	}
	return windows
}

type qualitySample struct {
	score float64
	size  int64
	err   error
}

var scorePattern = regexp.MustCompile(`VMAF score[:=]\s*([0-9.]+)`)

func (w *encodingWork) measureSample(ctx context.Context, window sampleWindow, crf, threads, number int) qualitySample {
	op, batch := w.op, w.batch
	video := mainVideo(op.Media.Streams)
	if video == nil {
		return qualitySample{err: encodingError("Exactly one video stream is required")}
	}
	resource := budgetHardware
	if strings.HasPrefix(op.Encoder, "lib") {
		resource = budgetSoftware
	}
	var result qualitySample
	slots := mediaSlots{budgetFFmpeg: 1, budgetCPU: threads, budgetQuality: 1}
	slots[resource] = 1
	result.err = batch.budget.withSlots(ctx, slots, func() error {
		clip := filepath.Join(op.Output+".quality", fmt.Sprintf("%d-%d.mkv", number, crf))
		start, duration := fmt.Sprintf("%.3f", window.start), fmt.Sprintf("%.3f", window.duration)
		scale := fmt.Sprintf("scale=%d:%d", op.Dimensions[0], op.Dimensions[1])
		args := []string{"-hide_banner", "-v", "error", "-nostdin", "-n", "-filter_threads", "1",
			"-ss", start, "-t", duration, "-threads", "1", "-i", op.Source, "-map", "0:V:0", "-an", "-sn", "-dn", "-vf", scale,
			"-fps_mode", "passthrough", "-c:v:0", op.Encoder}
		args = append(args, qualityArgs(op.Encoder, float64(crf), 0)...)
		args = append(args, seekableKeyframes(op.Encoder)...)
		if resource == budgetSoftware {
			args = append(args, "-preset", "medium")
		}
		args = append(args, gpuArgs(op.Encoder, batch.limits.GPU)...)
		args = append(args, "-threads:v:0", strconv.Itoa(threads), "-f", "matroska", clip)
		run := func(args []string) (string, error) {
			sampleCtx, cancel := context.WithTimeout(ctx, 15*time.Minute)
			defer cancel()
			output, err := runFFmpeg(sampleCtx, batch.tools.FFmpeg, batch.limits.Priority, args, nil)
			if err != nil {
				if cause := context.Cause(ctx); cause != nil {
					return "", cause
				}
				if sampleCtx.Err() != nil {
					return "", encodingError("Quality sample timed out")
				}
				return "", ffmpegFailure(output)
			}
			return output, nil
		}
		if _, err := run(args); err != nil {
			return err
		}
		defer os.Remove(clip)
		graph := fmt.Sprintf("[0:%d]%s:flags=bicubic,setpts=N/(25*TB),format=yuv420p[ref];"+
			"[1:v:0]setpts=N/(25*TB),format=yuv420p[dist];[dist][ref]libvmaf=n_threads=%d", video.Index, scale, threads)
		output, err := run([]string{"-hide_banner", "-v", "info", "-nostdin", "-filter_complex_threads", "1", "-ss", start, "-t", duration,
			"-threads", "1", "-i", op.Source, "-threads", "1", "-i", clip, "-lavfi", graph, "-f", "null", "-"})
		if err != nil {
			return err
		}
		match := scorePattern.FindStringSubmatch(output)
		if match == nil {
			return encodingError("FFmpeg did not report a VMAF score; an FFmpeg build with libvmaf is required")
		}
		info, err := os.Stat(clip)
		if err != nil {
			return err
		}
		result.score, result.size = mediaNumber(match[1]), info.Size()
		return nil
	})
	return result
}

func nextQualityValue(tested map[int]qualityChoice, target float64, bounds [2]int) int {
	low, high := bounds[0], bounds[1]
	good, bad := low-1, high+1
	for value, choice := range tested {
		if choice.VMAF >= target {
			good = max(good, value)
		}
	}
	for value, choice := range tested {
		if value > good && choice.VMAF < target {
			bad = min(bad, value)
		}
	}
	if bad-good <= 1 {
		return 0
	}
	var guess int
	switch {
	case good >= low && bad <= high:
		above, below := tested[good].VMAF, tested[bad].VMAF
		guess = good + int(math.RoundToEven((above-target)/max(0.01, above-below)*float64(bad-good)))
	case good >= low:
		guess = good + max(1, int(math.RoundToEven(tested[good].VMAF-target)))
	default:
		guess = bad - max(1, int(math.RoundToEven(target-tested[bad].VMAF)))
	}
	guess = min(max(guess, good+1, low), bad-1, high)
	if _, tried := tested[guess]; tried || guess < low || guess > high {
		return 0
	}
	return guess
}

func (w *encodingWork) searchQuality(ctx context.Context) (qualityChoice, error) {
	op, limits := w.op, w.batch.limits
	workdir := op.Output + ".quality"
	if err := os.Mkdir(workdir, 0700); err != nil {
		return qualityChoice{}, err
	}
	defer cleanupQuality(op.Output)
	windows := sampleWindows(op.Media.Duration)
	workers := min(len(windows), limits.Quality, limits.FFmpeg, limits.CPU)
	threads := min(limits.Threads, max(1, limits.CPU/workers))
	bounds := qualityCRFRange[op.Rule.Codec]
	value := int(encodingSpec.CRF[op.Rule.Codec][visualPreset(op.Rule.VMAF)])
	target := float64(op.Rule.VMAF)
	tested := map[int]qualityChoice{}
	best, fallback := 0, bounds[1]
	for test := 0; test < 4 && value > 0; test++ {
		w.report(fmt.Sprintf("Measuring quality (%d of 4)", test+1), nil)
		results := make([]qualitySample, len(windows))
		var group sync.WaitGroup
		for i, window := range windows {
			group.Go(func() { results[i] = w.measureSample(ctx, window, value, threads, i) })
		}
		group.Wait()
		var score, duration float64
		var total int64
		for i, result := range results {
			if result.err != nil {
				return qualityChoice{}, result.err
			}
			score += result.score
			total += result.size
			duration += windows[i].duration
		}
		score /= float64(len(windows))
		reached := score >= target
		tested[value] = qualityChoice{CRF: float64(value), VMAF: score, Mbps: float64(total) * 8 / duration / 1e6, Reached: reached}
		fallback = min(fallback, value)
		if reached {
			best = max(best, value)
		}
		value = nextQualityValue(tested, target, bounds)
	}
	if best == 0 {
		best = fallback
	}
	result := tested[best]
	result.VMAF, result.Mbps = rounded(result.VMAF, 100), rounded(result.Mbps, 1000)
	return result, nil
}
