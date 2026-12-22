package tasks

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
)

type encodingScene struct {
	ID    string       `json:"id"`
	Title string       `json:"title"`
	Files []actionFile `json:"files"`
}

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

func loadEncodingLimits(settings encodingSettingsValue) (encodingLimits, error) {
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

func (s encodingStore) queuePreview(automatic bool) (any, error) {
	settings, err := readEncodingSettings(s.conn)
	if err != nil {
		return nil, err
	}
	preview := &encodingPreview{ID: newOwner(), Status: "queued", Automatic: automatic, Created: seconds(now()),
		Settings: settings, revision: -1}
	if err := s.savePreview(preview); err != nil {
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
	if err != nil {
		return nil, err
	}
	result := map[string]string{"id": id}
	if preview.Status != "queued" {
		return result, nil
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
	if err == nil {
		err = s.checkPreviewCancellation(id)
	}
	switch {
	case errors.Is(err, errPreviewCancelled):
		preview.Status, preview.Operations = runCancelled, nil
	case err != nil:
		preview.Status, preview.Error, preview.Operations = runFailed, err.Error(), nil
	default:
		preview.Status = "ready"
	}
	return result, s.savePreview(preview)
}

func (s encodingStore) checkPreviewCancellation(id string) error {
	cancelled, err := requested(s.conn, recordCancel, id)
	if err == nil && cancelled {
		return errPreviewCancelled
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
	if err := s.checkPreviewCancellation(preview.ID); err != nil {
		return err
	}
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
	library, err := s.encodingScenes(ctx, ruleCondition{})
	if err != nil {
		return err
	}
	owners, shared := map[string]string{}, map[string]bool{}
	for _, scene := range library {
		for _, file := range scene.Files {
			if owner, found := owners[file.ID]; found && owner != scene.ID {
				shared[file.ID] = true
			}
			owners[file.ID] = scene.ID
		}
	}
	var allowedScenes map[string]bool
	if preview.Automatic && (preview.AutomationTrigger == "scan" || preview.AutomationTrigger == "identify") {
		allowedScenes = map[string]bool{}
		for _, id := range preview.Scenes {
			allowedScenes[strconv.FormatInt(id, 10)] = true
		}
	}
	p := previewPlanner{encodingStore: s, limits: limits, encoders: map[encoderChoice]string{}, extras: map[string]error{}}
	listed := map[string]int{}
	won := [3]map[string]bool{{}, {}, {}}
	started := seconds(now())
	accept := func(op *encodingOperation) {
		if earlier, found := listed[op.FileID]; !found {
			listed[op.FileID] = len(preview.Operations)
			preview.Operations = append(preview.Operations, op)
		} else if op.Status == "ready" {
			preview.Operations[earlier] = op
		}
	}
	for ruleIndex, rule := range enabled {
		scenes, err := s.encodingScenes(ctx, rule.Condition)
		if err != nil {
			return err
		}
		if allowedScenes != nil {
			scenes = slices.DeleteFunc(scenes, func(scene encodingScene) bool { return !allowedScenes[scene.ID] })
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
			progress := progressRecord{ID: preview.ID, Stage: "Checking files · " + stage, Progress: &fraction,
				Started: started, Heartbeat: seconds(now()), PID: os.Getpid()}
			if _, err := putRecord(s.conn, recordProgress, preview.ID, progress, anyRevision); err != nil {
				return err
			}
			reportProgress(log, fraction)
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
				if earlier, found := listed[file.ID]; found && preview.Operations[earlier].Status == "ready" {
					continue
				}
				op := &encodingOperation{ID: newOwner(), SceneID: scene.ID, Title: cmp.Or(scene.Title, "Scene "+scene.ID),
					Rule: rule, SceneFiles: ids, FileID: file.ID, Source: file.Path, Status: "ready"}
				if err := p.addCandidate(ctx, preview, op, sceneShared, accept); err != nil {
					return err
				}
			}
		}
		if err := p.inspectBatch(ctx, accept); err != nil {
			return err
		}
	}
	return context.Cause(ctx)
}

func (p *previewPlanner) addCandidate(ctx context.Context, preview *encodingPreview, op *encodingOperation, shared bool, accept func(*encodingOperation)) error {
	rule := op.Rule
	switch {
	case preview.Automatic && cmp.Or(rule.Trigger, "manual") != cmp.Or(preview.AutomationTrigger, "scan"):
		op.Status, op.Reason = "manual", "Winning rule uses a different trigger"
	case preview.AutomationTrigger == "schedule" && !slices.Contains(preview.RuleIDs, rule.ID):
		op.Status, op.Reason = "manual", "Winning rule is scheduled at another time"
	case !rule.audioOnly() || rule.Level: // leveling must not take its own output again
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
			op.Status, op.Reason = "blocked", err.Error()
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
	hashSlots := make(chan struct{}, p.limits.Hashes)
	var workers sync.WaitGroup
	for _, op := range p.batch {
		workers.Go(func() {
			select {
			case <-ctx.Done():
				return
			case hashSlots <- struct{}{}:
			}
			hash, err := quickHash(op.Source)
			<-hashSlots
			op.QuickHash = hash
			if err == nil {
				op.Media, err = probeMedia(ctx, p.tools.FFprobe, op.Source, p.limits.Priority)
			}
			if err != nil {
				op.Status, op.Reason = "blocked", err.Error()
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
				op.Status, op.Reason = "blocked", err.Error()
			}
		}
		if op.Status == "ready" {
			if err := p.planRecipe(ctx, op); err != nil {
				return err
			}
		}
		accept(op)
	}
	p.batch = p.batch[:0]
	return nil
}

type completedEncoding struct {
	Hash         string `json:"hash,omitempty"`
	ActionKey    string `json:"actionKey"`
	QuickHash    string `json:"quickHash"`
	OutputFileID string `json:"outputFileId"`
	NotSmaller   bool   `json:"notSmaller"`
	Skip         string `json:"skip,omitempty"` // why the file needs nothing
}

func (p *previewPlanner) planRecipe(ctx context.Context, op *encodingOperation) error {
	rule, media := op.Rule, op.Media
	var completed completedEncoding
	if _, err := getRecord(p.conn, recordCompleted, op.completedKey(), &completed); err != nil {
		return err
	}
	if rule.repair() {
		// A full check also answers a quick one.
		for _, key := range []string{op.skipKey(), op.healthKey("")} {
			if completed.ActionKey != "" {
				break
			}
			if _, err := getRecord(p.conn, recordCompleted, key, &completed); err != nil {
				return err
			}
		}
	}
	codecChanged := media.Codec != rule.Codec
	switch {
	case completed.Skip != "" && completed.QuickHash == op.QuickHash:
		op.Status, op.Reason = "unchanged", completed.Skip
	case completed.ActionKey == op.ActionKey && completed.QuickHash == op.QuickHash &&
		(completed.NotSmaller || slices.Contains(op.SceneFiles, completed.OutputFileID)):
		op.Status, op.Reason = "unchanged", "An encoded version already exists for these settings"
		if completed.NotSmaller {
			op.Reason = "Would not get smaller with these settings"
		}
	case rule.repair():
		return nil // the run finds out what the file needs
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
