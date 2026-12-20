package rank

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestSharedVerdictProbabilities(t *testing.T) {
	// The browser and Python backend test these same ordinal intervals.
	path := filepath.Join("..", "..", "..", "..", "tests", "fixtures", "domain-parity.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		RankVerdicts []struct {
			Difference    float64
			Thresholds    [3]float64
			Probabilities []float64
		}
	}
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	if len(fixtures.RankVerdicts) == 0 {
		t.Fatal("no shared verdict cases")
	}
	for _, fixture := range fixtures.RankVerdicts {
		for index, want := range fixture.Probabilities {
			score, lead := index-verdictLimit, fixture.Difference
			size := score
			if score < 0 {
				size, lead = -score, -lead
			}
			low, high := verdictBounds(size, fixture.Thresholds)
			got := sigmoid(lead-low) - sigmoid(lead-high)
			if math.Abs(got-want) > 1e-12 {
				t.Errorf("score %d at lead %g: probability %g, want %g", score, fixture.Difference, got, want)
			}
		}
	}
}

func TestThresholdTermsStayFiniteAtExtremeLeads(t *testing.T) {
	for _, lead := range []float64{-1000, 1000} {
		for size := 0; size <= verdictLimit; size++ {
			for index := max(0, size-1); index <= min(size, verdictLimit-1); index++ {
				slope, bend := thresholdTerms(lead, size, index, constants.VerdictThresholds)
				if math.IsNaN(slope) || math.IsInf(slope, 0) || math.IsNaN(bend) || math.IsInf(bend, 0) || bend > 0 {
					t.Errorf("score %d at lead %g, threshold %d: slope %g, curvature %g", size, lead, index, slope, bend)
				}
			}
		}
	}
}
