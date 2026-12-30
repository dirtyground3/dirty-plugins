package tasks

import (
	"cmp"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/media"
)

var (
	errEncodingCancel = encodingError("Cancelled; original retained")
	errEncodingPause  = encodingError("Encoding paused")
)

// progressEvery is how often progress is stored: the page asks for it as often.
const progressEvery = 2 * time.Second

func (s encodingStore) checkRunStop(id string) error {
	cancelled, err := requested(s.conn, recordCancel, id)
	if err != nil {
		return err
	}
	if cancelled {
		return errEncodingCancel
	}
	paused, err := requested(s.conn, recordPause, id)
	if err == nil && paused {
		return errEncodingPause
	}
	return err
}

func watchEncodingStop(check func() error) (context.Context, func()) {
	ctx, cancel := context.WithCancelCause(context.Background())
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		ticker := time.NewTicker(250 * time.Millisecond)
		defer ticker.Stop()
		for {
			if err := check(); err != nil {
				cancel(err)
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	return ctx, func() {
		cancel(nil)
		<-finished
	}
}

func (s encodingStore) worker(id string, log io.Writer) (*recordView, error) {
	run, err := s.run(id)
	if err != nil {
		return nil, err
	}
	if run.Status != runQueued {
		return runView(s.conn, run, 1)
	}
	run.Started = cmp.Or(run.Started, seconds(now()))
	if _, err := run.transition(func(run *encodingRun) error {
		return s.saveReservedRun(run, run.ID, false)
	}, runRunning, runQueued); err != nil {
		return nil, err
	}
	ctx, done := watchEncodingStop(func() error { return s.checkRunStop(id) })
	err = s.workRun(ctx, run, log)
	done()
	if err != nil && slices.ContainsFunc(run.Operations, publishing) {
		// If we could not save the recovery state, the last published
		// journal entry and its reservation must remain available for retry.
		return nil, err
	}
	switch {
	case err == nil && run.Status == runRunning:
		err = s.finishRun(run, runCompleted, "")
	case errors.Is(err, errEncodingCancel):
		err = s.finishRun(run, runCancelled, err.Error())
	case errors.Is(err, errEncodingPause):
		err = s.finishRun(run, runPaused, "")
	case err != nil && run.Status == runRunning:
		err = s.finishRun(run, runFailed, reasonFor(err))
	}
	if err != nil {
		return nil, err
	}
	return runView(s.conn, run, 1)
}

func (s encodingStore) workRun(ctx context.Context, run *encodingRun, log io.Writer) error {
	limits, err := loadEncodingLimits(run.Settings)
	if err != nil {
		return err
	}
	var tools *encodingTools
	findTools := func() error {
		if tools != nil {
			return nil
		}
		found, err := s.mediaTools()
		if err != nil {
			return err
		}
		if found.FFmpeg == "" {
			return missingTool("ffmpeg")
		}
		if found.FFprobe == "" {
			return missingTool("ffprobe")
		}
		tools = &found
		return nil
	}
	for {
		if err := s.checkRunStop(run.ID); err != nil {
			return err
		}
		if i := slices.IndexFunc(run.Operations, func(op *encodingOperation) bool { return op.Status == "validated" }); i >= 0 {
			op := run.Operations[i]
			err := s.commitEncoding(ctx, run, op, log)
			if err == nil || errors.Is(err, errEncodingPause) || errors.Is(err, errEncodingCancel) {
				return err
			}
			op.Reason = reasonFor(err)
			if publishing(op) {
				if _, saveErr := run.transition(s.saveRun, runRecovery); saveErr != nil {
					return errors.Join(err, saveErr)
				}
				return nil
			}
			op.discardOutputs()
			op.Status = runFailed
			if err := s.saveRun(run); err != nil {
				return err
			}
			continue
		}
		batch, blocked := selectEncodingBatch(run.Operations, limits, freeSpace)
		if len(batch) > 0 {
			if err := findTools(); err != nil {
				return err
			}
			if err := s.prepareEncodingBatch(ctx, run, batch, limits, *tools, log); err != nil {
				return err
			}
			continue
		}
		if len(blocked) > 0 && limits.WaitForSpace {
			if err := s.currentRules(run); err != nil {
				return err
			}
			if err := s.reportEncoding(run.ID, "Waiting for free disk space"); err != nil {
				return err
			}
			if err := waitEncoding(ctx, 5*time.Second); err != nil {
				return err
			}
			continue
		}
		for _, op := range blocked {
			op.Status, op.Reason = runFailed, "Insufficient temporary disk space"
		}
		return nil
	}
}

func waitEncoding(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-timer.C:
		return nil
	}
}

func (s encodingStore) revalidateScene(run *encodingRun, op *encodingOperation) error {
	if err := s.currentRules(run); err != nil {
		return err
	}
	scene, err := s.sceneFiles(op.SceneID)
	if err != nil {
		return err
	}
	if scene != nil && op.Rule.repair() {
		op.SceneFiles = scene.fileIDs() // it is about one file; another one of its scene may have been repaired since
	}
	if scene == nil || !slices.Equal(scene.fileIDs(), op.SceneFiles) {
		return encodingError("Scene files changed since preview")
	}
	if !slices.ContainsFunc(scene.Files, func(file encodingFile) bool { return file.ID == op.FileID && file.Path == op.Source }) {
		return encodingError("Original changed since preview; it has been retained")
	}
	matching := ""
	for _, rule := range run.Settings.Rules {
		if !rule.Enabled || rule.kind() != op.Rule.kind() {
			continue
		}
		matches, err := s.matchesScene(op.SceneID, rule.Condition)
		if err != nil {
			return err
		}
		if matches {
			matching = rule.ID
			break
		}
	}
	if matching == "" {
		return encodingError("Scene no longer matches its rule")
	}
	if matching != op.Rule.ID {
		return encodingError("Winning rule changed since preview")
	}
	shared, err := s.hasSharedFiles(op.SceneID, op.SceneFiles)
	if err == nil && shared {
		return encodingError("A file is now shared with another scene")
	}
	return err
}

type activeEncodingFile struct {
	ID       string   `json:"id"`
	FileID   string   `json:"fileId"`
	Name     string   `json:"name"`
	Stage    string   `json:"stage"`
	Progress *float64 `json:"progress"`
	Encoder  string   `json:"encoder,omitempty"`
}

type encodingBatch struct {
	encodingStore
	limits   encodingLimits
	tools    encodingTools
	budget   encodingBudget
	encoders sync.Map
	mu       sync.Mutex
	active   map[string]activeEncodingFile
	reported time.Time
}

type encodingWork struct {
	batch        *encodingBatch
	op           *encodingOperation
	measurements map[string]qualityChoice
	notSmaller   bool
	skip         string // why the file needs nothing
	everything   bool   // a repair compares both files in full, whatever its rule looks for
	everyFrame   bool   // a repair that replaces its original checks more than keyframes
}

func (w *encodingWork) report(stage string, fraction *float64) {
	w.batch.mu.Lock()
	defer w.batch.mu.Unlock()
	w.batch.active[w.op.ID] = activeEncodingFile{w.op.ID, w.op.FileID, filepath.Base(w.op.Source), stage, fraction, w.op.Encoder}
}

func (s encodingStore) prepareEncodingBatch(ctx context.Context, run *encodingRun, batch []*encodingOperation, limits encodingLimits, tools encodingTools, log io.Writer) error {
	available := make([]*encodingOperation, 0, len(batch))
	for _, op := range batch {
		if err := s.checkRunStop(run.ID); err != nil {
			return err
		}
		if err := s.revalidateScene(run, op); err != nil {
			op.Status, op.Reason = runFailed, reasonFor(err)
			continue
		}
		path := op.temporaryOutput()
		if !missingPath(path) || !missingPath(path+".quality") {
			op.Status, op.Reason = runFailed, "Temporary output is occupied"
			continue
		}
		available = append(available, op)
	}
	for _, op := range available {
		op.Status, op.Output, op.Reason = "encoding", op.temporaryOutput(), ""
	}
	if err := s.saveRun(run); err != nil {
		return err
	}
	if len(available) == 0 {
		return nil
	}
	work := &encodingBatch{encodingStore: s, limits: limits, tools: tools, budget: encodingBudget{capacity: limits.slots()}, active: map[string]activeEncodingFile{}}
	return work.prepare(ctx, run, available, log)
}

func missingPath(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, os.ErrNotExist)
}

