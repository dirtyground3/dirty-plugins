package tasks

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// testdata/encoding_digests.json holds the hashes of rules saved before 1.2.0.
// Existing completed outputs and quality searches are found by them. The digest of a
// rule set is of its rules without the triggers they once had; it is compared, never looked up.
func TestEncodingDigestsMatchSavedRecords(t *testing.T) {
	raw, err := os.ReadFile("testdata/encoding_digests.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Rules        []encodingRule `json:"rules"`
		RulesDigest  string         `json:"rulesDigest"`
		ActionKeys   []string       `json:"actionKeys"`
		CompletedKey string         `json:"completedKey"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if got := rulesDigest(fixture.Rules); got != fixture.RulesDigest {
		t.Errorf("rules digest %s, want %s", got, fixture.RulesDigest)
	}
	for i, rule := range fixture.Rules {
		if got := rule.actionKey(); got != fixture.ActionKeys[i] {
			t.Errorf("rule %s action key %s, want %s", rule.ID, got, fixture.ActionKeys[i])
		}
	}
	op := encodingOperation{FileID: "42", ActionKey: fixture.ActionKeys[0]}
	if got := op.completedKey(); got != fixture.CompletedKey {
		t.Errorf("completed key %s, want %s", got, fixture.CompletedKey)
	}
	legacy := fixture.Rules[2]
	if legacy.ID != "7" || !legacy.audioOnly() || legacy.Action != "reencode" || legacy.Mbps != 1.5 || fixture.Rules[1].Mbps != 10 {
		t.Errorf("rules read incorrectly: %+v %+v", legacy, fixture.Rules[1])
	}
	// A rule written back keeps every stored field, so later hashes stay the same.
	var again encodingRule
	if err := json.Unmarshal(mustJSON(fixture.Rules[1]), &again); err != nil || again.actionKey() != fixture.ActionKeys[1] {
		t.Errorf("round trip changed the rule: %v", err)
	}
	// Saved keys hold the quality sample duration as 4.0, even though its
	// numeric value is an integer.
	quality := encodingOperation{Rule: encodingRule{Codec: "h264", raw: map[string]any{"vmaf": 95}},
		QuickHash: "preview-hash", Identity: &sourceIdentity{Size: 25000000}, Dimensions: []int{1920, 1080}}
	if want := "e660a824e85a7800ab4a62621caef5f1ce410c714d21bc39ac195f44eb8b649d"; quality.searchKey("libx264") != want {
		t.Errorf("quality key %s, want %s", quality.searchKey("libx264"), want)
	}
}

// The browser shows the same estimates and is tested with the same cases.
func TestSharedEncodingRules(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "tests", "fixtures", "domain-parity.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		Encoding []struct {
			Name          string
			Width, Height int
			Rule          encodingRule
			FPS           float64
			SourceBitrate float64
			Expected      struct {
				Size []int
				Mbps float64
			}
		}
		EncodingExtras []struct{ Options, Filters, Encoder, Error string }
		Presets        []struct {
			Codec, Preset string
			VMAF          number
			CRF           float64
		}
	}
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	if len(fixtures.Encoding) == 0 || len(fixtures.EncodingExtras) == 0 || len(fixtures.Presets) == 0 {
		t.Fatal("no shared encoding cases")
	}
	for _, fixture := range fixtures.Encoding {
		size := resizeDimensions(fixture.Rule, fixture.Width, fixture.Height)
		mbps, err := targetMbps(fixture.Rule, size, &mediaInfo{FPS: fixture.FPS, Bitrate: fixture.SourceBitrate})
		if err != nil || !slices.Equal(size, fixture.Expected.Size) || math.Abs(mbps-fixture.Expected.Mbps) > 1e-7 {
			t.Errorf("%s: %v at %g Mbps (%v), want %+v", fixture.Name, size, mbps, err, fixture.Expected)
		}
	}
	for _, fixture := range fixtures.EncodingExtras {
		got := ""
		if err := (encodingRule{Options: fixture.Options, Filters: fixture.Filters, Encoder: fixture.Encoder}).checkExtras(); err != nil {
			got = err.Error()
		}
		if got != fixture.Error {
			t.Errorf("%q %q: %q, want %q", fixture.Options, fixture.Filters, got, fixture.Error)
		}
	}
	for _, fixture := range fixtures.Presets {
		preset := visualPreset(fixture.VMAF)
		if crf := encodingSpec.CRF[fixture.Codec][preset]; preset != fixture.Preset || crf != fixture.CRF {
			t.Errorf("%s VMAF %v: %s at CRF %g, want %s at %g", fixture.Codec, fixture.VMAF, preset, crf, fixture.Preset, fixture.CRF)
		}
	}
}

func TestFrameRateLimit(t *testing.T) {
	for _, test := range []struct {
		source string
		limit  number
		want   string
	}{
		{"60000/1001", 30, "60000/2002"},
		{"50/1", 30, "50/2"},
		{"120/1", 30, "120/4"},
		{"30000/1001", 30, ""},
		{"25/1", 60, ""},
		{"60/1", 0, ""},
		{"40/1", 30, "30"}, // half would be too low
		{"0/0", 30, ""},
	} {
		media := &mediaInfo{Streams: []mediaStream{{CodecType: "video", AvgFrameRate: test.source}}}
		if got := outputRate(encodingRule{FPS: test.limit}, media); got != test.want {
			t.Errorf("%s limited to %v: %q, want %q", test.source, test.limit, got, test.want)
		}
	}
}

func TestVideoArguments(t *testing.T) {
	op := &encodingOperation{FPS: "60/2"}
	args := func(encoder, speed string, bits number) string {
		op.Rule.Speed, op.Rule.Bits = speed, bits
		return strings.Join(videoArgs(op, encoder, nil), " ")
	}
	for _, test := range []struct{ got, want string }{
		{args("libx265", "", 0), "-preset:v:0 medium"},
		{args("libx265", "slow", 10), "-preset:v:0 slow"},
		{args("libx265", "slow", 10), "-pix_fmt:v:0 yuv420p10le"},
		{args("hevc_nvenc", "veryslow", 10), "-preset:v:0 p7"},
		{args("hevc_nvenc", "", 10), "-pix_fmt:v:0 p010le"},
		{args("h264_qsv", "faster", 8), "-preset:v:0 faster"},
		{args("h264_qsv", "faster", 8), "-pix_fmt:v:0 nv12"},
		{args("h264_amf", "veryslow", 0), "-quality:v:0 quality"},
		{args("h264_amf", "fast", 0), "-quality:v:0 speed"},
	} {
		if !strings.Contains(test.got+" ", test.want+" ") {
			t.Errorf("%q does not contain %q", test.got, test.want)
		}
	}
	if got := args("h264_nvenc", "", 0); strings.Contains(got, "preset") || strings.Contains(got, "pix_fmt") {
		t.Errorf("defaults changed: %s", got)
	}
	if got := videoFilters(op, "scale=2:2") + " " + videoFilters(op, ""); got != "fps=60/2,scale=2:2 fps=60/2" {
		t.Errorf("filters: %s", got)
	}
	// A quality measured with other settings does not hold for this encode.
	search := encodingOperation{Rule: encodingRule{Codec: "hevc", raw: map[string]any{"vmaf": 95}}, Identity: &sourceIdentity{}}
	before := search.searchKey("libx265")
	search.Rule.Speed = "slow"
	if search.searchKey("libx265") == before {
		t.Error("the quality search ignores the speed")
	}
}
