package tasks

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

func (s encodingStore) encodingScenes(ctx context.Context, condition ruleCondition) ([]encodingScene, error) {
	find := map[string]any{}
	maps.Copy(find, condition.Find)
	find["per_page"], find["sort"], find["direction"] = 100, "id", "ASC"
	filter := condition.Scene
	if filter == nil {
		filter = map[string]any{}
	}
	var scenes []encodingScene
	for page := 1; ; page++ {
		if err := context.Cause(ctx); err != nil {
			return nil, err
		}
		var data struct {
			FindScenes *struct{ Scenes []encodingScene }
		}
		find["page"] = page
		err := call(s.connection, "query($filter:FindFilterType,$scene:SceneFilterType){findScenes(filter:$filter,scene_filter:$scene){scenes{id title files{id path size}}}}",
			map[string]any{"filter": find, "scene": filter}, &data)
		if err != nil {
			return nil, err
		}
		if data.FindScenes == nil {
			return nil, encodingError("Stash did not return scenes")
		}
		scenes = append(scenes, data.FindScenes.Scenes...)
		if len(data.FindScenes.Scenes) < 100 {
			return scenes, nil
		}
	}
}

type folderLimit struct {
	Path  string
	Files int
}

type encodingLimits struct {
	Files, Probes, Hashes, PerDrive, FFmpeg, Audio, Hardware, Software, Validation, Quality int
	CPU, Threads, Decode                                                                    int
	Profile, Priority, Fallback                                                             string
	Space                                                                                   uint64
	WaitForSpace                                                                            bool
	GPU                                                                                     *int
	Folders                                                                                 []folderLimit
}

func loadEncodingLimits(settings encodingSection) (encodingLimits, error) {
	var options struct {
		Profile string
		Folders []folderLimit
	}
	if len(settings.Performance) > 0 {
		if err := decodeJSON(settings.Performance, &options); err != nil {
			return encodingLimits{}, err
		}
	}
	preset := cmp.Or(options.Profile, encodingSpec.Performance.DefaultProfile)
	if preset == "custom" {
		preset = "balanced"
	}
	index := slices.IndexFunc(encodingSpec.Performance.Profiles, func(p performanceProfile) bool { return p.Value == preset })
	if index < 0 {
		return encodingLimits{}, encodingError("Choose a performance profile")
	}
	profile := encodingSpec.Performance.Profiles[index]
	limits := encodingLimits{Profile: cmp.Or(options.Profile, preset), Files: profile.Files, Probes: profile.Probes, Hashes: profile.Hashes, PerDrive: profile.PerDrive,
		FFmpeg: profile.FFmpeg, Audio: profile.Audio, Hardware: profile.Hardware, Software: profile.Software, Validation: profile.Validation, Quality: profile.Quality,
		CPU: max(1, runtime.NumCPU()*profile.Percent/100), Priority: profile.Priority, Fallback: encodingSpec.Performance.DefaultFallback, Folders: options.Folders}
	if options.Profile == "custom" {
		if err := decodeJSON(settings.Performance, &limits); err != nil {
			return encodingLimits{}, err
		}
	}
	if min(limits.Files, limits.Probes, limits.Hashes, limits.PerDrive, limits.FFmpeg, limits.Audio, limits.Hardware,
		limits.Software, limits.Validation, limits.Quality, limits.CPU) < 1 {
		return encodingLimits{}, encodingError("Invalid encoding limits")
	}
	limits.Decode = max(1, limits.CPU/min(limits.Files, limits.FFmpeg))
	limits.Threads = min(limits.CPU, cmp.Or(limits.Threads, limits.Decode))
	return limits, nil
}

var errPreviewCancelled = errors.New("Preview cancelled")

// queuePreview starts a new preview, which replaces the one before.
func (s encodingStore) queuePreview() (any, error) {
	settings, err := readEncodingSettings(s.conn)
	if err != nil {
		return nil, err
	}
	preview := &encodingPreview{ID: newOwner(), Status: "queued", Created: seconds(now()),
		Settings: settings, revision: -1}
	if err := storage.Write(s.conn, func() error {
		var err error
		if err = s.deletePreviews(); err == nil {
			preview.revision, err = writeRecord(s.conn, recordPreview, preview.ID, preview, preview.revision)
		}
		return err
	}); err != nil {
		return nil, err
	}
	if err := s.queue("calculate preview", map[string]any{"mode": "plan", "id": preview.ID}); err != nil {
		preview.Status, preview.Error = runFailed, err.Error()
		return nil, errors.Join(err, s.savePreview(preview))
	}
	return map[string]string{"id": preview.ID}, nil
}