func (b *encodingBatch) prepare(ctx context.Context, run *encodingRun, batch []*encodingOperation, log io.Writer) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		index int
		work  encodingWork
	}
	results := make(chan result, len(batch))
	var workers sync.WaitGroup
	for i, op := range batch {
		privateOp := *op
		work := encodingWork{batch: b, op: &privateOp, measurements: map[string]qualityChoice{}}
		workers.Go(func() {
			err := work.prepareFile(ctx)
			if err != nil && ctx.Err() == nil {
				work.op.Status, work.op.Reason = runFailed, reasonFor(err)
				work.op.discardOutputs()
			}
			results <- result{i, work}
		})
	}
	defer func() {
		cancel()
		workers.Wait()
	}()
	ticker := time.NewTicker(750 * time.Millisecond)
	defer ticker.Stop()
	for pending := len(batch); pending > 0; {
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case result := <-results:
			if err := context.Cause(ctx); err != nil {
				return err
			}
			work := result.work
			*batch[result.index] = *work.op
			b.mu.Lock()
			delete(b.active, work.op.ID)
			b.mu.Unlock()
			pending--
			if err := b.saveRunAnd(run, func() error { return b.remember(work) }); err != nil {
				return err
			}
		case <-ticker.C:
		}
		if pending > 0 {
			if err := b.reportBatch(run.ID, len(batch), pending, log); err != nil {
				return err
			}
		}
	}
	return nil
}

