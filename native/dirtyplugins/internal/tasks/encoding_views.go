package tasks

import (
	"cmp"
	"database/sql"
	"math"
	"slices"
	"strings"
)

const operationsPerPage = 25

// operationView is the part of an operation the panel shows. Every field is
// present, null when the operation has no value.
type operationView struct {
	ID            string          `json:"id"`
	SceneID       string          `json:"sceneId"`
	Title         string          `json:"title"`
	FileID        string          `json:"fileId"`
	Source        string          `json:"source"`
	Destination   *string         `json:"destination"`
	Status        string          `json:"status"`
	Reason        *string         `json:"reason"`
	Savings       int64           `json:"savings"`
	Dimensions    []int           `json:"dimensions"`
	Mbps          *float64        `json:"mbps"`
	CRF           *float64        `json:"crf"`
	VMAF          *float64        `json:"vmaf"`
	Convert       *bool           `json:"convert"`
	Gains         []float64       `json:"gains,omitempty"`
	Remade        string          `json:"remade,omitempty"`
	Identity      *sourceIdentity `json:"identity"`
	Media         *mediaInfo      `json:"media"`
	Rule          encodingRule    `json:"rule"`
	ActualSavings *int64          `json:"actualSavings"`
	OutputSize    *int64          `json:"outputSize"`
	AddedBytes    *int64          `json:"addedBytes"`
}

func optional[T comparable](value T) *T {
	var zero T
	if value == zero {
		return nil
	}
	return &value
}

func viewOperation(op *encodingOperation) operationView {
	return operationView{ID: op.ID, SceneID: op.SceneID, Title: op.Title, FileID: op.FileID, Source: op.Source,
		Destination: optional(op.Destination), Status: op.Status, Reason: optional(op.Reason), Savings: op.Savings,
		Dimensions: op.Dimensions, Mbps: op.Mbps, CRF: op.CRF, VMAF: op.VMAF, Convert: optional(op.Convert), Gains: op.Gains, Remade: op.Remade,
		Identity: op.Identity, Media: op.Media, Rule: op.Rule, ActualSavings: op.ActualSavings,
		OutputSize: optional(op.OutputSize), AddedBytes: optional(op.AddedBytes)}
}

// fileActionView adds the progress of a running Delete originals action.
type fileActionView struct {
	*fileAction
	Progress any `json:"progress,omitempty"`
}

// availableActions tells which file actions have eligible files.
type availableActions struct {
	MakePrimary     bool   `json:"makePrimary"`
	DeleteOriginals bool   `json:"deleteOriginals"`
	Error           string `json:"error,omitempty"`
}

// recordView is a preview or run as the panel reads it, with one page of operations.
type recordView struct {
	ID                string            `json:"id"`
	Status            string            `json:"status"`
	Created           float64           `json:"created"`
	Started           float64           `json:"started,omitempty"`
	PausedAt          float64           `json:"pausedAt,omitempty"`
	PausedSeconds     float64           `json:"pausedSeconds,omitempty"`
	RulesDigest       string            `json:"rulesDigest,omitempty"`
	Automatic         bool              `json:"automatic"`
	AutomationTrigger *string           `json:"automationTrigger,omitempty"`
	RuleIDs           []string          `json:"ruleIds,omitempty"`
	RunID             string            `json:"runId,omitempty"`
	Error             string            `json:"error,omitempty"`
	FileAction        *fileActionView   `json:"fileAction,omitempty"`
	PendingStop       *pendingStop      `json:"pendingStop,omitempty"`
	Total             int               `json:"total"`
	Page              int               `json:"page"`
	Pages             int               `json:"pages"`
	Counts            map[string]int    `json:"counts"`
	EstimatedSavings  int64             `json:"estimatedSavings"`
	ReadyActions      map[string]int    `json:"readyActions"`
	ActualSavings     int64             `json:"actualSavings"`
	AddedBytes        int64             `json:"addedBytes"`
	OriginalBytes     int64             `json:"originalBytes"`
	SkipReasons       [][]any           `json:"skipReasons"`
	Operations        []operationView   `json:"operations"`
	Progress          *progressRecord   `json:"progress"`
	FilesPerHour      *float64          `json:"filesPerHour,omitempty"`
	RemainingSeconds  *int64            `json:"remainingSeconds,omitempty"`
	Parallelism       *int              `json:"parallelism,omitempty"`
	CancelRequested   *bool             `json:"cancelRequested,omitempty"`
	PauseRequested    *bool             `json:"pauseRequested,omitempty"`
	FileActions       *availableActions `json:"fileActions,omitempty"`
}

