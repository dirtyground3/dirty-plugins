package tasks

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"maps"
	"math"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

type encodingTools struct {
	FFmpeg  string `json:"ffmpeg"`
	FFprobe string `json:"ffprobe"`
}

func (s encodingStore) mediaTools() (encodingTools, error) {
	var data stash.MediaConfiguration
	if err := call(s.connection, stash.MediaToolsQuery, nil, &data); err != nil {
		return encodingTools{}, err
	}
	return encodingTools{data.FFmpeg(), data.FFprobe()}, nil
}

func missingTool(name string) error {
	return encodingError(name + " is unavailable. Configure its path in Stash.")
}

// automaticEncoders are the kinds Auto tries, in order.
var automaticEncoders = []string{"nvenc", "qsv", "amf", "cpu"}

const encoderTestTimeout = 20 * time.Second

var encoderKinds = []string{"cpu", "nvenc", "qsv", "amf"}

func encoderName(codec, kind string) string {
	if kind == "cpu" {
		if codec == "h264" {
			return "libx264"
		}
		return "libx265"
	}
	return codec + "_" + kind
}

// encoderChoice is what decides whether an encoder works: not every GPU that
// encodes H.265 also encodes 10-bit color.
type encoderChoice struct {
	codec, encoder string
	bits           number
}

func (r encodingRule) encoderChoice() encoderChoice { return encoderChoice{r.Codec, r.Encoder, r.Bits} }

// pixelFormat is the format an encoder takes for a color depth, or empty to
// keep the original's.
func pixelFormat(encoder string, bits number) string {
	software := strings.HasPrefix(encoder, "lib")
	switch {
	case bits == 10 && software:
		return "yuv420p10le"
	case bits == 10:
		return "p010le"
	case bits == 8 && !software && !strings.HasSuffix(encoder, "_nvenc"):
		return "nv12"
	case bits == 8:
		return "yuv420p"
	default:
		return ""
	}
}

func encoderUsable(ctx context.Context, ffmpeg, encoder, pixels, priority string, gpu *int) bool {
	ctx, cancel := context.WithTimeout(ctx, encoderTestTimeout)
	defer cancel()
	args := []string{"-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=size=320x240:rate=25",
		"-t", "0.2", "-pix_fmt", cmp.Or(pixels, "yuv420p"), "-c:v", encoder}
	args = append(append(args, gpuArgs(encoder, gpu)...), "-b:v", "500000", "-threads:v:0", "1", "-f", "null", "-")
	return media.Run(exec.CommandContext(ctx, ffmpeg, args...), priority) == nil
}

func (s encodingStore) capabilities() (any, error) {
	tools, err := s.mediaTools()
	if err != nil {
		return nil, err
	}
	if tools.FFmpeg == "" {
		return nil, missingTool("ffmpeg")
	}
	if tools.FFprobe == "" {
		return nil, missingTool("ffprobe")
	}
	encoders := map[string][]string{}
	for _, codec := range []string{"h264", "hevc"} {
		encoders[codec] = []string{}
		for _, kind := range encoderKinds {
			if encoderUsable(context.Background(), tools.FFmpeg, encoderName(codec, kind), "", "normal", nil) {
				encoders[codec] = append(encoders[codec], kind)
			}
		}
	}
	return map[string]any{"encoders": encoders}, nil
}

type probeFormat struct {
	Duration string `json:"duration"`
	Bitrate  string `json:"bit_rate"`
}

// probe reads a file for its rule. Repairs and audio conversions do without an exact video
// bitrate, which some files only tell when they are read in full.
func (r encodingRule) probe(ctx context.Context, ffprobe, path, priority string) (*mediaInfo, error) {
	return probeFile(ctx, ffprobe, path, priority, !r.repair() && !r.audioOnly())
}