// remember keeps what later previews and runs reuse of a file: measured qualities, and why it needs nothing.
func (b *encodingBatch) remember(work encodingWork) error {
	for key, choice := range work.measurements {
		if _, err := writeRecord(b.conn, recordQualitySearch, key, choice, anyRevision); err != nil {
			return err
		}
	}
	if !work.notSmaller && work.skip == "" {
		return nil
	}
	completed := completedEncoding{ActionKey: work.op.ActionKey, QuickHash: work.op.QuickHash,
		NotSmaller: work.notSmaller, Skip: work.skip}
	if work.skip == noDamage {
		var err error
		if completed, err = b.healthy(work.op, work.op.Rule.passes()); err != nil {
			return err
		}
	}
	_, err := writeRecord(b.conn, recordCompleted, work.op.skipKey(), completed, anyRevision)
	return err
}

func (b *encodingBatch) reportBatch(id string, total, pending int, log io.Writer) error {
	b.mu.Lock()
	active := make([]activeEncodingFile, 0, len(b.active))
	fraction := float64(total - pending)
	for _, file := range b.active {
		active = append(active, file)
		if file.Progress != nil {
			fraction += *file.Progress
		}
	}
	b.mu.Unlock()
	slices.SortFunc(active, func(a, b activeEncodingFile) int { return strings.Compare(a.ID, b.ID) })
	fraction = min(1, fraction/float64(total))
	reportProgress(log, fraction)
	if time.Since(b.reported) < progressEvery {
		return nil
	}
	b.reported = time.Now()
	limits := b.budget.capacity.snapshot()
	limits["files"], limits["threads"], limits["decode"], limits["perDrive"] = b.limits.Files, b.limits.Threads, b.limits.Decode, b.limits.PerDrive
	progress := progressRecord{ID: id, Stage: "Preparing files", Progress: &fraction,
		Active: mustJSON(active), Used: mustJSON(b.budget.usage().snapshot()), Limits: mustJSON(limits)}
	_, err := putRecord(b.conn, recordProgress, id, progress, anyRevision)
	return err
}