// summarize fills the counts, totals and page shared by previews and runs.
func summarize(view *recordView, operations []*encodingOperation, page int) {
	page = max(1, page)
	view.Total, view.Page = len(operations), page
	view.Pages = max(1, (len(operations)+operationsPerPage-1)/operationsPerPage)
	view.Counts = map[string]int{}
	view.ReadyActions = map[string]int{"resize": 0, "reencode": 0, "audio": 0, "repair": 0}
	reasons := map[string]int{}
	for _, op := range operations {
		view.Counts[op.Status]++
		switch op.Status {
		case "ready":
			view.EstimatedSavings += op.Savings
			switch {
			case op.Rule.audioOnly():
				view.ReadyActions["audio"]++
			case op.Rule.Action == "resize" || op.Rule.Action == "reencode" || op.Rule.repair():
				view.ReadyActions[op.Rule.Action]++
			}
		case "blocked", "unchanged", "manual":
			// Probe errors add tool output after a colon; group by the summary.
			reason, _, _ := strings.Cut(cmp.Or(op.Reason, op.Status), ":")
			reasons[strings.TrimSpace(reason)]++
		}
		if op.ActualSavings != nil {
			view.ActualSavings += *op.ActualSavings
		}
		view.AddedBytes += op.AddedBytes
		if op.AddedBytes != 0 && op.Identity != nil {
			view.OriginalBytes += op.Identity.Size
		}
	}
	view.SkipReasons = [][]any{}
	for reason, count := range reasons {
		view.SkipReasons = append(view.SkipReasons, []any{reason, count})
	}
	slices.SortFunc(view.SkipReasons, func(a, b []any) int {
		return cmp.Or(cmp.Compare(b[1].(int), a[1].(int)), strings.Compare(a[0].(string), b[0].(string)))
	})
	view.Operations = []operationView{}
	if page > view.Pages {
		return
	}
	start := (page - 1) * operationsPerPage
	for _, op := range operations[start:min(len(operations), start+operationsPerPage)] {
		view.Operations = append(view.Operations, viewOperation(op))
	}
}

func readProgress(conn *sql.Conn, id string) (*progressRecord, error) {
	var progress *progressRecord
	_, err := getRecord(conn, recordProgress, id, &progress)
	return progress, err
}

func requested(conn *sql.Conn, kind, id string) (bool, error) {
	var request struct {
		Requested bool `json:"requested"`
	}
	revision, err := getRecord(conn, kind, id, &request)
	// A cancel request is any record; a pause request can be withdrawn.
	return revision >= 0 && (kind == recordCancel || request.Requested), err
}

// previewView reports a preview, with the time left while it plans.
func previewView(conn *sql.Conn, preview *encodingPreview, page int) (*recordView, error) {
	view := &recordView{ID: preview.ID, Status: preview.Status, Created: preview.Created, Automatic: preview.Automatic,
		AutomationTrigger: optional(preview.AutomationTrigger), RuleIDs: preview.RuleIDs, RunID: preview.RunID, Error: preview.Error}
	summarize(view, preview.Operations, page)
	if preview.Status == "planning" {
		progress, err := readProgress(conn, preview.ID)
		if err != nil {
			return nil, err
		}
		if progress != nil {
			progress.ETA = previewETA(progress, seconds(now()))
		}
		view.Progress = progress
	}
	if preview.Status == "queued" || preview.Status == "planning" {
		cancelled, err := requested(conn, recordCancel, preview.ID)
		if err != nil {
			return nil, err
		}
		view.CancelRequested = &cancelled
	}
	return view, nil
}

