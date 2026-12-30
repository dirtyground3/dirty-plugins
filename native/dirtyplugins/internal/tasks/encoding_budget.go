package tasks

import (
	"cmp"
	"context"
	"math"
	"path/filepath"
	"sync"
)

const (
	budgetFFmpeg = iota
	budgetCPU
	budgetSoftware
	budgetHardware
	budgetAudio
	budgetQuality
	budgetValidation
	budgetProbe
	budgetHash
	budgetSize
)

type mediaSlots [budgetSize]int

func (l encodingLimits) slots() mediaSlots {
	return mediaSlots{l.FFmpeg, l.CPU, l.Software, l.Hardware, l.Audio, l.Quality, l.Validation, l.Probes, l.Hashes}
}

func (s mediaSlots) snapshot() map[string]int {
	result := map[string]int{}
	for i, name := range []string{"ffmpeg", "cpu", "software", "hardware", "audio", "quality", "validation", "probes", "hashes"} {
		result[name] = s[i]
	}
	return result
}

type encodingBudget struct {
	capacity mediaSlots
	used     mediaSlots
	mu       sync.Mutex
	changed  chan struct{}
}

func (b *encodingBudget) withSlots(ctx context.Context, needed mediaSlots, work func() error) error {
	for i, count := range needed {
		if count > b.capacity[i] {
			return encodingError("Media process exceeds the configured resource limit")
		}
	}
	for {
		if err := context.Cause(ctx); err != nil {
			return err
		}
		b.mu.Lock()
		if b.changed == nil {
			b.changed = make(chan struct{})
		}
		fits := true
		for i, count := range needed {
			fits = fits && b.used[i]+count <= b.capacity[i]
		}
		if fits {
			for i, count := range needed {
				b.used[i] += count
			}
			b.mu.Unlock()
			break
		}
		changed := b.changed
		b.mu.Unlock()
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-changed:
		}
	}
	defer func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		for i, count := range needed {
			b.used[i] -= count
		}
		close(b.changed)
		b.changed = make(chan struct{})
	}()
	return work()
}

func (b *encodingBudget) usage() mediaSlots {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.used
}

type fileLimit struct {
	group string
	key   string
	count int
}

func (l encodingLimits) fileLimits(op *encodingOperation) []fileLimit {
	limits := []fileLimit{{"rule", op.Rule.ID, cmp.Or(op.Rule.MaxFiles, l.Files)}, {"drive", string(op.Identity.Device), l.PerDrive}}
	for _, folder := range l.Folders {
		if pathUnder(folder.Path, op.Source) {
			limits = append(limits, fileLimit{"folder", folder.Path, folder.Files})
		}
	}
	return limits
}

func operationMbps(op *encodingOperation) float64 {
	if op.Mbps != nil {
		return *op.Mbps
	}
	return float64(op.Rule.Mbps)
}

func selectEncodingBatch(operations []*encodingOperation, limits encodingLimits, freeSpace func(string) (uint64, error)) (batch, blocked []*encodingOperation) {
	counts := map[fileLimit]int{}
	reserved, free := map[string]uint64{}, map[string]uint64{}
	floor := max(64<<20, limits.Space<<30)
	for _, op := range operations {
		if op.Status != "ready" {
			continue
		}
		if op.Identity == nil || op.Media == nil || len(op.Dimensions) != 2 || op.Identity.Size < 0 {
			op.Status, op.Reason = runFailed, "Preview lacks source information. Press Run… again."
			continue
		}
		keys := limits.fileLimits(op)
		available := true
		for _, key := range keys {
			available = available && counts[key] < key.count
		}
		if !available {
			continue
		}
		if op.CheckOnly { // writes nothing
			for _, key := range keys {
				counts[key]++
			}
			batch = append(batch, op)
			if len(batch) == limits.Files {
				break
			}
			continue
		}
		disk := string(op.Identity.Device)
		space, known := free[disk]
		if !known {
			var err error
			space, err = freeSpace(filepath.Dir(op.Source))
			if err != nil {
				op.Status, op.Reason = runFailed, "Could not check temporary disk space"
				continue
			}
			free[disk] = space
		}
		needed := max(float64(op.Identity.Size), operationMbps(op)*1e6*op.Media.Duration/8*1.2)
		if math.IsNaN(needed) || space < floor || needed > float64(space-floor) {
			blocked = append(blocked, op)
			continue
		}
		if uint64(needed) > space-floor-reserved[disk] {
			continue
		}
		reserved[disk] += uint64(needed)
		for _, key := range keys {
			counts[key]++
		}
		batch = append(batch, op)
		if len(batch) == limits.Files {
			break
		}
	}
	return batch, blocked
}
