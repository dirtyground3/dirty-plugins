package tasks

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

func resizeDimensions(rule encodingRule, width, height int) []int {
	if rule.Action != "resize" {
		return []int{width, height}
	}
	bw, bh := float64(rule.Width), float64(rule.Height)
	if height > width && bw > bh {
		bw, bh = bh, bw
	}
	factor := min(1, bw/float64(width), bh/float64(height))
	if factor == 1 {
		return []int{width, height}
	}
	return []int{max(2, int(float64(width)*factor)/2*2), max(2, int(float64(height)*factor)/2*2)}
}

// reducedRate is the frame rate after the rule's limit, and how many source
// frames make one output frame. Whole divisions drop frames evenly: 59.94 becomes
// 29.97 and 50 becomes 25. A rate that would fall far below the limit gets the limit.
func reducedRate(fps float64, limit number) (rate float64, divisor int) {
	if limit <= 0 || fps <= float64(limit)*1.02 {
		return fps, 1
	}
	divisor = int(math.Ceil(fps/float64(limit) - 0.02))
	if rate = fps / float64(divisor); rate < float64(limit)*0.8 {
		return float64(limit), 0
	}
	return rate, divisor
}

// outputRate is the value of FFmpeg's fps filter, or empty when the rate stays.
func outputRate(rule encodingRule, media *mediaInfo) string {
	video := mainVideo(media.Streams)
	if video == nil || rule.audioOnly() {
		return ""
	}
	rate, divisor := reducedRate(frameRate(video.AvgFrameRate), rule.FPS)
	if divisor == 1 {
		return ""
	}
	top, bottom, _ := strings.Cut(video.AvgFrameRate, "/")
	below, err := strconv.Atoi(bottom)
	if divisor == 0 || err != nil {
		return strconv.FormatFloat(rate, 'f', -1, 64)
	}
	return top + "/" + strconv.Itoa(below*divisor)
}

// constantQuality is the CRF of a preset or of the quality slider.
func constantQuality(rule encodingRule) (float64, bool) {
	if rule.Quality == "crf" {
		return float64(rule.CRF), true
	}
	crf, found := encodingSpec.CRF[rule.Codec][rule.Quality]
	return crf, found
}

// typicalMbps is the usual 1080p bitrate of a CRF. It follows the measured
// presets: each step multiplies the bitrate by the same factor.
func typicalMbps(codec string, crf float64) float64 {
	values, rates := encodingSpec.CRF[codec], encodingSpec.QualityMbps1080[codec]
	other := "small"
	if crf < values["balanced"] {
		other = "high"
	}
	steps := (crf - values["balanced"]) / (values[other] - values["balanced"])
	return rates["balanced"] * math.Pow(rates[other]/rates["balanced"], steps)
}

func targetMbps(rule encodingRule, dimensions []int, media *mediaInfo) (float64, error) {
	switch rule.Quality {
	case "custom", "":
		return float64(rule.Mbps), nil
	case "source":
		if media.Bitrate == 0 {
			return 0, encodingError("Video bitrate is unknown; cannot keep the source bitrate")
		}
		return rounded(media.Bitrate/1e6, 1000), nil
	}
	quality := rule.Quality
	if quality == "visual" {
		quality = visualPreset(rule.VMAF)
	}
	base := encodingSpec.QualityMbps1080[rule.Codec][quality]
	if quality == "crf" {
		base = typicalMbps(rule.Codec, float64(rule.CRF))
	}
	fps, _ := reducedRate(cmp.Or(media.FPS, 30), rule.FPS)
	pixels := max(1, float64(dimensions[0])*float64(dimensions[1])) / (1920 * 1080)
	motion := math.Sqrt(max(1, min(fps, 120)/30))
	return rounded(max(0.2, base*math.Pow(pixels, 0.75)*motion), 100), nil
}

func visualPreset(vmaf number) string {
	switch {
	case vmaf >= 96:
		return "high"
	case vmaf >= 94:
		return "balanced"
	default:
		return "small"
	}
}

func rounded(value, places float64) float64 { return math.RoundToEven(value*places) / places }

// browserAudio is the audio that Stash sends to browsers without a live conversion.
var browserAudio = []string{"aac", "mp3", "opus", "vorbis"}

// browserVideo is the video that browsers play.
var browserVideo = []string{"h264", "hevc", "vp8", "vp9", "av1"}

func outputCodec(stream mediaStream, rule encodingRule) string {
	if stream.CodecType == "audio" && stream.CodecName != "" && rule.Audio != "keep" && !rule.repair() &&
		(rule.Level || !slices.Contains(browserAudio, stream.CodecName)) {
		return "aac"
	}
	return stream.CodecName
}

func (op *encodingOperation) outputCodec(stream mediaStream) string {
	if op.remakes("audio") && stream.CodecType == "audio" && stream.CodecName != "" {
		return "aac"
	}
	return outputCodec(stream, op.Rule)
}

func convertsAudio(media *mediaInfo, rule encodingRule) bool {
	return slices.ContainsFunc(media.Streams, func(stream mediaStream) bool { return outputCodec(stream, rule) != stream.CodecName })
}