// previewETA estimates the seconds left in a preview from its pace so far,
// once there is half a percent and half a minute to go on.
func previewETA(progress *progressRecord, at float64) *int64 {
	fraction := 0.0
	if progress.Progress != nil {
		fraction = *progress.Progress
	}
	elapsed := at - progress.Started
	if progress.Started == 0 || fraction < 0.005 || elapsed < 30 {
		return nil
	}
	seconds := int64(math.Round(elapsed * (1 - fraction) / fraction))
	return &seconds
}

// runView reports a run, with its pace and what is left while it is active.
func runView(conn *sql.Conn, run *encodingRun, page int) (*recordView, error) {
	view := &recordView{ID: run.ID, Status: run.Status, Created: run.Created, Started: run.Started, PausedAt: run.PausedAt,
		PausedSeconds: run.PausedSeconds, RulesDigest: run.RulesDigest, Automatic: run.Automatic,
		AutomationTrigger: run.AutomationTrigger, Error: run.Error, PendingStop: run.PendingStop}
	if run.FileAction != nil {
		view.FileAction = &fileActionView{fileAction: run.FileAction}
	}
	summarize(view, run.Operations, page)
	if slices.Contains([]string{runRunning, runReconciling, runFinalizing}, run.Status) {
		progress, err := readProgress(conn, run.ID)
		if err != nil {
			return nil, err
		}
		view.Progress = progress
	}
	if !terminal(run.Status) {
		at := seconds(now())
		elapsed := cmp.Or(run.PausedAt, at) - cmp.Or(run.Started, at) - run.PausedSeconds
		processed := view.Counts["completed"] + view.Counts["failed"] + view.Counts["unchanged"]
		if elapsed > 0 && processed > 0 {
			rate := math.Round(3600*float64(processed)/elapsed*100) / 100
			left := int64(math.Round(elapsed * float64(len(run.Operations)-processed) / float64(processed)))
			view.FilesPerHour, view.RemainingSeconds = &rate, &left
		}
		if view.Progress != nil && len(view.Progress.Limits) > 0 {
			var limits struct {
				Files *int `json:"files"`
			}
			if decodeJSON(view.Progress.Limits, &limits) == nil {
				view.Parallelism = limits.Files
			}
		}
		if run.Status != runPaused {
			paused, err := requested(conn, recordPause, run.ID)
			if err != nil {
				return nil, err
			}
			view.PauseRequested = &paused
		}
	}
	return view, nil
}

// runSummary is one row of the run history.
type runSummary struct {
	ID            string         `json:"id"`
	Status        string         `json:"status"`
	Created       float64        `json:"created"`
	Automatic     bool           `json:"automatic"`
	AddedBytes    int64          `json:"addedBytes"`
	OriginalBytes int64          `json:"originalBytes"`
	Counts        map[string]int `json:"counts"`
}

func listRuns(conn *sql.Conn) ([]runSummary, error) {
	runs, err := listRecords[encodingRun](conn, recordRun, 50)
	if err != nil {
		return nil, err
	}
	result := []runSummary{}
	for _, run := range runs {
		row := runSummary{ID: run.ID, Status: run.Status, Created: run.Created, Automatic: run.Automatic, Counts: map[string]int{"completed": 0}}
		for _, op := range run.Operations {
			row.AddedBytes += op.AddedBytes
			if op.AddedBytes != 0 && op.Identity != nil {
				row.OriginalBytes += op.Identity.Size
			}
			if op.Status == "completed" {
				row.Counts["completed"]++
			}
		}
		result = append(result, row)
	}
	return result, nil
}

// latestPreview is the newest manual preview the panel can still use: one that
// no run used, that is still current, and whose rules are unchanged.
func latestPreview(conn *sql.Conn, rules []encodingRule) (map[string]string, error) {
	previews, err := listRecords[encodingPreview](conn, recordPreview, 20)
	if err != nil {
		return nil, err
	}
	for _, preview := range previews {
		if preview.Automatic {
			continue
		}
		if preview.RunID != "" || slices.Contains([]string{"discarded", "cancelled", "failed"}, preview.Status) ||
			rulesDigest(preview.Settings.Rules) != rulesDigest(rules) {
			return nil, nil
		}
		return map[string]string{"id": preview.ID}, nil
	}
	return nil, nil
}