func (s encodingStore) commitEncoding(ctx context.Context, run *encodingRun, op *encodingOperation, log io.Writer) error {
	if filepath.Clean(op.Output) != op.temporaryOutput() || filepath.Dir(op.Output) != filepath.Dir(op.Destination) {
		return encodingError("Unrecognized temporary output or destination")
	}
	if err := s.revalidateScene(run, op); err != nil {
		return err
	}
	if err := verifyEncodingSource(ctx, op, nil); err != nil {
		return err
	}
	info, err := identifyFile(op.Output)
	if err != nil {
		return err
	}
	if info.Size != op.OutputSize {
		return encodingError("Encoded output changed; original retained")
	}
	hash, err := hashFile(op.Output, func(float64) error { return context.Cause(ctx) })
	if cause := context.Cause(ctx); cause != nil {
		return cause
	}
	if err != nil || hash != op.OutputHash {
		return encodingError("Encoded output changed; original retained")
	}
	if err := s.checkRunStop(run.ID); err != nil {
		return err
	}
	op.Status = "publishing"
	if err := s.saveRun(run); err != nil {
		return err
	}
	if err := publishEncoding(op.Output, op.Destination); err != nil {
		return err
	}
	if err := op.cleanupOutput(); err != nil {
		return err
	}
	op.Status = "reconciling"
	if _, err := run.transition(s.saveRun, runReconciling); err != nil {
		return err
	}
	if err := s.reportEncoding(run.ID, "Indexing encoded file"); err != nil {
		return err
	}
	if err := s.scan(op.Destination); err != nil {
		return err
	}
	return s.queue("attach encoded file", map[string]any{"mode": "finalize", "id": run.ID})
}

const errSourceChanged = encodingError("Original changed since preview; it has been retained")

// unchangedSource compares an original with its preview without reading all of it.
func unchangedSource(op *encodingOperation) error {
	identity, err := identifyFile(op.Source)
	if err != nil || op.Identity == nil || identity != *op.Identity {
		return errSourceChanged
	}
	quick, err := quickHash(op.Source)
	if err != nil || (op.QuickHash != "" && quick != op.QuickHash) {
		return errSourceChanged
	}
	return nil
}

func verifyEncodingSource(ctx context.Context, op *encodingOperation, progress func(float64)) error {
	if err := context.Cause(ctx); err != nil {
		return err
	}
	if err := unchangedSource(op); err != nil {
		return err
	}
	hash, err := hashFile(op.Source, func(fraction float64) error {
		if progress != nil {
			progress(fraction)
		}
		return context.Cause(ctx)
	})
	if err != nil {
		return err
	}
	if op.SourceHash != "" && hash != op.SourceHash {
		return errSourceChanged
	}
	op.SourceHash = hash
	return nil
}

func (w *encodingWork) prepareFile(ctx context.Context) error {
	op, batch := w.op, w.batch
	if op.CheckOnly {
		return w.findDamage(ctx)
	}
	w.report("Checking original file contents", nil)
	if err := batch.budget.withSlots(ctx, mediaSlots{budgetHash: 1}, func() error {
		return verifyEncodingSource(ctx, op, func(fraction float64) { w.report("Checking original file contents", &fraction) })
	}); err != nil {
		return err
	}
	produce := w.encodeWithProfile
	if op.Rule.repair() {
		produce = w.repair
	}
	if err := produce(ctx); err != nil {
		return err
	}
	if op.Status == "unchanged" {
		op.discardOutputs()
		return nil
	}
	w.report("Checking encoded file details", nil)
	var output *mediaInfo
	if err := batch.budget.withSlots(ctx, mediaSlots{budgetProbe: 1}, func() error {
		var err error
		output, err = op.Rule.probe(ctx, batch.tools.FFprobe, op.Output, batch.limits.Priority)
		return err
	}); err != nil {
		return err
	}
	if err := verifyEncodedMedia(op, output); err != nil {
		return err
	}
	identity, err := identifyFile(op.Output)
	if err != nil {
		return err
	}
	op.KeepOriginal = op.KeepOriginal || op.Rule.replaces() && op.mayLack(output, identity.Size)
	converting := op.Rule.Quality == "source" || op.Convert || op.Rule.audioOnly() || op.Rule.repair()
	if !converting && identity.Size >= op.Identity.Size {
		w.notSmaller = true
		return encodingError("Output is not smaller; original retained")
	}
	if !converting && op.Rule.Action == "reencode" && (output.Bitrate == 0 || output.Bitrate >= op.Media.Bitrate) {
		return encodingError("Could not validate a lower video bitrate")
	}
	if !op.Rule.repair() { // a repair has already checked its output
		if err := w.validateDecode(ctx); err != nil {
			return err
		}
	}
	w.report("Checking encoded file contents", nil)
	if err := batch.budget.withSlots(ctx, mediaSlots{budgetHash: 1}, func() error {
		var err error
		op.OutputHash, err = hashFile(op.Output, func(fraction float64) error {
			w.report("Checking encoded file contents", &fraction)
			return context.Cause(ctx)
		})
		return err
	}); err != nil {
		return err
	}
	op.Status, op.OutputSize = "validated", identity.Size
	return nil
}

