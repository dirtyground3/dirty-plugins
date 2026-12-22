package tasks

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"strconv"
)

const (
	volumeTarget    = -16.0 // LUFS, a usual level for online video
	volumeSilence   = -60.0 // quieter tracks hold no sound worth raising
	volumeMaxGain   = 20.0
	volumeTolerance = 1.0 // a smaller difference is hard to hear
	alreadyLevel    = "Its volume is already level"
)

var integratedLoudness = regexp.MustCompile(`(?m)^\s*I:\s+(\S+) LUFS`)

// volumeGain is how many decibels bring a track to the target; 0 leaves it alone.
func volumeGain(loudness float64) float64 {
	gain := volumeTarget - loudness
	if !(loudness > volumeSilence) || math.Abs(gain) < volumeTolerance {
		return 0
	}
	return rounded(max(-volumeMaxGain, min(gain, volumeMaxGain)), 10)
}

// gainFilter moves the whole track by one amount, so quiet and loud scenes keep
// their difference. The limiter only catches peaks that a raise would distort.
func gainFilter(gain float64) string {
	if gain == 0 {
		return ""
	}
	filter := ",volume=" + strconv.FormatFloat(gain, 'f', -1, 64) + "dB"
	if gain > 0 {
		filter += ",alimiter=limit=0.84:level=0"
	}
	return filter
}

// measureVolume finds the gain of every audio track. A file that needs none, and
// whose audio is all the rule would change, stays as it is.
func (w *encodingWork) measureVolume(ctx context.Context) error {
	op, gains, needed := w.op, []float64{}, false
	for _, stream := range op.Media.Streams {
		if stream.CodecType != "audio" {
			continue
		}
		gain := 0.0
		if outputCodec(stream, op.Rule) == "aac" {
			loudness, err := w.trackLoudness(ctx, len(gains))
			if err != nil {
				return err
			}
			gain = volumeGain(loudness)
		}
		gains, needed = append(gains, gain), needed || gain != 0
	}
	op.Gains = gains
	plain := op.Rule
	plain.Level = false
	if op.Rule.audioOnly() && !needed && !convertsAudio(op.Media, plain) {
		op.Status, op.Reason, w.skip = "unchanged", alreadyLevel, alreadyLevel
	}
	return nil
}

func (w *encodingWork) trackLoudness(ctx context.Context, track int) (float64, error) {
	const stage = "Measuring volume"
	w.report(stage, nil)
	args := []string{"-hide_banner", "-v", "info", "-nostats", "-nostdin", "-i", w.op.Source, "-map", fmt.Sprintf("0:a:%d", track),
		"-filter:a", "ebur128=framelog=verbose", "-progress", "pipe:1", "-f", "null", "-"}
	var summary string
	err := w.batch.budget.withSlots(ctx, mediaSlots{budgetFFmpeg: 1, budgetAudio: 1, budgetCPU: 1}, func() error {
		var err error
		summary, err = w.runMedia(ctx, stage, args)
		return err
	})
	if err != nil {
		return 0, err
	}
	found := integratedLoudness.FindAllStringSubmatch(summary, -1)
	if len(found) == 0 {
		return 0, encodingError("Could not measure the volume")
	}
	loudness, err := strconv.ParseFloat(found[len(found)-1][1], 64)
	if err != nil {
		return 0, encodingError("Could not measure the volume")
	}
	return loudness, nil
}