func (s encodingStore) planPreview(id string, log io.Writer) (any, error) {
	preview, err := s.preview(id)
	result := map[string]string{"id": id}
	if errors.Is(err, errNoPreview) { // replaced while it waited
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	if preview.Status != "queued" {
		return result, nil
	}
	if err := s.tidy(); err != nil {
		protocol.Log(log, 'w', "Could not tidy the encoding records: "+err.Error())
	}
	preview.Status = "planning"
	if err := s.savePreview(preview); err != nil {
		return nil, err
	}
	ctx, stop := watchEncodingStop(func() error { return s.checkPreviewCancellation(id) })
	err = s.buildPreview(ctx, preview, log)
	if cause := context.Cause(ctx); cause != nil {
		err = cause
	}
	stop()
	if stopped := s.checkPreviewCancellation(id); stopped != nil {
		err = stopped
	}
	if errors.Is(err, errPreviewCancelled) {
		return result, s.deletePreview(id)
	}
	preview.finish(err)
	if err := s.savePreview(preview); err != nil {
		return nil, err
	}
	return result, deleteRecords(s.conn, id, recordProgress)
}

func (preview *encodingPreview) finish(err error) {
	if preview.Status = "ready"; err != nil {
		preview.Status, preview.Error, preview.Operations = runFailed, reasonFor(err), nil
	}
}

// checkPreviewCancellation stops a preview that was cancelled or replaced.
func (s encodingStore) checkPreviewCancellation(id string) error {
	cancelled, err := requested(s.conn, recordCancel, id)
	if err != nil {
		return err
	}
	var preview struct{}
	if revision, err := getRecord(s.conn, recordPreview, id, &preview); err != nil || revision >= 0 && !cancelled {
		return err
	}
	return errPreviewCancelled
}

// deletePreviews forgets the current preview.
func (s encodingStore) deletePreviews() error {
	if err := recordTable(s.conn); err != nil {
		return err
	}
	ids, err := storage.Query(s.conn, func(row storage.Row, id *string) error { return row.Scan(id) },
		"SELECT id FROM dirty_tasks_encoding_records WHERE kind=?", recordPreview)
	for _, id := range ids {
		if err == nil {
			err = s.deletePreview(id)
		}
	}
	return err
}

type previewPlanner struct {
	encodingStore
	limits      encodingLimits
	tools       encodingTools
	toolsLoaded bool
	encoders    map[encoderChoice]string
	extras      map[string]error
	batch       []*encodingOperation
}

func (s encodingStore) buildPreview(ctx context.Context, preview *encodingPreview, log io.Writer) error {
	limits, err := loadEncodingLimits(preview.Settings)
	if err != nil {
		return err
	}
	preview.Operations = []*encodingOperation{}
	var enabled []encodingRule
	for kind := range 3 {
		for _, rule := range preview.Settings.Rules {
			if rule.Enabled && rule.kind() == kind {
				enabled = append(enabled, rule)
			}
		}
	}
	if len(enabled) == 0 {
		return nil
	}
	shared, err := sharedFiles(s.connection)
	if err != nil {
		return err
	}
	p := previewPlanner{encodingStore: s, limits: limits, encoders: map[encoderChoice]string{}, extras: map[string]error{}}
	listed := map[string]int{}
	won := [3]map[string]bool{{}, {}, {}}
	started := seconds(now())
	var reported time.Time
	report := func(stage string, fraction float64) error {
		reported = time.Now()
		reportProgress(log, fraction)
		_, err := putRecord(s.conn, recordProgress, preview.ID, progressRecord{ID: preview.ID, Stage: stage, Progress: &fraction,
			Started: started}, anyRevision)
		return err
	}
	planned := func(op *encodingOperation) bool { return op.Status == "ready" || op.Status == "found" }
	accept := func(op *encodingOperation) {
		if earlier, found := listed[op.FileID]; !found {
			listed[op.FileID] = len(preview.Operations)
			preview.Operations = append(preview.Operations, op)
		} else if planned(op) {
			preview.Operations[earlier] = op
		}
	}
	for ruleIndex, rule := range enabled {
		scenes, err := s.encodingScenes(ctx, rule.Condition)
		if err != nil {
			return err
		}
		for sceneIndex, scene := range scenes {
			if err := context.Cause(ctx); err != nil {
				return err
			}
			stage := fmt.Sprintf("scene %d of %d", sceneIndex+1, len(scenes))
			if len(enabled) > 1 {
				stage = fmt.Sprintf("Rule %d of %d · %s", ruleIndex+1, len(enabled), stage)
			}
			fraction := (float64(ruleIndex) + float64(sceneIndex)/float64(len(scenes))) / float64(len(enabled))
			if time.Since(reported) > progressEvery { // a large library has many scenes that take no time
				if err := report("Looking at each file · "+stage, fraction); err != nil {
					return err
				}
			}
			if won[rule.kind()][scene.ID] {
				continue
			}
			won[rule.kind()][scene.ID] = true
			ids := make([]string, len(scene.Files))
			sceneShared := false
			for i, file := range scene.Files {
				ids[i], sceneShared = file.ID, sceneShared || shared[file.ID]
			}
			slices.Sort(ids)
			for _, file := range scene.Files {
				if earlier, found := listed[file.ID]; found && planned(preview.Operations[earlier]) {
					continue
				}
				op := &encodingOperation{ID: newOwner(), SceneID: scene.ID, Title: cmp.Or(scene.Title, "Scene "+scene.ID),
					Rule: rule, SceneFiles: ids, FileID: file.ID, Source: file.Path, Status: "ready"}
				if err := p.addCandidate(ctx, op, sceneShared, accept); err != nil {
					return err
				}
			}
		}
		if err := p.inspectBatch(ctx, accept); err != nil {
			return err
		}
	}
	if slices.ContainsFunc(preview.Operations, (*encodingOperation).awaitsCheck) {
		if err := report("Estimating how long the check takes", 1); err != nil {
			return err
		}
		preview.ReadPace, err = p.readPace(ctx, preview.Operations)
	}
	return cmp.Or(context.Cause(ctx), err)
}

func (p *previewPlanner) addCandidate(ctx context.Context, op *encodingOperation, shared bool, accept func(*encodingOperation)) error {
	if rule := op.Rule; !rule.repair() && (!rule.audioOnly() || rule.Level) { // leveling must not take its own output again
		var generated map[string]any
		if _, err := getRecord(p.conn, recordGenerated, op.FileID, &generated); err != nil {
			return err
		}
		if len(generated) > 0 {
			op.Status, op.Reason = "unchanged", "Generated encoding; original files only"
		}
	}
	if shared && op.Status == "ready" {
		op.Status, op.Reason = "blocked", "Scene has files shared with another scene"
	}
	if op.Status == "ready" {
		if !p.toolsLoaded {
			tools, err := p.mediaTools()
			if err != nil {
				return err
			}
			p.tools, p.toolsLoaded = tools, true
		}
		if p.tools.FFprobe == "" {
			return missingTool("ffprobe")
		}
		identity, err := identifyFile(op.Source)
		if err != nil {
			op.Status, op.Reason = "blocked", reasonFor(err)
		} else {
			op.Identity = &identity
		}
	}
	if op.Status != "ready" || !p.batchFits(op) {
		if err := p.inspectBatch(ctx, accept); err != nil {
			return err
		}
	}
	if op.Status == "ready" {
		p.batch = append(p.batch, op)
	} else {
		accept(op)
	}
	return nil
}

func (p *previewPlanner) batchFits(op *encodingOperation) bool {
	if len(p.batch) >= min(p.limits.Files, p.limits.Probes, cmp.Or(op.Rule.MaxFiles, p.limits.Files)) {
		return false
	}
	onDrive := 0
	for _, pending := range p.batch {
		if pending.Identity.Device == op.Identity.Device {
			onDrive++
		}
	}
	if onDrive >= p.limits.PerDrive {
		return false
	}
	for _, folder := range p.limits.Folders {
		if pathUnder(folder.Path, op.Source) {
			count := 0
			for _, pending := range p.batch {
				if pathUnder(folder.Path, pending.Source) {
					count++
				}
			}
			if count >= folder.Files {
				return false
			}
		}
	}
	return true
}

func pathUnder(folder, path string) bool {
	relative, err := filepath.Rel(folder, path)
	return err == nil && relative != "." && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func (p *previewPlanner) inspectBatch(ctx context.Context, accept func(*encodingOperation)) error {
	if len(p.batch) == 0 {
		return nil
	}
	healthy := make([]completedEncoding, len(p.batch))
	for i, op := range p.batch {
		if op.Rule.repair() {
			if _, err := getRecord(p.conn, recordCompleted, op.skipKey(), &healthy[i]); err != nil {
				return err
			}
		}
	}
	hashSlots := make(chan struct{}, p.limits.Hashes)
	var workers sync.WaitGroup
	for i, op := range p.batch {
		workers.Go(func() {
			select {
			case <-ctx.Done():
				return
			case hashSlots <- struct{}{}:
			}
			hash, err := quickHash(op.Source)
			<-hashSlots
			op.QuickHash = hash
			if err == nil && op.recall(healthy[i]) {
				return
			}
			if err == nil {
				op.Media, err = op.Rule.probe(ctx, p.tools.FFprobe, op.Source, p.limits.Priority)
			}
			if err != nil {
				op.Status, op.Reason = "blocked", reasonFor(err)
				if op.Rule.repair() && strings.HasPrefix(err.Error(), "Could not probe media") {
					op.Reason = "Too damaged to read; it needs a new download"
				}
			}
		})
	}
	workers.Wait()
	for _, op := range p.batch {
		if err := context.Cause(ctx); err != nil {
			return err
		}
		if op.Status == "ready" {
			err := op.setRecipe()
			if err == nil && op.Status == "ready" && op.Rule.hasExtras() {
				err = p.checkExtras(ctx, op.Rule)
			}
			if err != nil {
				op.Status, op.Reason = "blocked", reasonFor(err)
			}
		}
		if op.Status == "ready" {
			if err := p.planRecipe(ctx, op); err != nil {
				return err
			}
		}
	}
	if err := p.look(ctx); err != nil {
		return err
	}
	for _, op := range p.batch {
		accept(op)
	}
	p.batch = p.batch[:0]
	return nil
}

// look runs the quick checks of the repairs in the batch, so the preview shows which files need one.
// A file that needs no other check is done.
func (p *previewPlanner) look(ctx context.Context) error {
	batch := &encodingBatch{limits: p.limits, tools: p.tools}
	healthy := make([]bool, len(p.batch))
	failures := make([]error, len(p.batch))
	var workers sync.WaitGroup
	for i, op := range p.batch {
		if !op.awaitsCheck() || op.Playable {
			continue
		}
		workers.Go(func() {
			health, err := (&encodingWork{batch: batch, op: op}).look(ctx, op.Source, op.Media)
			if failures[i] = err; err != nil {
				return
			}
			if reason := health.problem(); reason != "" {
				op.Status, op.Reason = "found", reason
			} else if health.unsure {
				if !op.Rule.reads() {
					op.Status, op.Reason = "blocked", "Could not be checked; press Run… again"
				}
			} else if healthy[i], op.Playable = true, true; !op.Rule.reads() {
				op.Status, op.Reason = "unchanged", noDamage
			}
		})
	}
	workers.Wait()
	if err := errors.Join(failures...); err != nil {
		return err
	}
	if !slices.Contains(healthy, true) {
		return nil
	}
	return storage.Write(p.conn, func() error {
		for i, op := range p.batch {
			if !healthy[i] {
				continue
			}
			record, err := p.healthy(op, op.Rule.quickPasses())
			if err != nil {
				return err
			}
			if _, err := writeRecord(p.conn, recordCompleted, op.skipKey(), record, anyRevision); err != nil {
				return err
			}
		}
		return nil
	})
}

// readSample is how long a preview reads a few files to estimate the time of a check.
var readSample = 4 * time.Second

// readPace reads some of the files that await a check for a moment, as many at once as the check will,
// and returns the seconds it needs for each byte. It is 0 when that cannot be told.
func (p *previewPlanner) readPace(ctx context.Context, operations []*encodingOperation) (float64, error) {
	var waiting []*encodingOperation
	for _, op := range operations {
		if op.awaitsCheck() {
			sample := *op
			sample.CheckOnly = true
			waiting = append(waiting, &sample)
		}
	}
	pace, told := 0.0, 0.0
	samples := min(3, len(waiting))
	for i := range samples { // spread over the library
		files, _ := selectEncodingBatch(waiting[len(waiting)*i/samples:], p.limits, freeSpace)
		needed := 0.0
		for _, tracks := range []string{"0:v", "0:a"} {
			speed, err := p.readSpeed(ctx, files, tracks)
			if err != nil {
				return 0, err
			}
			needed += 1 / speed // infinite when the trial was too short to tell
		}
		if !math.IsInf(needed, 1) {
			pace, told = pace+needed, told+1
		}
	}
	return pace / max(1, told), nil
}

// readSpeed is how many bytes of these files are checked in a second, together. It is infinite when none has to be.
func (p *previewPlanner) readSpeed(ctx context.Context, files []*encodingOperation, tracks string) (float64, error) {
	short, stop := context.WithTimeout(ctx, readSample)
	defer stop()
	batch := &encodingBatch{limits: p.limits, tools: p.tools, budget: encodingBudget{capacity: p.limits.slots()}, active: map[string]activeEncodingFile{}}
	read := math.Inf(1)
	started := time.Now()
	var workers sync.WaitGroup
	for _, op := range files {
		if tracks == "0:v" && !op.Rule.checks("picture") || tracks == "0:a" && !(op.Rule.checks("audio") && hasAudio(op.Media)) {
			continue
		}
		read = 0
		workers.Go(func() {
			_, _ = (&encodingWork{batch: batch, op: op}).checkTracks(short, "", op.Source, tracks) // its progress counts, not its answer
		})
	}
	workers.Wait()
	for _, op := range files {
		if done := batch.active[op.ID].Progress; done != nil {
			read += *done * float64(op.Identity.Size)
		}
	}
	return read / time.Since(started).Seconds(), context.Cause(ctx)
}

type completedEncoding struct {
	ActionKey    string   `json:"actionKey"`
	QuickHash    string   `json:"quickHash"`
	OutputFileID string   `json:"outputFileId"`
	NotSmaller   bool     `json:"notSmaller"`
	Skip         string   `json:"skip,omitempty"`   // why the file needs nothing
	Checks       []string `json:"checks,omitempty"` // the repair checks a healthy file has passed
	Mtime        int64    `json:"mtime,omitempty"`  // of a healthy file, whose middle its quick hash does not cover
}

// passed tells whether this is the record of a file that has passed these checks as it is now.
func (c completedEncoding) passed(op *encodingOperation, checks []string) bool {
	return c.Skip == noDamage && c.QuickHash == op.QuickHash && (c.Mtime == 0 || c.Mtime == op.Identity.Mtime) &&
		!slices.ContainsFunc(checks, func(check string) bool { return !slices.Contains(c.Checks, check) })
}

// recall uses what earlier checks showed about a file, and tells whether its repair has nothing left to check.
func (op *encodingOperation) recall(healthy completedEncoding) bool {
	op.Playable = healthy.passed(op, op.Rule.quickPasses())
	if !healthy.passed(op, op.Rule.passes()) {
		return false
	}
	op.Status, op.Reason = "unchanged", noDamage
	return true
}

// healthy is the record of a file that passed these checks, with those it passed before.
func (s encodingStore) healthy(op *encodingOperation, passed []string) (completedEncoding, error) {
	var before completedEncoding
	_, err := getRecord(s.conn, recordCompleted, op.skipKey(), &before)
	if before.passed(op, nil) {
		passed = union(before.Checks, passed)
	}
	return completedEncoding{QuickHash: op.QuickHash, Skip: noDamage, Checks: passed, Mtime: op.Identity.Mtime}, err
}

func (p *previewPlanner) planRecipe(ctx context.Context, op *encodingOperation) error {
	rule, media := op.Rule, op.Media
	var completed completedEncoding
	if _, err := getRecord(p.conn, recordCompleted, op.completedKey(), &completed); err != nil {
		return err
	}
	codecChanged := media.Codec != rule.Codec
	switch {
	case completed.Skip != "" && completed.QuickHash == op.QuickHash:
		op.Status, op.Reason = "unchanged", completed.Skip
	case completed.ActionKey == op.ActionKey && completed.QuickHash == op.QuickHash &&
		(completed.NotSmaller || slices.Contains(op.SceneFiles, completed.OutputFileID)):
		op.Status, op.Reason = "unchanged", "An encoded version already exists for these settings"
		if rule.repair() {
			op.Reason = "Already repaired"
		}
		if completed.NotSmaller {
			op.Reason = "Would not get smaller with these settings"
		}
	case rule.repair():
		return nil // its checks find out what the file needs
	case rule.audioOnly():
		// Its video is copied.
	case rule.Action == "resize" && slices.Equal(op.Dimensions, []int{media.Width, media.Height}) && op.FPS == "":
		op.Status, op.Reason = "unchanged", "Already within the requested resolution"
	case rule.Quality == "visual":
		if err := p.applySavedQuality(ctx, op); err != nil {
			var display encodingError
			if !errors.As(err, &display) {
				return err
			}
			op.Status, op.Reason = "blocked", display.Error()
			return nil
		}
	case rule.Quality == "source" && rule.Action == "reencode" && !codecChanged && op.FPS == "":
		op.Status, op.Reason = "unchanged", "Already uses "+map[string]string{"h264": "H.264", "hevc": "H.265"}[rule.Codec]
	case rule.Quality != "source" && media.Bitrate > 0 && media.Bitrate <= *op.Mbps*1e6:
		if rule.Action == "reencode" && codecChanged {
			mbps := rounded(media.Bitrate/1e6, 1000)
			op.Mbps, op.Convert = &mbps, true
		} else {
			op.Status, op.Reason = "unchanged", "Already at or below target bitrate"
		}
	case rule.Action == "reencode" && media.Bitrate == 0:
		op.Status, op.Reason = "blocked", "Video bitrate is unknown; cannot prove a bitrate reduction"
		return nil
	}
	op.estimateSavings()
	return nil
}

// encoder is the encoder a run would use now, or empty when none works.
func (p *previewPlanner) encoder(ctx context.Context, rule encodingRule) (string, error) {
	key := rule.encoderChoice()
	encoder, cached := p.encoders[key]
	if cached {
		return encoder, nil
	}
	choices, fallback := []string{rule.Encoder}, rule.fallback(p.limits)
	switch rule.Encoder {
	case "auto":
		choices = automaticEncoders
	case "cpu":
	default:
		if fallback == "wait" {
			encoder, choices = encoderName(rule.Codec, rule.Encoder), nil
		} else if fallback == "cpu" {
			choices = append(choices, "cpu")
		}
	}
	for _, kind := range choices {
		if p.tools.FFmpeg == "" {
			return "", missingTool("ffmpeg")
		}
		name := encoderName(rule.Codec, kind)
		if encoderUsable(ctx, p.tools.FFmpeg, name, pixelFormat(name, rule.Bits), p.limits.Priority, p.limits.GPU) {
			encoder = name
			break
		}
		if err := context.Cause(ctx); err != nil {
			return "", err
		}
	}
	p.encoders[key] = encoder
	return encoder, nil
}

// checkExtras tests each profile's extra options once per preview. Without a
// working encoder there is nothing to test; the run reports that itself.
func (p *previewPlanner) checkExtras(ctx context.Context, rule encodingRule) error {
	key := rule.actionKey()
	if result, tested := p.extras[key]; tested {
		return result
	}
	encoder, err := p.encoder(ctx, rule)
	if err != nil {
		return err
	}
	if encoder != "" && encoderUsable(ctx, p.tools.FFmpeg, encoder, pixelFormat(encoder, rule.Bits), p.limits.Priority, p.limits.GPU) {
		err = p.tools.testExtras(ctx, rule, encoder, p.limits.Priority, p.limits.GPU)
	}
	if cause := context.Cause(ctx); cause != nil {
		return cause
	}
	p.extras[key] = err
	return err
}

func (p *previewPlanner) applySavedQuality(ctx context.Context, op *encodingOperation) error {
	rule := op.Rule
	encoder, err := p.encoder(ctx, rule)
	if err != nil {
		return err
	}
	if encoder == "" {
		return encodingError("No usable encoder for the selected codec")
	}
	var choice qualityChoice
	revision, err := getRecord(p.conn, recordQualitySearch, op.searchKey(encoder), &choice)
	if err != nil || revision < 0 {
		return err
	}
	op.CRF, op.VMAF, op.Mbps, op.MeasuredWith = &choice.CRF, &choice.VMAF, &choice.Mbps, encoder
	if reason := visualSkipReason(choice, op.Media, rule); reason != "" {
		op.Status, op.Reason = "unchanged", reason
	}
	return nil
}
