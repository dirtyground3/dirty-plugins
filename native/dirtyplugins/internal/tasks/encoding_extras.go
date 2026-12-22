package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// A profile's extra options and filters are FFmpeg text that the user typed or
// imported. FFmpeg can read and write other files, so only listed names are
// accepted: they tune the encoder or the picture and cannot open a file. The
// panel checks the same lists while typing.

// listed tells whether a space-separated list of the schema holds the name.
func listed(names, name string) bool { return slices.Contains(strings.Fields(names), name) }

// nameProblem explains why a name is refused, or is empty when it is accepted.
func nameProblem(names, name, shown string) error {
	if control := encodingSpec.Extras.Owned[name]; control != "" {
		return fmt.Errorf("“%s” is set by %s", shown, control)
	}
	if !listed(names, name) {
		return fmt.Errorf("“%s” is not available here", shown)
	}
	return nil
}

// words splits text at spaces outside quotation marks.
func words(text string) ([]string, error) {
	var found []string
	var word strings.Builder
	quote, inside := rune(0), false
	for _, char := range text {
		switch {
		case quote != 0 && char == quote:
			quote = 0
		case quote != 0:
			word.WriteRune(char)
		case char == '"' || char == '\'':
			quote, inside = char, true
		case unicode.IsSpace(char):
			if inside {
				found, inside = append(found, word.String()), false
				word.Reset()
			}
		default:
			word.WriteRune(char)
			inside = true
		}
	}
	if quote != 0 {
		return nil, errors.New("Close the quotation mark")
	}
	if inside {
		found = append(found, word.String())
	}
	return found, nil
}

var optionName = regexp.MustCompile(`^-([A-Za-z0-9][A-Za-z0-9_-]*?)(:v(:0)?)?$`)
var optionLike = regexp.MustCompile(`^-[A-Za-z]`)

// extraOptions reads pairs of an encoder option and its value.
func extraOptions(text string) ([]string, error) {
	if len(text) > encodingSpec.Extras.MaxLength {
		return nil, errors.New("Extra FFmpeg options are too long")
	}
	found, err := words(text)
	if err != nil {
		return nil, err
	}
	var args []string
	for i := 0; i < len(found); i += 2 {
		match := optionName.FindStringSubmatch(found[i])
		if match == nil {
			return nil, fmt.Errorf("“%s” is not an option; write a name and a value, such as -bf 4", found[i])
		}
		name := match[1]
		if err := nameProblem(encodingSpec.Extras.Options, name, "-"+name); err != nil {
			return nil, err
		}
		if i+1 == len(found) || found[i+1] == "" || optionLike.MatchString(found[i+1]) {
			return nil, fmt.Errorf("“-%s” needs a value", name)
		}
		if strings.HasPrefix(name, "x26") {
			for _, part := range strings.Split(found[i+1], ":") {
				key, _, _ := strings.Cut(part, "=")
				plain := strings.TrimPrefix(strings.ReplaceAll(key, "_", "-"), "no-")
				if err := nameProblem(encodingSpec.Extras.Params, plain, key); err != nil {
					return nil, fmt.Errorf("-%s: %w", name, err)
				}
			}
		}
		args = append(args, "-"+name+":v:0", found[i+1])
	}
	return args, nil
}

var filterText = regexp.MustCompile(`^([a-z0-9]+)(=[A-Za-z0-9_=:.+*/()| -]*)?$`)

// extraFilters reads a comma-separated filter chain.
func extraFilters(text string) (string, error) {
	if len(text) > encodingSpec.Extras.MaxLength {
		return "", errors.New("Extra video filters are too long")
	}
	if strings.TrimSpace(text) == "" {
		return "", nil
	}
	var chain []string
	for _, part := range strings.Split(text, ",") {
		part = strings.TrimSpace(part)
		match := filterText.FindStringSubmatch(part)
		if match == nil {
			return "", fmt.Errorf("“%s” is not a filter; write filters such as hqdn3d=1.5, separated by commas", part)
		}
		if err := nameProblem(encodingSpec.Extras.Filters, match[1], match[1]); err != nil {
			return "", err
		}
		chain = append(chain, part)
	}
	return strings.Join(chain, ","), nil
}

func (r encodingRule) checkExtras() error {
	options, err := extraOptions(r.Options)
	if err != nil {
		return err
	}
	// Each encoder has its own options, so they cannot follow an automatic choice.
	if len(options) > 0 && r.Encoder == "auto" {
		return errors.New("Choose an encoder instead of Auto for the extra FFmpeg options")
	}
	_, err = extraFilters(r.Filters)
	return err
}

func (r encodingRule) hasExtras() bool {
	return !r.audioOnly() && strings.TrimSpace(r.Options+r.Filters) != ""
}

