package tasks

import (
	"slices"
	"testing"
)

func TestExtraOptionsReachTheCommand(t *testing.T) {
	rule := encodingRule{Action: "resize", Width: 1920, Height: 1080, FPS: 30, Codec: "hevc", Encoder: "cpu", Format: "allow", Quality: "balanced",
		Options: `-tune:v grain -x265-params "aq-mode=3:psy-rd=2"`, Filters: "bwdif, hqdn3d=1.5"}
	op := &encodingOperation{Rule: rule, FPS: "60/2"}
	args := videoArgs(op, "libx265", nil)
	if want := []string{"-tune:v:0", "grain", "-x265-params:v:0", "aq-mode=3:psy-rd=2"}; !slices.Equal(args[len(args)-4:], want) {
		t.Errorf("options %q, want them last: %q", args, want)
	}
	if got := videoFilters(op, "scale=1920:1080"); got != "bwdif,hqdn3d=1.5,fps=60/2,scale=1920:1080" {
		t.Errorf("filters %s", got)
	}
	command, err := exampleCommand(encodingRule{Action: "reencode", Codec: "hevc", Encoder: "cpu", Format: "allow", Quality: "balanced"}, "libx265", nil)
	want := `ffmpeg -hide_banner -v error -nostdin -n -noautorotate -i original.mp4 -map 0 -map_metadata 0 -map_chapters 0 -c copy -c:v:0 libx265 ` +
		`-crf:v:0 24 -maxrate:v:0 50000000 -bufsize:v:0 100000000 -preset:v:0 medium -force_key_frames:v:0 "expr:gte(t,n_forced*2)" ` +
		`-forced-idr:v:0 1 -movflags +faststart -progress pipe:1 -f mp4 encoded.mp4`
	if err != nil || command != want {
		t.Errorf("command %s (%v)\nwant %s", command, err, want)
	}
	// The CPU cannot take over with options that belong to a GPU's encoder.
	limits := encodingLimits{Fallback: "cpu"}
	if rule.fallback(limits) != "fail" || (encodingRule{Filters: "hflip"}).fallback(limits) != "cpu" {
		t.Error("wrong fallback with extra options")
	}
}

// The lines are what FFmpeg 7.1 prints.
func TestFFmpegComplaints(t *testing.T) {
	for _, test := range []struct {
		output string
		failed bool
		want   string
	}{
		{"[libx265 @ 000001f98e7eb940] Unknown option: nosuch.\nx265 [info]: HEVC encoder version 4.0\n", false, "Unknown option: nosuch"},
		{"[libx264 @ 000001203022b840] Error parsing option 'nosuch = 1'.\n", false, "Error parsing option 'nosuch = 1'"},
		{"[out#0/null @ 000001a7887df680] Codec AVOption spatial_aq:v:0 (set to 1 to enable Spatial AQ) has not been used for any stream. The most", false,
			"“-spatial_aq” is not an option of libx264"},
		{"[hevc_nvenc @ 000001c5c67cb840] [Eval @ 00000001ad1fd430] Undefined constant or missing '(' in 'film'\n" +
			"[hevc_nvenc @ 000001c5c67cb840] Unable to parse option value \"film\"\n[hevc_nvenc @ 000001c5c67cb840] Error setting option tune to value film.\n",
			true, "“film” is not a value of “-tune”"},
		{"x264 [error]: invalid tune 'flim'\n", true, "invalid tune 'flim'"},
		{"[hevc_nvenc @ 000001997277c5c0] Max B-frames 9 exceed 5\n[hevc_nvenc @ 000001997277c5c0] No capable devices found\n", true, "Max B-frames 9 exceed 5"},
		{"x265 [info]: HEVC encoder version 4.0\n[swscaler @ 0000] deprecated pixel format used\n", false, ""},
		{"", true, "FFmpeg does not accept the extra options"},
	} {
		if got := ffmpegComplaint(test.output, "libx264", test.failed); got != test.want {
			t.Errorf("%q: %q, want %q", test.output, got, test.want)
		}
	}
}
