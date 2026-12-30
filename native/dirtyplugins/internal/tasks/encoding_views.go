package tasks

import (
	"cmp"
	"database/sql"
	"errors"
	"math"
	"slices"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const operationsPerPage = 25

// operationView is the part of an operation the panel shows. Every field is
// present, null when the operation has no value.
type operationView struct {
	ID          string          `json:"id"`
	SceneID     string          `json:"sceneId"`
	Title       string          `json:"title"`
	Source      string          `json:"source"`
	Destination *string         `json:"destination"`
	Status      string          `json:"status"`
	Reason      *string         `json:"reason"`
	Savings     int64           `json:"savings"`
	Dimensions  []int           `json:"dimensions"`
	Mbps        *float64        `json:"mbps"`
	CRF         *float64        `json:"crf"`
	VMAF        *float64        `json:"vmaf"`
	Convert     *bool           `json:"convert"`
	Gains       []float64       `json:"gains,omitempty"`
	Remade      string          `json:"remade,omitempty"`
	Identity    *sourceIdentity `json:"identity"`
	Media       *mediaInfo      `json:"media"`
	Rule        encodingRule    `json:"rule"`
	AddedBytes  *int64          `json:"addedBytes"`
}

func optional[T comparable](value T) *T {
	var zero T
	if value == zero {
		return nil
	}
	return &value
}

func viewOperation(op *encodingOperation) operationView {
	return operationView{ID: op.ID, SceneID: op.SceneID, Title: op.Title, Source: op.Source,
		Destination: optional(op.Destination), Status: op.Status, Reason: optional(op.Reason), Savings: op.Savings,
		Dimensions: op.Dimensions, Mbps: op.Mbps, CRF: op.CRF, VMAF: op.VMAF, Convert: optional(op.Convert), Gains: op.Gains, Remade: op.Remade,
		Identity: op.Identity, Media: op.Media, Rule: op.Rule, AddedBytes: optional(op.AddedBytes)}
}

// fileActionView adds the progress of a running action that deletes originals.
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
	ID               string            `json:"id"`
	Status           string            `json:"status"`
	Created          float64           `json:"created"`
	CheckOnly        bool              `json:"checkOnly,omitempty"`
	Error            string            `json:"error,omitempty"`
	FileAction       *fileActionView   `json:"fileAction,omitempty"`
	Total            int               `json:"total"`
	Page             int               `json:"page"`
	Pages            int               `json:"pages"`
	Counts           map[string]int    `json:"counts"`
	EstimatedSavings int64             `json:"estimatedSavings"`
	ReadyActions     map[string]int    `json:"readyActions"`
	Replaces         bool              `json:"replaces,omitempty"`     // its repairs delete originals
	Healthy          int               `json:"healthy,omitempty"`      // files without damage
	Checked          int               `json:"checked,omitempty"`      // files a check has read in full
	ToCheck          int               `json:"toCheck,omitempty"`      // of this many
	CheckSeconds     *int64            `json:"checkSeconds,omitempty"` // how long a check of this preview takes, roughly
	Repairable       int               `json:"repairable,omitempty"`   // files found to need a repair that no run has repaired
	AddedBytes       int64             `json:"addedBytes"`
	OriginalBytes    int64             `json:"originalBytes"`
	SkipReasons      [][]any           `json:"skipReasons"`
	Operations       []operationView   `json:"operations"`
	Progress         *progressRecord   `json:"progress"`
	FilesPerHour     *float64          `json:"filesPerHour,omitempty"`
	RemainingSeconds *int64            `json:"remainingSeconds,omitempty"`
	Parallelism      *int              `json:"parallelism,omitempty"`
	CancelRequested  *bool             `json:"cancelRequested,omitempty"`
	PauseRequested   *bool             `json:"pauseRequested,omitempty"`
	FileActions      *availableActions `json:"fileActions,omitempty"`
}