// testExtras encodes a moment of a test picture, which shows mistakes in the
// extra options before any video is touched.
func (t encodingTools) testExtras(ctx context.Context, rule encodingRule, encoder, priority string, gpu *int) error {
	op := &encodingOperation{Rule: rule}
	rate := qualityArgs(encoder, 24, 0)
	if rule.Quality == "custom" || rule.Quality == "source" {
		rate = []string{"-b:v:0", "1000000"}
	}
	args := []string{"-hide_banner", "-nostats", "-nostdin", "-v", "warning", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25", "-t", "0.2",
		"-c:v:0", encoder}
	args = append(append(args, videoArgs(op, encoder, rate)...), gpuArgs(encoder, gpu)...)
	if filters := videoFilters(op, ""); filters != "" {
		args = append(args, "-filter:v:0", filters)
	}
	ctx, cancel := context.WithTimeout(ctx, encoderTestTimeout)
	defer cancel()
	output, err := runFFmpeg(ctx, t.FFmpeg, priority, append(args, "-f", "null", "-"), nil)
	if ctx.Err() != nil {
		return encodingError("Testing the extra FFmpeg options took too long")
	}
	if problem := ffmpegComplaint(output, encoder, err != nil); problem != "" {
		return encodingError(problem)
	}
	return nil
}

var logPrefix = regexp.MustCompile(`^(\[[^\]]*\] ?|x26[45] \[error\]: ?)+`)
var unusedOption = regexp.MustCompile(`Codec AVOption ([^: ]+)\S* .*has not been used`)
var refusedValue = regexp.MustCompile(`Error setting option (\S+) to value (.+)\.$`)

// ffmpegComplaint finds the line that explains a mistake. FFmpeg only warns
// about some of them and then ignores the option.
func ffmpegComplaint(output, encoder string, failed bool) string {
	first := ""
	for line := range strings.Lines(output) {
		line = strings.TrimSpace(logPrefix.ReplaceAllString(strings.TrimSpace(line), ""))
		if match := unusedOption.FindStringSubmatch(line); match != nil {
			return fmt.Sprintf("“-%s” is not an option of %s", match[1], encoder)
		}
		if match := refusedValue.FindStringSubmatch(line); match != nil {
			return fmt.Sprintf("“%s” is not a value of “-%s”", match[2], match[1])
		}
		for _, warning := range []string{"Unknown option", "Invalid value for", "Error parsing option"} {
			if strings.HasPrefix(line, warning) {
				return strings.TrimSuffix(line, ".")
			}
		}
		if first == "" && !strings.HasPrefix(line, "x265 [") {
			first = strings.TrimSuffix(line, ".")
		}
	}
	if !failed {
		return ""
	}
	if first == "" {
		return "FFmpeg does not accept the extra options"
	}
	return first
}

// profileCheck avoids the name error, which would make the whole call fail.
type profileCheck struct {
	Encoder string `json:"encoder,omitempty"`
	Command string `json:"command,omitempty"`
	Problem string `json:"problem,omitempty"`
}

// inspectProfile tests a profile's extra options and shows its FFmpeg command.
func (s encodingStore) inspectProfile(raw json.RawMessage) (any, error) {
	var rule encodingRule
	if err := decodeJSON(raw, &rule); err != nil {
		return nil, encodingError("Check the profile")
	}
	if err := rule.checkProfile(); err != nil {
		return profileCheck{Problem: err.Error()}, nil
	}
	if rule.audioOnly() {
		return nil, encodingError("This profile copies the video")
	}
	tools, err := s.mediaTools()
	if err != nil {
		return nil, err
	}
	if tools.FFmpeg == "" {
		return nil, missingTool("ffmpeg")
	}
	settings, err := readEncodingSettings(s.conn)
	if err != nil {
		return nil, err
	}
	limits, err := loadEncodingLimits(settings)
	if err != nil {
		return nil, err
	}
	kinds := []string{rule.Encoder}
	if rule.Encoder == "auto" {
		kinds = automaticEncoders
	}
	ctx := context.Background()
	for _, kind := range kinds {
		name := encoderName(rule.Codec, kind)
		if !encoderUsable(ctx, tools.FFmpeg, name, pixelFormat(name, rule.Bits), limits.Priority, limits.GPU) {
			continue
		}
		result := profileCheck{Encoder: name}
		if rule.hasExtras() {
			if err := tools.testExtras(ctx, rule, name, limits.Priority, limits.GPU); err != nil {
				result.Problem = err.Error()
			}
		}
		result.Command, err = exampleCommand(rule, name, limits.GPU)
		return result, err
	}
	return profileCheck{Problem: "This encoder does not work on this computer"}, nil
}

// exampleCommand is the command for a 4K, 60 fps video, where every limit applies.
func exampleCommand(rule encodingRule, encoder string, gpu *int) (string, error) {
	op := &encodingOperation{Rule: rule, Source: "original.mp4", Encoder: encoder, Media: &mediaInfo{
		Width: 3840, Height: 2160, FPS: 60, Bitrate: 50e6, Codec: "h264", Duration: 60,
		Streams: []mediaStream{{CodecType: "video", CodecName: "h264", AvgFrameRate: "60/1"}, {CodecType: "audio", CodecName: "aac"}}}}
	if err := op.setRecipe(); err != nil {
		return "", err
	}
	if rule.Quality == "visual" {
		crf := encodingSpec.CRF[rule.Codec][visualPreset(rule.VMAF)]
		op.CRF = &crf
	}
	op.Output = "encoded.mp4"
	args, err := encodingCommand(op, encodingLimits{Profile: "sequential", GPU: gpu})
	if err != nil {
		return "", err
	}
	for i, arg := range args {
		if strings.ContainsAny(arg, " ()*|&;<>") {
			args[i] = strconv.Quote(arg)
		}
	}
	return "ffmpeg " + strings.Join(args, " "), nil
}
