package rank

import (
	"math"
	"strconv"
	"testing"
)

// Whatever the verdicts and settings are, contradictory ones included, every rating is a usable number.
func FuzzRatings(f *testing.F) {
	f.Add(`{}`, []byte{0x01, 6, 0x12, 6, 0x02, 0})
	f.Add(`{"initialRating":"1e999","initialDeviation":0,"evidenceWeight":-1,"deviationFloor":"NaN"}`, []byte{0x01, 3, 0x01, 0})
	f.Add(`{"initialDeviation":1e9,"evidenceWeight":1e9,"deviationFloor":1e9}`, []byte{0x07, 6, 0x07, 6, 0x07, 6, 0x07, 6})
	f.Add(`{"genderBoxes":[{"id":"BOX-1"},{}],"categories":{"BOX-1":[{"id":"x","name":"X"}]}}`, []byte{0x67, 0x31})
	f.Fuzz(func(t *testing.T, stored string, battles []byte) {
		raw, _ := decode(stored).(map[string]any)
		settings := normalizeSettings(raw)
		enabled := false
		for id, on := range settings.boxes {
			enabled = enabled || on
			if !validCohort(id) || len(settings.categories[id]) == 0 {
				t.Errorf("box %q has the categories %v", id, settings.categories[id])
			}
		}
		if !enabled {
			t.Error("no box is enabled")
		}

		// Two bytes are a battle: who met, then the verdict and the levels they started with.
		var verdicts []verdict
		levels := map[string]int{}
		for ; len(battles) > 1 && len(verdicts) < 64; battles = battles[2:] {
			low, high := battles[0]>>4&7, battles[0]&7
			if low == high {
				continue
			}
			one, other := strconv.Itoa(int(min(low, high))), strconv.Itoa(int(max(low, high)))
			levels[one] = int(battles[1] >> 4)
			verdicts = append(verdicts, verdict{low: one, high: other, score: int(battles[1]&7) - verdictLimit})
		}
		ratings, thresholds := fit(verdicts, levels, settings.fitSettings)
		matches := 0
		for id, got := range ratings {
			matches += got.Matches
			if math.IsNaN(got.Rating) || math.IsInf(got.Rating, 0) {
				t.Errorf("%s is rated %v", id, got.Rating)
			}
			if !(got.Deviation >= settings.DeviationFloor && got.Deviation <= settings.InitialDeviation) {
				t.Errorf("%s has the deviation %v, outside %v to %v", id, got.Deviation, settings.DeviationFloor, settings.InitialDeviation)
			}
			if got.Wins+got.Losses+got.Draws != got.Matches {
				t.Errorf("%s has %+v", id, got)
			}
		}
		if matches != 2*len(verdicts) {
			t.Errorf("%d matches counted for %d battles", matches, len(verdicts))
		}
		if !(thresholds[0] < thresholds[1] && thresholds[1] < thresholds[2] && thresholds[2] < math.Inf(1)) {
			t.Errorf("the thresholds %v do not rise", thresholds)
		}
	})
}