// summarize fills the counts, totals and page shared by previews and runs.
func summarize(view *recordView, operations []*encodingOperation, page int) {
	page = max(1, page)
	view.Total, view.Page = len(operations), page
	view.Pages = max(1, (len(operations)+operationsPerPage-1)/operationsPerPage)
	view.Counts = map[string]int{}
	view.ReadyActions = map[string]int{"repair": 0}
	reasons := map[string]int{}
	for _, op := range operations {
		view.Counts[op.Status]++
		switch op.Status {
		case "ready":
			view.EstimatedSavings += op.Savings
			if op.Rule.repair() {
				view.ReadyActions["repair"]++
			}
		case "blocked", "unchanged":
			if op.Reason == noDamage {
				view.Healthy++
				continue
			}
			// Probe errors add tool output after a colon; group by the summary.
			reason, _, _ := strings.Cut(cmp.Or(op.Reason, op.Status), ":")
			reasons[strings.TrimSpace(reason)]++
		}
		if op.Status != "blocked" && op.Status != "unchanged" {
			view.Replaces = view.Replaces || op.Rule.replaces()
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
	view := &recordView{ID: preview.ID, Status: preview.Status, Created: preview.Created, Error: preview.Error}
	operations, left, err := withRepairs(conn, preview.Operations)
	if err != nil {
		return nil, err
	}
	if preview.Status == "ready" {
		view.Repairable = left
	}
	summarize(view, operations, page)
	if preview.ReadPace > 0 {
		size := 0.0
		for _, op := range preview.Operations {
			if op.awaitsCheck() {
				size += float64(op.Identity.Size)
			}
		}
		seconds := int64(math.Round(size * preview.ReadPace))
		view.CheckSeconds = &seconds
	}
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

// previewETA estimates the seconds left in a preview from its pace so far, once there is half a percent and half a minute to go on.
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

// withRepairs lists the operations of a preview or check with what later runs repaired, and how many are left to
// repair. Files that need a repair come first, then those that failed.
func withRepairs(conn *sql.Conn, operations []*encodingOperation) (shown []*encodingOperation, left int, err error) {
	states, err := repairStates(conn, operations)
	if err != nil {
		return nil, 0, err
	}
	shown = slices.Clone(operations)
	for i, op := range shown {
		if state := states[op.ID]; op.Status == "found" && state == "" {
			left++
		} else if op.Status == "found" {
			later := *op
			if later.Status, later.Reason = state, ""; state == "unchanged" {
				later.Reason = noDamage
			}
			shown[i] = &later
		}
	}
	first := []string{"found", runFailed, "repairing", "repaired"}
	rank := func(op *encodingOperation) int {
		if i := slices.Index(first, op.Status); i >= 0 {
			return i
		}
		return len(first)
	}
	slices.SortStableFunc(shown, func(a, b *encodingOperation) int { return cmp.Compare(rank(a), rank(b)) })
	return shown, left, nil
}

// checkProgress counts the files a check has read. Those its preview had already found are not among them.
func (run *encodingRun) checkProgress() (read, toRead int) {
	for _, op := range run.Operations {
		if op.Status == "found" && !op.Playable {
			continue
		}
		if toRead++; op.Status == "found" || op.Status == "unchanged" {
			read++
		}
	}
	return read, toRead
}

// work compares how long files take: a check mostly reads them, other work follows their length.
func (op *encodingOperation) work() float64 {
	switch {
	case op.CheckOnly && op.Identity != nil:
		return float64(op.Identity.Size)
	case op.Media != nil:
		return max(1, op.Media.Duration)
	}
	return 1
}

// pace is the files finished per hour and the seconds left. Until one is finished, only the short trial
// of the preview can tell. What the preview found took no reading, so it says nothing about the files left.
func (run *encodingRun) pace(at float64) (perHour *float64, left *int64) {
	elapsed := cmp.Or(run.PausedAt, at) - cmp.Or(run.Started, at) - run.PausedSeconds
	files, done, remaining := 0, 0.0, 0.0
	for _, op := range run.Operations {
		if op.Status == runFailed {
			continue // most fail before any work
		}
		if !slices.Contains([]string{"completed", "unchanged", "found"}, op.Status) {
			remaining += op.work()
		} else if op.Status != "found" || op.Playable {
			files++
			done += op.work()
		}
	}
	if done == 0 && run.ReadPace > 0 && run.Started != 0 {
		seconds := int64(max(0, remaining*run.ReadPace-elapsed))
		return nil, &seconds
	}
	if elapsed <= 0 || done == 0 {
		return nil, nil
	}
	rate := math.Round(3600*float64(files)/elapsed*100) / 100
	seconds := int64(math.Round(elapsed * remaining / done))
	return &rate, &seconds
}

// runView reports a run, with its pace and what is left while it is active.
func runView(conn *sql.Conn, run *encodingRun, page int) (*recordView, error) {
	view := &recordView{ID: run.ID, Status: run.Status, Created: run.Created, Error: run.Error}
	if run.FileAction != nil {
		view.FileAction = &fileActionView{fileAction: run.FileAction}
	}
	operations := run.Operations
	if view.CheckOnly = run.checkOnly(); view.CheckOnly {
		view.Checked, view.ToCheck = run.checkProgress()
		shown, left, err := withRepairs(conn, operations)
		if err != nil {
			return nil, err
		}
		if operations = shown; terminal(run.Status) {
			view.Repairable = left
		}
	}
	summarize(view, operations, page)
	if slices.Contains([]string{runRunning, runReconciling, runFinalizing}, run.Status) {
		progress, err := readProgress(conn, run.ID)
		if err != nil {
			return nil, err
		}
		view.Progress = progress
	}
	if !terminal(run.Status) {
		view.FilesPerHour, view.RemainingSeconds = run.pace(seconds(now()))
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
	CheckOnly     bool           `json:"checkOnly,omitempty"`
	AddedBytes    int64          `json:"addedBytes"`
	OriginalBytes int64          `json:"originalBytes"`
	Counts        map[string]int `json:"counts"`
	FileAction    bool           `json:"fileActionPending,omitempty"` // it still holds the files
}

func (run *encodingRun) summary() runSummary {
	row := runSummary{ID: run.ID, Status: run.Status, Created: run.Created, CheckOnly: run.checkOnly(), Counts: map[string]int{"completed": 0},
		FileAction: run.FileAction != nil && (run.FileAction.Status == "queued" || run.FileAction.Status == "running")}
	for _, op := range run.Operations {
		row.AddedBytes += op.AddedBytes
		if op.AddedBytes != 0 && op.Identity != nil {
			row.OriginalBytes += op.Identity.Size
		}
		if op.Status == "completed" || op.Status == "found" {
			row.Counts[op.Status]++
		}
	}
	return row
}

// listRuns is polled, so it reads the states of the runs but none of their files.
func listRuns(conn *sql.Conn) ([]runSummary, error) {
	if err := recordTable(conn); err != nil {
		return nil, err
	}
	runs, err := storage.Query(conn, func(row storage.Row, summary *runSummary) error {
		var raw []byte
		if err := row.Scan(&raw); err != nil {
			return err
		}
		var run encodingRun
		if err := decodeRecord(raw, &run); err != nil {
			return err
		}
		if run.Summary == nil { // of a version that stored a run in one piece
			*summary = run.summary()
		} else {
			*summary = *run.Summary
		}
		return nil
	}, "SELECT value_json FROM dirty_tasks_encoding_records WHERE kind=? ORDER BY updated_at DESC LIMIT 50", recordRun)
	return append([]runSummary{}, runs...), err
}

// latestPreview is the preview the panel can still use: calculated, with something left to do and
// for the rules as they are.
func (s encodingStore) latestPreview() (map[string]string, error) {
	if err := recordTable(s.conn); err != nil {
		return nil, err
	}
	var id string
	err := s.conn.QueryRowContext(ctx(), "SELECT id FROM dirty_tasks_encoding_records WHERE kind=? ORDER BY updated_at DESC LIMIT 1", recordPreview).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	preview, err := s.preview(id)
	if err != nil {
		return nil, err
	}
	rules, err := readEncodingRules(s.conn)
	if err != nil || preview.Status == runFailed || rulesDigest(preview.Settings.Rules) != rulesDigest(rules) {
		return nil, err
	}
	left, err := s.repairable(preview.Operations)
	if err != nil {
		return nil, err
	}
	has := func(status string) bool {
		return slices.ContainsFunc(preview.Operations, func(op *encodingOperation) bool { return op.Status == status })
	}
	if len(left) == 0 && has("found") && !has("ready") {
		return nil, nil // everything it found is repaired
	}
	return map[string]string{"id": preview.ID}, nil
}
