package tasks

import (
	"database/sql"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
)

// sourceUpdate is one tags or performers update from a stash-box source.
type sourceUpdate struct {
	connection *stash.Connection
	source     *tagSource
	mode       string   // merge or replace
	create     bool     // create source tags that Stash does not have
	skipped    []string // performer fields the user left out
	item       string   // names one item in the log
	force      bool     // also update what was checked within the last day
	checks     checkCache
	result     *counters
	processed  int
	log        io.Writer
}

// runSource updates tags or performers. A queued task names the trigger it was
// queued for, which must still be the action's. After a Scan or Identify, tags
// are updated only for the scenes it recorded.
func runSource(conn *sql.Conn, connection *stash.Connection, action, trigger string, force bool, only []int64, log io.Writer) (any, error) {
	skip := func(reason string) (any, error) { return map[string]any{"skipped": true, "reason": reason}, nil }
	settings, err := readOrganization(conn)
	if err != nil {
		return nil, err
	}
	execution, err := readExecution(conn)
	if err != nil {
		return nil, err
	}
	if trigger != "" && trigger != execution.Triggers[action] {
		return skip("Running strategy changed before the task started.")
	}
	kind, item, label, counted := "scene", "tags for scene", "Tag", []string{"tags_added", "tags_removed"}
	enabled, endpoint, mode := settings.TagUpdateEnabled, settings.TaggerEndpoint, settings.TagUpdateMode
	if action == "performers" {
		kind, item, label, counted = "performer", "performer", "Performer", []string{"fields_changed"}
		enabled, endpoint, mode = settings.PerformerUpdateEnabled, settings.PerformerEndpoint, settings.PerformerUpdateMode
	}
	if !enabled || endpoint == "" {
		return skip(label + " updates are disabled or no source is selected.")
	}
	if action == "performers" && len(settings.PerformerSkippedFields) == len(organizationConstants.PerformerFields) {
		return skip("No performer details are selected.")
	}
	source, patterns, err := loadSource(connection, endpoint)
	if err != nil {
		return nil, err
	}
	checks, err := newCheckCache(conn, endpoint, kind)
	if err != nil {
		return nil, err
	}
	update := &sourceUpdate{connection: connection, source: source, mode: mode, create: settings.TagCreateMissing, skipped: settings.PerformerSkippedFields, item: item, force: force, checks: checks, log: log,
		result: newCounters(append(append([]string{"completed", "failed", "skipped", "unchanged", "cached"}, counted...), "requests")...)}
	if action == "performers" {
		err = update.updatePerformers()
	} else {
		err = update.updateTags(patterns, only)
	}
	if err != nil {
		return nil, err
	}
	update.result.add("requests", source.requests)
	reportProgress(log, 1)
	protocol.Log(log, 'i', fmt.Sprintf("DirtyTasks %s %s finished: %s", strings.ToLower(label), mode, update.result))
	return update.result.result(), nil
}

// errAmbiguous skips an item without saving it as checked.
var errAmbiguous = errors.New("several links to one source are ambiguous")

// page updates the items that changed or were not checked within the last day.
// fetch asks the source about them at once; update then handles one at a time.
func (u *sourceUpdate) page(items []check, total int, fetch func(fresh map[string]bool), update func(i int) error) error {
	fresh := map[string]bool{}
	if !u.force {
		var err error
		if fresh, err = u.checks.fresh(items); err != nil {
			return err
		}
	}
	fetch(fresh)
	var checked []check
	for i, item := range items {
		if fresh[item.id] {
			u.result.add("cached", 1)
		} else if err := update(i); err == errAmbiguous {
			u.result.add("skipped", 1)
		} else if err != nil {
			u.result.add("failed", 1)
			protocol.Log(u.log, 'e', fmt.Sprintf("DirtyTasks could not update %s %s: %v", u.item, item.id, err))
		} else {
			item.at = seconds(now())
			checked = append(checked, item)
		}
		u.processed++
		reportProgress(u.log, float64(u.processed)/float64(max(total, u.processed)))
	}
	// Cache writes share one transaction per fetched page, outside network I/O.
	return u.checks.save(checked)
}

// counters keep their key order for the finished log line.
type counters struct {
	keys   []string
	values map[string]int
}

func newCounters(keys ...string) *counters {
	c := &counters{keys: keys, values: map[string]int{}}
	for _, key := range keys {
		c.values[key] = 0
	}
	return c
}

func (c *counters) add(key string, n int) { c.values[key] += n }

func (c *counters) String() string {
	parts := make([]string, len(c.keys))
	for i, key := range c.keys {
		parts[i] = fmt.Sprintf("%s=%d", key, c.values[key])
	}
	return strings.Join(parts, ", ")
}

func (c *counters) result() map[string]any {
	result := make(map[string]any, len(c.values))
	for key, value := range c.values {
		result[key] = value
	}
	return result
}

// ExitCode reports a task whose updates all failed as a failed Stash job: a
// result, or any action of a plan, with failures and nothing completed.
func ExitCode(output any) int {
	result, _ := output.(map[string]any)
	failed := func(value map[string]any) bool {
		failures, _ := value["failed"].(int)
		completed, _ := value["completed"].(int)
		return failures > 0 && completed == 0
	}
	if failed(result) {
		return 1
	}
	for _, value := range result {
		if action, ok := value.(map[string]any); ok && failed(action) {
			return 1
		}
	}
	return 0
}
