package rank

import (
	"encoding/json"
	"maps"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// sharedRules reads the inputs and answers the browser is tested with too.
func sharedRules(t *testing.T, into any) {
	t.Helper()
	file, err := os.Open(filepath.Join("..", "..", "..", "..", "tests", "fixtures", "domain-parity.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	decoder := json.NewDecoder(file)
	decoder.UseNumber()
	if err := decoder.Decode(into); err != nil {
		t.Fatal(err)
	}
}

func TestSharedSettings(t *testing.T) {
	type entry struct {
		ID      string
		Enabled bool
	}
	var fixtures struct {
		Rank []struct {
			Name     string
			Input    map[string]any
			Expected struct {
				fitSettings
				GenderBoxes        []entry
				CategoriesByCohort map[string][]entry
			}
		}
	}
	sharedRules(t, &fixtures)
	if len(fixtures.Rank) == 0 {
		t.Fatal("no shared settings cases")
	}
	enabled := func(entries []entry) map[string]bool {
		result := map[string]bool{}
		for _, item := range entries {
			result[item.ID] = item.Enabled
		}
		return result
	}
	for _, fixture := range fixtures.Rank {
		got, want := normalizeSettings(fixture.Input), fixture.Expected
		if got.fitSettings != want.fitSettings {
			t.Errorf("%s: fit settings %+v, want %+v", fixture.Name, got.fitSettings, want.fitSettings)
		}
		if boxes := enabled(want.GenderBoxes); !maps.Equal(got.boxes, boxes) {
			t.Errorf("%s: boxes %v, want %v", fixture.Name, got.boxes, boxes)
		}
		for cohort := range got.boxes {
			if want := enabled(want.CategoriesByCohort[cohort]); !maps.Equal(got.categories[cohort], want) {
				t.Errorf("%s: %s categories %v, want %v", fixture.Name, cohort, got.categories[cohort], want)
			}
		}
	}
}

func TestSharedVerdictProbabilities(t *testing.T) {
	// The browser tests these same ordinal intervals.
	var fixtures struct {
		RankVerdicts []struct {
			Difference    float64
			Thresholds    [3]float64
			Probabilities []float64
		}
	}
	sharedRules(t, &fixtures)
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