func aacBitrate(stream mediaStream) int { return 96000 * max(1, cmp.Or(stream.Channels, 2)) }

// optional tells whether a repair goes on without a stream that players do not use. FFmpeg writes the text track
// of chapters itself and seems to copy ID3 tags, but the file then lacks their track.
// A repair that deletes the original keeps to streams known to be useless.
func (r encodingRule) optional(stream mediaStream) bool {
	return r.repair() && stream.CodecType == "data" && !timecodeStream(stream) &&
		(!r.replaces() || slices.Contains([]string{"rtp ", "text", "mp4s", "ID3 "}, stream.CodecTagString))
}

// dropsData tells whether a repaired copy lacks data tracks that a repair keeps when it deletes the original.
func (op *encodingOperation) dropsData() bool {
	replacing := op.Rule
	replacing.Replace = true
	return op.Rule.repair() && op.Media != nil && slices.ContainsFunc(op.Media.Streams, func(stream mediaStream) bool {
		return op.Rule.optional(stream) && !replacing.optional(stream)
	})
}

// mayLack tells whether a repaired file, clearly shorter than its original should be, may miss something
// the original has: a copy of all that was stored would be as large.
func (op *encodingOperation) mayLack(output *mediaInfo, size int64) bool {
	return output.Duration < op.Media.Duration*repairKeeps &&
		(op.remakes("video") || float64(size) < float64(op.Identity.Size)*repairKeeps)
}

// makesHints tells whether a repair gives its file streaming hints like the source has. They
// describe where a file stores its media, so copying them would be wrong.
func (op *encodingOperation) makesHints() bool {
	return op.Rule.repair() && !op.NoHints && (op.Muxer == "mp4" || op.Muxer == "mov") &&
		slices.ContainsFunc(op.Media.Streams, func(stream mediaStream) bool { return stream.CodecTagString == streamingHints })
}

func timecodeStream(stream mediaStream) bool {
	return stream.CodecType == "data" && stream.CodecTagString == "tmcd"
}

func mp4Timecode(media *mediaInfo) (string, error) {
	var tracks []mediaStream
	for _, stream := range media.Streams {
		if timecodeStream(stream) {
			tracks = append(tracks, stream)
		}
	}
	if len(tracks) != 1 || tracks[0].NbFrames != "1" {
		return "", encodingError("MP4 timecode must be one continuous track; no streams will be discarded")
	}
	track, video := tracks[0], mainVideo(media.Streams)
	value := track.Tags["timecode"]
	if video != nil && value != "" && cmp.Or(video.Tags["timecode"], value) == value {
		trackRate, trackOK := new(big.Rat).SetString(track.AvgFrameRate)
		videoRate, videoOK := new(big.Rat).SetString(video.AvgFrameRate)
		zero := func(text string) bool {
			value, ok := new(big.Rat).SetString(text)
			return ok && value.Sign() == 0
		}
		if trackOK && videoOK && trackRate.Sign() > 0 && trackRate.Cmp(videoRate) == 0 && zero(track.StartTime) && zero(video.StartTime) {
			return value, nil
		}
	}
	return "", encodingError("MP4 timecode cannot be preserved from its metadata; no streams will be discarded")
}

func outputContainer(path string, rule encodingRule, media *mediaInfo) (suffix, muxer string, err error) {
	suffix = strings.ToLower(filepath.Ext(path))
	mp4, timecode := true, false
	unsupported := []string{}
	for _, stream := range media.Streams {
		switch stream.CodecType {
		case "video":
			mp4 = mp4 && (!rule.repair() || slices.Contains([]string{"h264", "hevc", "av1", "vp9", "mpeg4"}, stream.CodecName))
		case "audio":
			mp4 = mp4 && slices.Contains([]string{"aac", "mp3", "ac3", "eac3", "alac"}, outputCodec(stream, rule))
		case "subtitle":
			mp4 = mp4 && stream.CodecName == "mov_text"
		case "attachment":
			mp4 = false
		default:
			if timecodeStream(stream) {
				timecode = true
			} else if !rule.optional(stream) {
				unsupported = append(unsupported, cmp.Or(stream.CodecTagString, stream.CodecName, stream.CodecType, "unknown"))
			}
		}
	}
	if len(unsupported) > 0 {
		slices.Sort(unsupported)
		return "", "", encodingError("Unsupported data streams (" + strings.Join(slices.Compact(unsupported), ", ") + "); no streams will be silently discarded")
	}
	if timecode {
		switch {
		case suffix == ".mov" && mp4:
			return suffix, "mov", nil
		case (suffix == ".mp4" || suffix == ".m4v") && mp4:
			_, err := mp4Timecode(media)
			return suffix, "mp4", err
		case rule.Format == "allow" && mp4:
			return ".mov", "mov", nil
		default:
			return "", "", encodingError("Timecode tracks require an MP4/MOV-compatible output; no streams will be discarded")
		}
	}
	switch {
	case suffix == ".mkv" || suffix == ".mk3d":
		return suffix, "matroska", nil
	case mp4 && suffix == ".mov":
		return suffix, "mov", nil
	case mp4 && (suffix == ".mp4" || suffix == ".m4v"):
		return suffix, "mp4", nil
	case rule.Format == "keep":
		return "", "", encodingError("Container/stream combination cannot retain the selected codec; allow format change")
	case mp4:
		return ".mp4", "mp4", nil
	default:
		return ".mkv", "matroska", nil
	}
}

