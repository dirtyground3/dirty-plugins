package media

import (
	"bytes"
	"strconv"
)

func (t *Tail) String() string { return string(t.data) }

// Tail retains the last 64 KiB of a command's diagnostics.
type Tail struct {
	data []byte
}

func (t *Tail) Write(p []byte) (int, error) {
	const limit = 64 << 10
	if len(p) >= limit {
		t.data = append(t.data[:0], p[len(p)-limit:]...)
	} else {
		if len(t.data)+len(p) > limit {
			t.data = append(t.data[:0], t.data[len(t.data)+len(p)-limit:]...)
		}
		t.data = append(t.data, p...)
	}
	return len(p), nil
}

// Progress reads FFmpeg pipe:1 progress records and reports elapsed fractions.
type Progress struct {
	line     []byte
	Duration float64
	Update   func(float64)
	Seconds  float64 // how far the output has come
	Frames   int64
	drop     bool
}

func (p *Progress) Write(data []byte) (int, error) {
	size := len(data)
	for len(data) > 0 {
		line, rest, complete := bytes.Cut(data, []byte("\n"))
		if len(p.line)+len(line) > 256 {
			p.drop = true
		}
		if !p.drop {
			p.line = append(p.line, line...)
		}
		if complete {
			if value, ok := bytes.CutPrefix(bytes.TrimSpace(p.line), []byte("out_time_us=")); ok && !p.drop {
				if timestamp, err := strconv.ParseInt(string(value), 10, 64); err == nil {
					p.Seconds = float64(timestamp) / 1e6
					p.Update(min(1, max(0, p.Seconds/p.Duration)))
				}
			} else if value, ok := bytes.CutPrefix(bytes.TrimSpace(p.line), []byte("frame=")); ok && !p.drop {
				if frames, err := strconv.ParseInt(string(bytes.TrimSpace(value)), 10, 64); err == nil {
					p.Frames = frames
				}
			}
			p.line, p.drop = p.line[:0], false
		}
		data = rest
	}
	return size, nil
}