func (w *encodingWork) encodeWithProfile(ctx context.Context) error {
	encoder, err := w.findEncoder(ctx)
	if err != nil {
		return err
	}
	return w.encode(ctx, encoder)
}

func (w *encodingWork) validateDecode(ctx context.Context) error {
	b := w.batch
	w.report("Validating", nil)
	args := []string{"-v", "error", "-xerror", "-nostdin"}
	if b.limits.Profile != "sequential" {
		args = append(args, "-threads", strconv.Itoa(b.limits.Decode), "-filter_threads", "1")
	}
	args = append(args, "-i", w.op.Output, "-map", "0:v", "-map", "0:a?", "-progress", "pipe:1", "-f", "null", "-")
	return b.budget.withSlots(ctx, mediaSlots{budgetValidation: 1, budgetFFmpeg: 1, budgetCPU: b.limits.Decode}, func() error {
		return w.process(ctx, "Validating", args)
	})
}

func (w *encodingWork) process(ctx context.Context, stage string, args []string) error {
	_, err := w.runMedia(ctx, stage, args)
	return err
}

// runMedia runs FFmpeg for this file and returns the end of its messages.
func (w *encodingWork) runMedia(ctx context.Context, stage string, args []string) (string, error) {
	progress := media.Progress{Duration: max(1, w.op.Media.Duration), Update: func(fraction float64) { w.report(stage, &fraction) }}
	stderr, err := runFFmpeg(ctx, w.batch.tools.FFmpeg, w.batch.limits.Priority, args, &progress)
	if ctx.Err() != nil {
		return "", context.Cause(ctx)
	}
	if err != nil {
		return "", ffmpegFailure(stderr, w.op.Source)
	}
	return stderr, nil
}

type detectedEncoder struct {
	ready   chan struct{}
	encoder string
	err     error
}

func (w *encodingWork) findEncoder(ctx context.Context) (string, error) {
	rule := w.op.Rule
	if rule.audioOnly() || rule.repair() && !w.op.remakes("video") {
		return "copy", nil
	}
	key := rule.encoderChoice()
	entry := &detectedEncoder{ready: make(chan struct{})}
	if cached, exists := w.batch.encoders.LoadOrStore(key, entry); exists {
		entry = cached.(*detectedEncoder)
		w.report("Waiting for encoder detection", nil)
		select {
		case <-ctx.Done():
			return "", context.Cause(ctx)
		case <-entry.ready:
			return entry.encoder, entry.err
		}
	}
	entry.encoder, entry.err = w.detectEncoder(ctx)
	close(entry.ready)
	return entry.encoder, entry.err
}

func (w *encodingWork) detectEncoder(ctx context.Context) (string, error) {
	rule, batch := w.op.Rule, w.batch
	choices := []string{rule.Encoder}
	policy := w.fallbackPolicy()
	switch rule.Encoder {
	case "auto":
		choices = automaticEncoders
	case "cpu":
	default:
		if policy == "cpu" {
			choices = append(choices, "cpu")
		}
	}
	attempts := 1
	if policy == "wait" {
		attempts = 13
	}
	for attempt := range attempts {
		if attempt > 0 {
			w.report("Waiting for hardware", nil)
			if err := waitEncoding(ctx, 5*time.Second); err != nil {
				return "", err
			}
		}
		for _, kind := range choices {
			w.report("Detecting encoder", nil)
			name := encoderName(rule.Codec, kind)
			slots := mediaSlots{budgetFFmpeg: 1, budgetCPU: 1, budgetHardware: 1}
			if kind == "cpu" {
				slots[budgetHardware], slots[budgetSoftware] = 0, 1
			}
			var ready bool
			err := batch.budget.withSlots(ctx, slots, func() error {
				ready = encoderUsable(ctx, batch.tools.FFmpeg, name, pixelFormat(name, rule.Bits), batch.limits.Priority, batch.limits.GPU)
				return context.Cause(ctx)
			})
			if err != nil {
				return "", err
			}
			if ready {
				return name, nil
			}
		}
	}
	return "", encodingError("No usable encoder for the selected codec")
}