// setRecipe computes the output name and encoding settings from the source.
// The caller then checks saved results and estimates the savings.
func (op *encodingOperation) setRecipe() error {
	rule, media := op.Rule, op.Media
	if err := rule.checkExtras(); err != nil {
		return err
	}
	op.Dimensions, op.FPS = resizeDimensions(rule, media.Width, media.Height), outputRate(rule, media)
	if op.FPS != "" && slices.ContainsFunc(media.Streams, timecodeStream) {
		return encodingError("Timecode tracks need the original frame rate")
	}
	if rule.audioOnly() {
		if !rule.Level && !convertsAudio(media, rule) {
			op.Status, op.Reason = "unchanged", "Its audio already plays in browsers"
			return nil
		}
		if !slices.ContainsFunc(media.Streams, func(stream mediaStream) bool { return stream.CodecType == "audio" }) {
			op.Status, op.Reason = "unchanged", "No audio"
			return nil
		}
		if !slices.Contains(browserVideo, media.Codec) {
			op.Status, op.Reason = "unchanged", "Browsers cannot play this video; reencode the video instead"
			return nil
		}
		mbps := rounded(media.Bitrate/1e6, 1000)
		op.Mbps = &mbps
	} else if rule.repair() {
		mbps := rounded(media.Bitrate/1e6, 1000)
		op.Mbps = &mbps
		if crf, found := constantQuality(rule); found {
			op.CRF = &crf
		}
	} else {
		mbps, err := targetMbps(rule, op.Dimensions, media)
		if err != nil {
			return err
		}
		op.Mbps = &mbps
		if crf, found := constantQuality(rule); found {
			op.CRF = &crf
		}
	}
	suffix, muxer, err := outputContainer(op.Source, rule, media)
	if err != nil {
		return err
	}
	op.ActionKey, op.Muxer = rule.actionKey(), muxer
	variant := fmt.Sprintf("%s-%dx%d", rule.Codec, op.Dimensions[0], op.Dimensions[1])
	if rule.audioOnly() {
		variant = "aac"
	} else if rule.repair() {
		variant = "repaired"
	}
	folder, name := filepath.Split(op.Source)
	// The code also tells apart sources that differ only in their extension or in a part that is cut off.
	ending := ".dirtytasks-" + variant + "-" + digest([]string{op.ActionKey, name})[:12] + suffix
	stem := filenameLimit(runtime.GOOS, 0, folder).fit(strings.TrimSuffix(name, filepath.Ext(name)), ending)
	op.Destination = filepath.Join(folder, stem+ending)
	return nil
}

const qualitySearchVersion = 4
const qualitySampleSeconds = 4

var qualitySamplePoints = []float64{0.2, 0.5, 0.8}

type qualityChoice struct {
	CRF     float64 `json:"crf"`
	VMAF    float64 `json:"vmaf"`
	Mbps    float64 `json:"mbps"`
	Reached bool    `json:"reached"`
}

func (op *encodingOperation) searchKey(encoder string) string {
	// Saved keys hold the sample duration with a decimal.
	key := []any{qualitySearchVersion, op.QuickHash, op.Identity.Size, op.Dimensions, encoder,
		op.Rule.raw["vmaf"], encodingSpec.CRFRange[op.Rule.Codec], json.Number(fmt.Sprintf("%d.0", qualitySampleSeconds)), qualitySamplePoints}
	if op.FPS != "" || op.Rule.Bits != 0 || op.Rule.Speed != "" {
		key = append(key, op.FPS, op.Rule.Bits, op.Rule.Speed)
	}
	if op.Rule.hasExtras() {
		key = append(key, op.Rule.Options, op.Rule.Filters)
	}
	return digest(key)
}

func visualSkipReason(choice qualityChoice, media *mediaInfo, rule encodingRule) string {
	if !choice.Reached {
		return fmt.Sprintf("Cannot reach VMAF %d in the quality search range", int(rule.VMAF))
	}
	if media.Bitrate > 0 && choice.Mbps*1e6 >= media.Bitrate*0.95 {
		return "Would not get smaller at this visual quality"
	}
	return ""
}

func (op *encodingOperation) estimateSavings() {
	bitrate := *op.Mbps * 1e6
	for _, stream := range op.Media.Streams {
		if stream.CodecType != "video" {
			if outputCodec(stream, op.Rule) != stream.CodecName {
				bitrate += float64(aacBitrate(stream))
			} else {
				bitrate += mediaNumber(stream.BitRate)
			}
		}
	}
	size := bitrate * op.Media.Duration / 8 * 1.02
	if size < float64(op.Identity.Size) {
		op.Savings = op.Identity.Size - int64(size)
	}
}
