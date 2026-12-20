package rank

import "math"

// A 400-point gap means 10:1 odds. All fitting uses log-odds until publication.
const (
	ratingScale         = 173.7178
	fitTolerance        = 1e-5
	maxSweeps           = 5000
	maxStep             = 2.0
	verdictLimit        = 3
	minimumThresholdGap = 0.05
)

type rating struct {
	Rating      float64 `json:"rating"`
	Deviation   float64 `json:"deviation"`
	Matches     int     `json:"matches"`
	Wins        int     `json:"wins"`
	Losses      int     `json:"losses"`
	Draws       int     `json:"draws"`
	LastRatedAt *string `json:"lastRatedAt"`
}

type verdict struct {
	low, high            string
	score, confirmations int
	updatedAt            string
}

type matchup struct{ favoured, other, size int }

type game struct {
	opponent, size int
	side           float64
}

type competitor struct {
	id                     string
	parent                 int
	games                  []game
	mean, precision, theta float64
	result                 rating
}

func sigmoid(value float64) float64 {
	if value >= 0 {
		return 1 / (1 + math.Exp(-value))
	}
	exponential := math.Exp(value)
	return exponential / (1 + exponential)
}

func verdictBounds(size int, thresholds [3]float64) (float64, float64) {
	switch size {
	case 0:
		return -thresholds[0], thresholds[0]
	case verdictLimit:
		return thresholds[2], math.Inf(1)
	default:
		return thresholds[size-1], thresholds[size]
	}
}

// Gradient and negative curvature of a verdict in the favoured performer's lead.
func differenceTerms(lead float64, size int, thresholds [3]float64) (float64, float64) {
	low, high := verdictBounds(size, thresholds)
	lower, upper := sigmoid(lead-low), sigmoid(lead-high)
	return 1 - lower - upper, lower*(1-lower) + upper*(1-upper)
}

// Differentiate log(sigmoid(lead-low) * sigmoid(high-lead) * (1-exp(low-high))).
// This form stays finite even when both logistic CDF values round to one.
func thresholdTerms(lead float64, size, index int, thresholds [3]float64) (float64, float64) {
	low, high := verdictBounds(size, thresholds)
	lower, upper := sigmoid(lead-low), sigmoid(lead-high)
	ratio := 1 / math.Expm1(high-low)
	bend := ratio * (1 + ratio)
	switch {
	case size == 0:
		return upper + 1 - lower + 2*ratio, -lower*(1-lower) - upper*(1-upper) - 4*bend
	case index == size-1:
		return lower - 1 - ratio, -lower*(1-lower) - bend
	default:
		return upper + ratio, -upper*(1-upper) - bend
	}
}

func performerTerms(people []competitor, index int, weight float64, thresholds [3]float64) (float64, float64) {
	person := people[index]
	gradient, curvature := (person.mean-person.theta)*person.precision, person.precision
	for _, game := range person.games {
		lead := (person.theta - people[game.opponent].theta) * game.side
		slope, bend := differenceTerms(lead, game.size, thresholds)
		gradient += weight * slope * game.side
		curvature += weight * bend
	}
	return gradient, curvature
}

func countVerdict(person *competitor, direction int, time string) {
	person.result.Matches++
	switch {
	case direction > 0:
		person.result.Wins++
	case direction < 0:
		person.result.Losses++
	default:
		person.result.Draws++
	}
	if time != "" && (person.result.LastRatedAt == nil || time > *person.result.LastRatedAt) {
		person.result.LastRatedAt = &time
	}
}

func fit(verdicts []verdict, levels map[string]int, settings fitSettings) (map[string]rating, [3]float64) {
	defaults := constants.VerdictThresholds
	thresholds := defaults
	indices := map[string]int{}
	var people []competitor
	add := func(id string) int {
		if index, exists := indices[id]; exists {
			return index
		}
		start, deviation := settings.InitialRating, settings.InitialDeviation
		if level := levels[id]; level > 0 && level <= len(constants.LevelOffsets) {
			start += constants.LevelOffsets[level-1] * deviation
			deviation *= constants.LevelDeviation
		}
		index := len(people)
		indices[id] = index
		mean, precision := (start-settings.InitialRating)/ratingScale, ratingScale/deviation
		people = append(people, competitor{id: id, parent: index, mean: mean, theta: mean, precision: precision * precision})
		return index
	}
	root := func(index int) int {
		for people[index].parent != index {
			people[index].parent = people[people[index].parent].parent
			index = people[index].parent
		}
		return index
	}
	var users [3][]matchup
	for _, verdict := range verdicts {
		score := max(-verdictLimit, min(verdictLimit, verdict.score))
		favoured, other := verdict.low, verdict.high
		size := score
		if score < 0 {
			favoured, other = other, favoured
			size = -score
		}
		a, b := add(favoured), add(other)
		people[a].games = append(people[a].games, game{b, size, 1})
		people[b].games = append(people[b].games, game{a, size, -1})
		countVerdict(&people[indices[verdict.low]], score, verdict.updatedAt)
		countVerdict(&people[indices[verdict.high]], -score, verdict.updatedAt)
		people[root(a)].parent = root(b)
		match := matchup{a, b, size}
		if size > 0 {
			users[size-1] = append(users[size-1], match)
		}
		if size < verdictLimit {
			users[size] = append(users[size], match)
		}
	}
	// The prior alone determines each connected group's precision-weighted mean.
	// Recenter each group every sweep to settle that direction immediately.
	members := make([][]int, len(people))
	for index := range people {
		parent := root(index)
		members[parent] = append(members[parent], index)
	}
	for range maxSweeps {
		largest := 0.0
		for index := range people {
			slope, bend := performerTerms(people, index, settings.EvidenceWeight, thresholds)
			step := max(-maxStep, min(maxStep, slope/bend))
			people[index].theta += step
			largest = max(largest, math.Abs(step))
		}
		for _, group := range members {
			if len(group) == 0 {
				continue
			}
			var total, precision float64
			for _, index := range group {
				person := people[index]
				total += (person.theta - person.mean) * person.precision
				precision += person.precision
			}
			shift := total / precision
			for _, index := range group {
				people[index].theta -= shift
			}
			largest = max(largest, math.Abs(shift))
		}
		for index := range thresholds {
			gradient, curvature := defaults[index]-thresholds[index], -1.0
			for _, match := range users[index] {
				lead := people[match.favoured].theta - people[match.other].theta
				slope, bend := thresholdTerms(lead, match.size, index, thresholds)
				gradient += settings.EvidenceWeight * slope
				curvature += settings.EvidenceWeight * bend
			}
			step := max(-maxStep, min(maxStep, -gradient/min(curvature, -1)))
			lowest, highest := minimumThresholdGap, math.Inf(1)
			if index > 0 {
				lowest = thresholds[index-1] + minimumThresholdGap
			}
			if index+1 < len(thresholds) {
				highest = thresholds[index+1] - minimumThresholdGap
			}
			moved := max(lowest, min(highest, thresholds[index]+step)) - thresholds[index]
			thresholds[index] += moved
			largest = max(largest, math.Abs(moved))
		}
		if largest < fitTolerance {
			break
		}
	}
	result := make(map[string]rating, len(people))
	for index, person := range people {
		_, curvature := performerTerms(people, index, settings.EvidenceWeight, thresholds)
		person.result.Rating = settings.InitialRating + ratingScale*person.theta
		person.result.Deviation = min(settings.InitialDeviation, max(settings.DeviationFloor, ratingScale/math.Sqrt(curvature)))
		result[person.id] = person.result
	}
	return result, thresholds
}