// probeFile records the original stream layout and, when exact, a defensible video bitrate.
func probeFile(ctx context.Context, ffprobe, path, priority string, exact bool) (*mediaInfo, error) {
	var info mediaInfo
	out := boundedProbeOutput{limit: 16 << 20}
	err := runProbe(ctx, ffprobe, path, priority, &out, "-show_streams", "-show_format", "-show_chapters", "-of", "json")
	if err != nil {
		return nil, publicProbeError(ctx, err, "Could not probe media")
	}
	if err := decodeJSON(out.buffer.Bytes(), &info); err != nil {
		return nil, encodingError("Could not read media metadata")
	}
	var format probeFormat
	if len(info.Format) > 0 {
		if err := decodeJSON(info.Format, &format); err != nil {
			return nil, encodingError("Could not read media format")
		}
	}
	video := mainVideo(info.Streams)
	if video == nil {
		return nil, encodingError("Exactly one video stream is required")
	}
	info.Duration = cmp.Or(mediaNumber(format.Duration), mediaNumber(video.Duration))
	if info.Duration <= 0 {
		return nil, encodingError("Unknown media duration")
	}
	switch video.ColorTransfer {
	case "smpte2084", "arib-std-b67":
		return nil, encodingError("HDR tone mapping is not supported")
	}
	if video.Width <= 0 || video.Height <= 0 {
		return nil, encodingError("Unknown video dimensions")
	}
	if video.Width%2 != 0 || video.Height%2 != 0 {
		return nil, encodingError("Odd video dimensions are not supported without changing resolution")
	}
	info.Width, info.Height, info.Codec = video.Width, video.Height, video.CodecName
	info.FPS = frameRate(video.AvgFrameRate)
	info.Bitrate = videoBitrate(*video, info.Streams, mediaNumber(format.Bitrate))
	if !exact && info.Bitrate == 0 {
		info.Bitrate = mediaNumber(format.Bitrate)
	}
	if info.Bitrate == 0 {
		packets := packetSizes{}
		err := runProbe(ctx, ffprobe, path, priority, &packets, "-select_streams", strconv.Itoa(video.Index), "-show_entries",
			"packet=size", "-of", "csv=p=0")
		if err != nil {
			return nil, publicProbeError(ctx, err, "Video packet scan failed")
		}
		packets.addLine(packets.line)
		info.Bitrate = float64(packets.total) * 8 / info.Duration
	}
	// Runs store this for every file, so what nothing reads is left out.
	info.Format = nil
	for _, stream := range info.Streams {
		maps.DeleteFunc(stream.Disposition, func(_ string, set int) bool { return set == 0 })
	}
	if info.Chapters == nil {
		info.Chapters = []json.RawMessage{}
	}
	return &info, nil
}

func mainVideo(streams []mediaStream) *mediaStream {
	var video *mediaStream
	for i := range streams {
		stream := &streams[i]
		if stream.CodecType == "video" && stream.Disposition["attached_pic"] == 0 {
			if video != nil {
				return nil
			}
			video = stream
		}
	}
	return video
}

func mediaNumber(s string) float64 {
	value, _ := strconv.ParseFloat(s, 64)
	if value < 0 || math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	return value
}

func frameRate(value string) float64 {
	top, bottom, _ := strings.Cut(value, "/")
	if denominator := mediaNumber(bottom); denominator > 0 {
		return mediaNumber(top) / denominator
	}
	return 0
}

// filterRate reads a value of FFmpeg's fps filter, a number or a fraction.
func filterRate(value string) float64 {
	if !strings.Contains(value, "/") {
		value += "/1"
	}
	return frameRate(value)
}

func videoBitrate(video mediaStream, streams []mediaStream, formatBitrate float64) float64 {
	rate := mediaNumber(cmp.Or(video.BitRate, video.Tags["BPS"], video.Tags["BPS-eng"]))
	if rate >= 10000 && (formatBitrate == 0 || rate <= formatBitrate*1.5) {
		return rate
	}
	for _, stream := range streams {
		if stream.CodecType == "audio" {
			audio := mediaNumber(stream.BitRate)
			if audio == 0 {
				return 0
			}
			formatBitrate -= audio
		}
	}
	if formatBitrate >= 10000 {
		return formatBitrate
	}
	return 0
}

func runProbe(ctx context.Context, tool, path, priority string, output io.Writer, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, tool, append(append([]string{"-v", "error"}, args...), "-i", path)...)
	command.Stdout = output
	err := media.Run(command, priority)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

func publicProbeError(ctx context.Context, err error, message string) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err == context.DeadlineExceeded {
		return encodingError("Media tool timed out")
	}
	if err == errProbeSize {
		return err
	}
	return encodingError(message)
}

var errProbeSize = encodingError("Media metadata exceeds the preview limit")

type boundedProbeOutput struct {
	buffer bytes.Buffer
	limit  int
}

func (b *boundedProbeOutput) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.buffer.Len() {
		return 0, errProbeSize
	}
	return b.buffer.Write(p)
}

// Packet output can be several gigabytes on large files. Add sizes a line
// at a time and retain only the last partial line.
type packetSizes struct {
	line  []byte
	total int64
	drop  bool
}

func (p *packetSizes) Write(data []byte) (int, error) {
	size := len(data)
	for len(data) > 0 {
		line, rest, complete := bytes.Cut(data, []byte("\n"))
		if len(line)+len(p.line) > 256 {
			p.drop = true
		}
		if !p.drop {
			p.line = append(p.line, line...)
		}
		if complete {
			p.addLine(p.line)
			p.line, p.drop = p.line[:0], false
		}
		data = rest
	}
	return size, nil
}

func (p *packetSizes) addLine(line []byte) {
	if !p.drop {
		size, _, _ := bytes.Cut(bytes.TrimSpace(line), []byte(","))
		if n, err := strconv.ParseInt(string(size), 10, 64); err == nil && n > 0 {
			p.total += n
		}
	}
}