// fallback is what happens when a chosen GPU is unavailable. Extra options
// belong to that GPU's encoder, so the CPU cannot take over with them.
func (r encodingRule) fallback(limits encodingLimits) string {
	if limits.Fallback == "cpu" && strings.TrimSpace(r.Options) != "" {
		return "fail"
	}
	return limits.Fallback
}

func (w *encodingWork) fallbackPolicy() string {
	if w.op.Rule.Encoder == "auto" || w.op.Rule.Encoder == "cpu" {
		return "cpu"
	}
	return w.op.Rule.fallback(w.batch.limits)
}

func (w *encodingWork) encode(ctx context.Context, encoder string) error {
	op := w.op
	policy := w.fallbackPolicy()
	if strings.HasPrefix(encoder, "lib") && op.Rule.Encoder != "auto" && op.Rule.Encoder != "cpu" {
		op.Fallback = true
	}
	for attempt := range 13 {
		if attempt > 0 {
			w.report("Waiting for hardware", nil)
			if err := waitEncoding(ctx, 5*time.Second); err != nil {
				return err
			}
		}
		op.Encoder = encoder
		err := w.runEncode(ctx)
		if err == nil || ctx.Err() != nil {
			return err
		}
		if encoder == "copy" || strings.HasPrefix(encoder, "lib") || policy == "fail" || !hardwareFailure(err.Error()) {
			return err
		}
		if err := op.cleanupOutput(); err != nil {
			return err
		}
		if policy == "cpu" {
			op.Encoder, op.Fallback = encoderName(op.Rule.Codec, "cpu"), true
			return w.runEncode(ctx)
		}
	}
	return encodingError("Hardware encoder still unavailable after one minute")
}

func (w *encodingWork) runEncode(ctx context.Context) error {
	op, limits := w.op, w.batch.limits
	if op.Rule.Quality == "visual" && op.Encoder != "copy" && op.MeasuredWith != op.Encoder {
		if err := w.measureQuality(ctx); err != nil || op.Status == "unchanged" {
			return err
		}
	}
	if op.Rule.Level && op.Gains == nil {
		if err := w.measureVolume(ctx); err != nil || op.Status == "unchanged" {
			return err
		}
	}
	stage := "Encoding"
	slots := mediaSlots{budgetFFmpeg: 1}
	switch {
	case op.Encoder == "copy":
		stage = "Converting audio"
		slots[budgetAudio], slots[budgetCPU] = 1, 1
	case strings.HasPrefix(op.Encoder, "lib"):
		slots[budgetSoftware], slots[budgetCPU] = 1, limits.Threads
	default:
		slots[budgetHardware], slots[budgetCPU] = 1, limits.Decode
	}
	if op.Fallback {
		stage = "Encoding (CPU fallback)"
	}
	if op.Rule.repair() {
		stage = op.repairStage()
	}
	w.report(stage, nil)
	args, err := encodingCommand(op, limits)
	if err != nil {
		return err
	}
	return w.batch.budget.withSlots(ctx, slots, func() error { return w.process(ctx, stage, args) })
}

func (w *encodingWork) measureQuality(ctx context.Context) error {
	op := w.op
	key := op.searchKey(op.Encoder)
	var choice qualityChoice
	revision, err := getRecord(w.batch.conn, recordQualitySearch, key, &choice)
	if err != nil {
		return err
	}
	if revision < 0 {
		choice, err = w.searchQuality(ctx)
		if err != nil {
			return err
		}
		w.measurements[key] = choice
	}
	op.CRF, op.VMAF, op.Mbps, op.MeasuredWith = &choice.CRF, &choice.VMAF, &choice.Mbps, op.Encoder
	if reason := visualSkipReason(choice, op.Media, op.Rule); reason != "" {
		op.Status, op.Reason = "unchanged", reason
	}
	return nil
}
