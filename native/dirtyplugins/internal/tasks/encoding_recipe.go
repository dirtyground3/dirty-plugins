package tasks

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"path/filepath"
	"slices"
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
	pixels := max(1, float64(dimensions[0])*float64(dimensions[1])) / (1920 * 1080)
	motion := math.Sqrt(max(1, min(cmp.Or(media.FPS, 30), 120)/30))
	return rounded(max(0.2, encodingSpec.QualityMbps1080[rule.Codec][quality]*math.Pow(pixels, 0.75)*motion), 100), nil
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

func outputCodec(stream mediaStream, rule encodingRule) string {
	if stream.CodecType == "audio" && rule.Audio != "keep" {
		switch stream.CodecName {
		case "wmav1", "wmav2", "wmapro", "wmalossless", "wmavoice":
			return "aac"
		}
	}
	return stream.CodecName
}

func aacBitrate(stream mediaStream) int { return 96000 * max(1, cmp.Or(stream.Channels, 2)) }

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
		case "audio":
			mp4 = mp4 && slices.Contains([]string{"aac", "mp3", "ac3", "eac3", "alac"}, outputCodec(stream, rule))
		case "subtitle":
			mp4 = mp4 && stream.CodecName == "mov_text"
		case "attachment":
			mp4 = false
		default:
			if timecodeStream(stream) {
				timecode = true
			} else {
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
	op.Dimensions = resizeDimensions(rule, media.Width, media.Height)
	if rule.audioOnly() {
		if !slices.ContainsFunc(media.Streams, func(stream mediaStream) bool { return outputCodec(stream, rule) != stream.CodecName }) {
			op.Status, op.Reason = "unchanged", "No WMA audio to convert"
			return nil
		}
		if !slices.Contains([]string{"h264", "hevc", "vp8", "vp9", "av1"}, media.Codec) {
			op.Status, op.Reason = "unchanged", "Browsers cannot play this video; reencode the video instead"
			return nil
		}
		mbps := rounded(media.Bitrate/1e6, 1000)
		op.Mbps = &mbps
	} else {
		mbps, err := targetMbps(rule, op.Dimensions, media)
		if err != nil {
			return err
		}
		op.Mbps = &mbps
		if crf, found := encodingSpec.CRF[rule.Codec][rule.Quality]; found {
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
	}
	name := filepath.Base(op.Source)
	stem := []rune(strings.TrimSuffix(name, filepath.Ext(name)))
	name = string(stem[:min(len(stem), 140)]) + ".dirtytasks-" + variant + "-" + op.ActionKey[:12] + suffix
	op.Destination = filepath.Join(filepath.Dir(op.Source), name)
	return nil
}

const qualitySearchVersion = 4
const qualitySampleSeconds = 4

var qualitySamplePoints = []float64{0.2, 0.5, 0.8}
var qualityCRFRange = map[string][2]int{"h264": {14, 34}, "hevc": {16, 36}}

type qualityChoice struct {
	CRF     float64 `json:"crf"`
	VMAF    float64 `json:"vmaf"`
	Mbps    float64 `json:"mbps"`
	Reached bool    `json:"reached"`
}

func (op *encodingOperation) searchKey(encoder string) string {
	// Python serializes the sample duration as a float, including its decimal.
	return digest([]any{qualitySearchVersion, op.QuickHash, op.Identity.Size, op.Dimensions, encoder,
		op.Rule.raw["vmaf"], qualityCRFRange[op.Rule.Codec], json.Number(fmt.Sprintf("%d.0", qualitySampleSeconds)), qualitySamplePoints})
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
