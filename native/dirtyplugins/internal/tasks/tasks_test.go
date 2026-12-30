package tasks

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// fakeStash answers the requests automation sends and counts them.
type fakeStash struct {
	gone    []int64 // deleted scenes
	jobs    []map[string]string
	queued  []map[string]any
	queries int
	fail    error
}

func (f *fakeStash) install(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	call = func(_ *stash.Connection, query string, variables map[string]any, target any) error {
		f.queries++
		var raw []byte
		if strings.Contains(query, "jobQueue") {
			raw, _ = json.Marshal(map[string]any{"jobQueue": f.jobs})
		} else if strings.Contains(query, "findJob") {
			raw = []byte(`{"findJob":null}`)
			for _, job := range f.jobs {
				if job["id"] == variables["id"] {
					raw, _ = json.Marshal(map[string]any{"findJob": job})
				}
			}
		} else if strings.Contains(query, "findScene(") {
			found := map[string]any{}
			for _, match := range regexp.MustCompile(`s(\d+):`).FindAllStringSubmatch(query, -1) {
				if id, _ := strconv.ParseInt(match[1], 10, 64); !slices.Contains(f.gone, id) {
					found["s"+match[1]] = map[string]string{"id": match[1]}
				}
			}
			raw, _ = json.Marshal(found)
		} else {
			if f.fail != nil {
				return f.fail
			}
			f.queued = append(f.queued, variables)
			raw, _ = json.Marshal(map[string]any{"runPluginTask": "90"})
		}
		return json.Unmarshal(raw, target)
	}
}

func database(t *testing.T, test func(*sql.Conn)) {
	t.Helper()
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	if _, err := storage.WithDatabase(t.TempDir(), func(conn *sql.Conn, _ string) (any, error) {
		test(conn)
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
}

func save(t *testing.T, conn *sql.Conn, values map[string]any) {
	t.Helper()
	encoded, _ := json.Marshal(values)
	var decoded map[string]any
	json.Unmarshal(encoded, &decoded)
	if _, err := storage.Replace(conn, PluginID, decoded, nil); err != nil {
		t.Fatal(err)
	}
}

func clock(t *testing.T, at time.Time) *time.Time {
	current := at
	previous := now
	now = func() time.Time { return current }
	t.Cleanup(func() { now = previous })
	return &current
}

func sceneHook(id int64, input any) protocol.Hook {
	return protocol.Hook{ID: id, Type: "Scene.Update.Post", Input: input}
}

func request(args map[string]any) protocol.Request {
	parsed, err := protocol.ReadRequest(bytes.NewReader(mustJSON(map[string]any{"args": args})))
	if err != nil {
		panic(err)
	}
	return parsed
}

func TestAutomaticActions(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		save(t, conn, map[string]any{
			"execution": map[string]any{"move": "scan", "rename": "identify", "tags": "scan", "performers": "generate",
				"backup": "schedule", "listener": "python",
				"encoding":  map[string]any{"a": "scan", "c": "schedule"},
				"schedules": map[string]any{"backup": map[string]any{"time": "03:00", "days": []any{6, true, 6}}, "encoding:c": map[string]any{"time": "03:00", "days": []int{1}}}},
			"organization": map[string]any{"moveEnabled": true, "renameEnabled": true, "tagUpdateEnabled": true, "taggerEndpoint": ""},
			"encoding":     map[string]any{"rules": []any{map[string]any{"id": "a", "enabled": true}, map[string]any{"id": "c", "enabled": true}}},
		})
		actions, err := automatic(conn)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, a := range actions {
			got = append(got, a.key+"="+a.trigger)
		}
		// Generate is retired, tags lack an endpoint, and encoding rules no longer run by themselves.
		if want := []string{"move=scan", "rename=identify", "backup=schedule"}; !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
		if s := actions[2].schedule; s == nil || !slices.Equal(s.Days, []int{6}) {
			t.Fatalf("schedule %+v", s)
		}
	})
}

func TestScheduleValidation(t *testing.T) {
	for _, tc := range []struct {
		time string
		ok   bool
	}{{"00:00", true}, {"23:59", true}, {"24:00", false}, {"12:60", false}, {"+1:00", false}, {"1:00", false}, {"12-00", false}} {
		if _, ok := (Schedule{Time: tc.time, Days: []int{0}}).valid(); ok != tc.ok {
			t.Errorf("%s: %v", tc.time, ok)
		}
	}
	if _, ok := (Schedule{Time: "12:00", Days: []int{7, -1}}).valid(); ok {
		t.Error("a schedule needs a valid day")
	}
}

func TestHookQueuesOneJobPerScan(t *testing.T) {
	fake := &fakeStash{}
	fake.install(t)
	database(t, func(conn *sql.Conn) {
		// Nothing runs after Scan or Identify: Stash is never asked.
		if result, _ := hook(conn, nil, sceneHook(1, nil)); fake.queries != 0 || !strings.Contains(result.(map[string]any)["ignored"].(string), "no action") {
			t.Fatal(result, fake.queries)
		}
		save(t, conn, map[string]any{"execution": map[string]any{"move": "scan", "rename": "identify"},
			"organization": map[string]any{"moveEnabled": true, "renameEnabled": true}})
		for _, other := range []protocol.Hook{{}, {ID: 1, Type: "Performer.Update.Post"}, {Type: "Scene.Update.Post"}} {
			if result, err := hook(conn, nil, other); err != nil || result.(map[string]any)["ignored"] != "not a scene hook" {
				t.Fatal(result, err)
			}
		}
		for _, jobs := range [][]map[string]string{nil,
			{{"id": "4", "status": "RUNNING", "description": "Running plugin task: DirtyTasks: after Scan #3", "startTime": "2026-12-19T10:00:00Z"}},
			{{"id": "3", "status": "READY", "description": "Scanning...", "startTime": ""}}} {
			fake.jobs = jobs
			if result, err := hook(conn, nil, sceneHook(1, nil)); err != nil || result.(map[string]any)["ignored"] != "no Scan or Identify is running" {
				t.Fatal(jobs, result, err)
			}
		}
		fake.jobs = []map[string]string{{"id": "3", "status": "RUNNING", "description": "Scanning...", "startTime": "2026-12-19T10:00:00+01:00"}}
		fake.fail = errors.New("plugin dirtyTasks is disabled")
		if _, err := hook(conn, nil, sceneHook(7, nil)); err == nil || !strings.Contains(err.Error(), "disabled") {
			t.Fatal(err)
		}
		fake.fail = nil
		for _, id := range []int64{7, 5, 7, 9} {
			if _, err := hook(conn, nil, sceneHook(id, nil)); err != nil {
				t.Fatal(err)
			}
		}
		if len(fake.queued) != 1 {
			t.Fatalf("queued %d jobs: %v", len(fake.queued), fake.queued)
		}
		args := fake.queued[0]["args"].(map[string]any)
		if fake.queued[0]["description"] != "DirtyTasks: after Scan #3" || args["mode"] != "automation" {
			t.Fatal(fake.queued[0])
		}
		var plan Plan
		previous := Perform
		t.Cleanup(func() { Perform = previous })
		Perform = func(_ *sql.Conn, _ string, _ *stash.Connection, p Plan, _ io.Writer) (any, error) {
			plan = p
			return p, nil
		}
		var decoded taskArgs
		if err := request(args).Decode(&decoded); err != nil {
			t.Fatal(err)
		}
		if _, err := automation(conn, "", nil, decoded, io.Discard); err != nil {
			t.Fatal(err)
		}
		if plan.Trigger != "scan" || plan.JobID != "3" || !slices.Equal(plan.Scenes, []int64{5, 7, 9}) || !slices.Equal(plan.Actions, []string{"move"}) {
			t.Fatalf("%+v", plan)
		}
		plan = Plan{}
		if result, err := automation(conn, "", nil, decoded, io.Discard); err != nil || plan.Trigger != "" || result.(map[string]any)["skipped"] != "nothing recorded" {
			t.Fatal("the recorded scenes ran twice", result, err)
		}
		// Identify is a separate source with its own job.
		fake.jobs = []map[string]string{{"id": "8", "status": "RUNNING", "description": "Identifying...", "startTime": "2026-12-19T11:00:00Z"}}
		if _, err := hook(conn, nil, sceneHook(5, map[string]any{"id": "5", "title": "Identified"})); err != nil || len(fake.queued) != 2 {
			t.Fatal(err, fake.queued)
		}
	})
}

func TestScanTakesEditedScenes(t *testing.T) {
	fake := &fakeStash{}
	fake.install(t)
	var plans []Plan
	previous := Perform
	t.Cleanup(func() { Perform = previous })
	Perform = func(_ *sql.Conn, _ string, _ *stash.Connection, p Plan, _ io.Writer) (any, error) {
		plans = append(plans, p)
		return p, nil
	}
	database(t, func(conn *sql.Conn) {
		edit := func(id int64, fields ...string) map[string]any {
			t.Helper()
			result, err := hook(conn, nil, protocol.Hook{ID: id, Type: "Scene.Update.Post", Input: map[string]any{}, InputFields: fields})
			if err != nil {
				t.Fatal(err)
			}
			return result.(map[string]any)
		}
		finish := func(id string) map[string]any {
			t.Helper()
			result, err := afterScan(conn, nil, job{id: id, startTime: "2026-12-22T10:35:12Z"})
			if err != nil {
				t.Fatal(err)
			}
			return result.(map[string]any)
		}
		run := func() {
			t.Helper()
			var args taskArgs
			if err := request(fake.queued[len(fake.queued)-1]["args"].(map[string]any)).Decode(&args); err != nil {
				t.Fatal(err)
			}
			if _, err := automation(conn, "", nil, args, io.Discard); err != nil {
				t.Fatal(err)
			}
		}
		save(t, conn, map[string]any{"execution": map[string]any{"rename": "identify"}, "organization": map[string]any{"renameEnabled": true}})
		if result := edit(1, "id", "title"); result["ignored"] != "no action runs after Scan" {
			t.Fatal(result)
		}
		save(t, conn, map[string]any{"execution": map[string]any{"move": "scan"}, "organization": map[string]any{"moveEnabled": true}})
		if finish("9"); len(fake.queued) != 0 {
			t.Fatal("a Scan without changes or edits queued a job", fake.queued)
		}
		// Edits while Dirty plugins run: only their own updates are left out.
		fake.jobs = []map[string]string{{"id": "8", "status": "RUNNING", "description": "Running plugin task: DirtyTasks: after Scan #6", "startTime": "2026-12-22T10:34:00Z"}}
		if result := edit(4, "ids", "tag_ids"); result["ignored"] != "an update by a Dirty plugin" {
			t.Fatal(result)
		}
		edit(2, "id", "stash_ids", "tag_ids")
		fake.jobs = nil
		edit(3, "id", "tag_ids")
		edit(3, "id", "title")
		edit(7, "id", "title")
		fake.gone = []int64{7}
		if len(fake.queued) != 0 {
			t.Fatal("an edit alone queued a job")
		}
		// Every open page reports the finished Scan; the job may already have run.
		finish("11")
		finish("11")
		if len(fake.queued) != 1 || fake.queued[0]["description"] != "DirtyTasks: after Scan #11" {
			t.Fatal(fake.queued)
		}
		run()
		if len(plans) != 1 || plans[0].Trigger != "scan" || !slices.Equal(plans[0].Scenes, []int64{2, 3}) {
			t.Fatalf("%+v", plans)
		}
		edit(5, "id", "title")
		if finish("11"); len(fake.queued) != 1 {
			t.Fatal("one Scan queued two jobs")
		}
		// A Scan that changes files handles them and the edited scenes in its one job.
		fake.jobs = []map[string]string{{"id": "12", "status": "RUNNING", "description": "Scanning...", "startTime": "2026-12-22T10:35:12Z", "addTime": "2026-12-22T10:35:12Z"}}
		if _, err := hook(conn, nil, sceneHook(6, nil)); err != nil {
			t.Fatal(err)
		}
		edit(9, "id", "title")
		run()
		if finish("12"); len(fake.queued) != 2 || !slices.Equal(plans[1].Scenes, []int64{5, 6, 9}) {
			t.Fatalf("%v %+v", fake.queued, plans)
		}
		// The page's report of an internal Scan is ignored and keeps the edits; a failed queue is tried again.
		edit(5, "id", "title")
		added, _ := time.Parse(time.RFC3339, fake.jobs[0]["addTime"])
		fake.jobs[0]["id"] = "13"
		storage.RegisterInternalScan(conn, "13", added)
		if result := finish("13"); result["skipped"] != "a scan started by a Dirty plugin" {
			t.Fatal(result)
		}
		// Edits of a run that could not read the library wait for the next Scan.
		inner := call
		call = func(connection *stash.Connection, query string, variables map[string]any, target any) error {
			if strings.Contains(query, "findScene(") {
				return errors.New("offline")
			}
			return inner(connection, query, variables, target)
		}
		edit(8, "id", "title")
		if finish("15")["queuedJobId"] != "90" {
			t.Fatal("no job for an edited scene")
		}
		var args taskArgs
		if err := request(fake.queued[len(fake.queued)-1]["args"].(map[string]any)).Decode(&args); err != nil {
			t.Fatal(err)
		}
		if _, err := automation(conn, "", nil, args, io.Discard); err == nil {
			t.Fatal("a failed run was hidden")
		}
		call = inner
		if finish("16"); len(fake.queued) != 4 {
			t.Fatal("the edits of a failed run are lost")
		}
		if run(); !slices.Equal(plans[len(plans)-1].Scenes, []int64{5, 8}) {
			t.Fatalf("%+v", plans[len(plans)-1])
		}
		edit(5, "id", "title")
		fake.fail = errors.New("offline")
		if _, err := afterScan(conn, nil, job{id: "14", startTime: "2026-12-22T11:00:00Z"}); err == nil {
			t.Fatal("a failed queue was hidden")
		}
		fake.fail = nil
		if finish14, err := afterScan(conn, nil, job{id: "14", startTime: "2026-12-22T11:00:00Z"}); err != nil || finish14.(map[string]any)["queuedJobId"] != "90" {
			t.Fatal(finish14, err)
		}
	})
}

func TestHookSkipsInternalScans(t *testing.T) {
	fake := &fakeStash{jobs: []map[string]string{{"id": "3", "status": "RUNNING", "description": "Scanning...", "startTime": "2026-12-19T12:00:00Z", "addTime": "2026-12-19T09:59:59Z"}}}
	fake.install(t)
	database(t, func(conn *sql.Conn) {
		save(t, conn, map[string]any{"execution": map[string]any{"backup": "scan"}})
		started, _ := time.Parse(time.RFC3339, "2026-12-19T10:00:00Z")
		registered, _ := json.Marshal(seconds(started))
		conn.ExecContext(ctx(), "INSERT INTO dirty_metadata(namespace,key,value) VALUES (?,?,?)", storage.InternalScansNamespace, "3", string(registered))
		if result, err := hook(conn, nil, sceneHook(1, nil)); err != nil || len(fake.queued) != 0 || !strings.Contains(result.(map[string]any)["ignored"].(string), "Dirty plugin") {
			t.Fatal(result, err)
		}
		// Job IDs restart with Stash: a Scan added later the same day is the user's.
		fake.jobs[0]["addTime"] = "2026-12-19T10:05:00Z"
		if _, err := hook(conn, nil, sceneHook(1, nil)); err != nil || len(fake.queued) != 1 {
			t.Fatal(err, fake.queued)
		}
	})
}

func TestSchedulesRunOncePerSlot(t *testing.T) {
	fake := &fakeStash{}
	fake.install(t)
	monday := time.Date(2026, 12, 21, 2, 30, 0, 0, time.Local)
	at := clock(t, monday)
	database(t, func(conn *sql.Conn) {
		save(t, conn, map[string]any{"organization": map[string]any{"moveEnabled": true}, "execution": map[string]any{"backup": "schedule", "move": "schedule",
			"schedules": map[string]any{"backup": map[string]any{"time": "03:00", "days": []int{0}}, "move": map[string]any{"time": "02:00", "days": []int{0}}}}})
		// A new schedule starts now: today's 02:00 slot is not due.
		if queued, err := CheckDue(conn, nil); err != nil || len(queued) != 0 || fake.queries != 0 {
			t.Fatal(queued, err)
		}
		*at = monday.Add(31 * time.Minute)
		if queued, err := CheckDue(conn, nil); err != nil || !slices.Equal(queued, []string{"backup"}) {
			t.Fatal(queued, err)
		}
		for range 3 {
			if queued, err := CheckDue(conn, nil); err != nil || queued != nil {
				t.Fatal("ran twice", queued, err)
			}
		}
		args := fake.queued[0]["args"].(map[string]any)
		if len(fake.queued) != 1 || args["automationTrigger"] != "schedule" || !slices.Equal(args["actions"].([]string), []string{"backup"}) {
			t.Fatal(fake.queued)
		}
		// A week later both slots are more than the grace period late: missed, not run.
		*at = monday.Add(7*24*time.Hour + 2*time.Hour)
		if queued, err := CheckDue(conn, nil); err != nil || len(queued) != 0 {
			t.Fatal(queued, err)
		}
		result, err := checkSchedules(conn)
		missed := result.(map[string]any)["missed"].([]Missed)
		if err != nil || len(missed) != 2 || missed[0].Key != "move" || missed[1].Key != "backup" {
			t.Fatal(result, err)
		}
		choices := []missedChoice{{"move", missed[0].Slot, true}, {"backup", missed[1].Slot, false}}
		resolved, err := resolveMissed(conn, nil, choices, func(string) {})
		if err != nil || !slices.Equal(resolved.(map[string]any)["queued"].([]string), []string{"move"}) || len(fake.queued) != 2 {
			t.Fatal(resolved, err)
		}
		if result, _ := checkSchedules(conn); len(result.(map[string]any)["missed"].([]Missed)) != 0 {
			t.Fatal("answered slots are still offered", result)
		}
	})
}

// A backup runs every Monday although nobody saved a setting. Installing starts the
// schedule, so an earlier Monday is not missed, and a saved choice replaces it.
func TestNewInstallBacksUpEveryMonday(t *testing.T) {
	fake := &fakeStash{}
	fake.install(t)
	wednesday := time.Date(2026, 12, 23, 12, 0, 0, 0, time.Local)
	at := clock(t, wednesday)
	database(t, func(conn *sql.Conn) {
		check := func(when time.Time, want ...string) {
			t.Helper()
			*at = when
			if queued, err := CheckDue(conn, nil); err != nil || !slices.Equal(queued, want) {
				t.Fatalf("%s queued %v, %v; want %v", when, queued, err, want)
			}
			if result, err := checkSchedules(conn); err != nil || len(result.(map[string]any)["missed"].([]Missed)) != 0 {
				t.Fatalf("%s: %v, %v", when, result, err)
			}
		}
		check(wednesday)
		check(time.Date(2026, 12, 27, 3, 1, 0, 0, time.Local))
		check(time.Date(2026, 12, 28, 3, 1, 0, 0, time.Local), "backup")
		check(time.Date(2027, 1, 4, 3, 1, 0, 0, time.Local), "backup")
		save(t, conn, map[string]any{"execution": map[string]any{"backup": "manual"}})
		check(time.Date(2027, 1, 11, 3, 1, 0, 0, time.Local))
	})
}

// Leaving Schedule ends it: choosing it again, with the time it kept, starts from
// that moment instead of offering the slots that passed in between.
func TestReturningToAScheduleStartsAfresh(t *testing.T) {
	fake := &fakeStash{}
	fake.install(t)
	start := time.Date(2026, 12, 21, 12, 0, 0, 0, time.Local)
	at := clock(t, start)
	database(t, func(conn *sql.Conn) {
		daily := map[string]any{"time": "03:00", "days": []int{0, 1, 2, 3, 4, 5, 6}}
		choose := func(backup, tags string) {
			t.Helper()
			save(t, conn, map[string]any{
				"organization": map[string]any{"tagUpdateEnabled": true, "taggerEndpoint": "https://box.test/graphql"},
				"execution":    map[string]any{"backup": backup, "tags": tags, "schedules": map[string]any{"backup": daily, "tags": daily}}})
			if queued, err := CheckDue(conn, nil); err != nil || len(queued) != 0 {
				t.Fatal(queued, err)
			}
		}
		missed := func() (keys []string) {
			t.Helper()
			result, err := checkSchedules(conn)
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range result.(map[string]any)["missed"].([]Missed) {
				keys = append(keys, item.Key)
			}
			return keys
		}
		choose("schedule", "schedule")
		choose("scan", "schedule")
		*at = start.Add(48 * time.Hour)
		choose("schedule", "schedule")
		// Tags stayed on its schedule, so its slot is still offered.
		if got := missed(); !slices.Equal(got, []string{"tags"}) {
			t.Fatalf("missed = %v, want only tags", got)
		}
		*at = start.Add(72 * time.Hour)
		if got := missed(); !slices.Equal(got, []string{"tags", "backup"}) {
			t.Fatalf("missed = %v, want the slot after the return too", got)
		}
	})
}

func TestFailedScheduleQueueRetriesLater(t *testing.T) {
	fake := &fakeStash{fail: errors.New("plugin dirtyTasks is disabled")}
	fake.install(t)
	start := time.Date(2026, 12, 21, 2, 59, 0, 0, time.Local)
	at := clock(t, start)
	database(t, func(conn *sql.Conn) {
		save(t, conn, map[string]any{"execution": map[string]any{"backup": "schedule",
			"schedules": map[string]any{"backup": map[string]any{"time": "03:00", "days": []int{0, 1, 2, 3, 4, 5, 6}}}}})
		CheckDue(conn, nil)
		*at = start.Add(2 * time.Minute)
		if _, err := CheckDue(conn, nil); err == nil || fake.queries != 1 {
			t.Fatal("a failed queue must be reported", err)
		}
		// The slot was released, and the next attempt waits for the retry interval.
		*at = start.Add(2*time.Minute + retry/2)
		if _, err := CheckDue(conn, nil); err != nil || fake.queries != 1 {
			t.Fatal("retried too early", err, fake.queries)
		}
		fake.fail = nil
		*at = start.Add(2*time.Minute + retry)
		if queued, err := CheckDue(conn, nil); err != nil || !slices.Equal(queued, []string{"backup"}) {
			t.Fatal(queued, err)
		}
		// Once the grace period passes, a slot that could not be queued waits for the user.
		fake.fail = errors.New("plugin dirtyTasks is disabled")
		*at = start.Add(24*time.Hour + 2*time.Minute)
		if _, err := CheckDue(conn, nil); err == nil {
			t.Fatal("a failed queue must be reported")
		}
		*at = start.Add(24*time.Hour + 15*time.Minute)
		if queued, err := CheckDue(conn, nil); err != nil || len(queued) != 0 {
			t.Fatal(queued, err)
		}
		if result, _ := checkSchedules(conn); len(result.(map[string]any)["missed"].([]Missed)) != 1 {
			t.Fatal(result)
		}
	})
}

func TestScheduleSlotsFollowLocalTime(t *testing.T) {
	s := Schedule{Days: []int{0, 4}, Time: "03:00"} // Monday and Friday
	wednesday := time.Date(2026, 12, 23, 12, 0, 0, 0, time.Local)
	latest, ok1 := s.latest(wednesday)
	next, ok2 := s.next(wednesday)
	if !ok1 || !ok2 || latest.Weekday() != time.Monday || next.Weekday() != time.Friday || next.Hour() != 3 {
		t.Fatal(latest, next)
	}
	if latest, _ := s.latest(time.Date(2026, 12, 21, 3, 0, 0, 0, time.Local)); latest.Day() != 21 {
		t.Fatal("a slot at exactly now is the latest", latest)
	}
}

// After a Scan, tag updates read exactly the scenes it recorded; a schedule reads every scene.
func TestPlanTagsReadOnlyTheRecordedScenes(t *testing.T) {
	database(t, func(conn *sql.Conn) {
		organization := map[string]any{"tagUpdateEnabled": true, "taggerEndpoint": " https://box.test/graphql "}
		trigger := func(mode string) {
			save(t, conn, map[string]any{"organization": organization, "execution": map[string]any{"tags": mode,
				"schedules": map[string]any{"tags": map[string]any{"time": "03:00", "days": []any{0}}}, "encoding": map[string]any{}}})
		}
		trigger("scan")
		var asked []any
		previous := call
		t.Cleanup(func() { call = previous })
		call = func(_ *stash.Connection, query string, variables map[string]any, target any) error {
			var raw string
			switch {
			case strings.Contains(query, "configuration"):
				raw = `{"configuration":{"general":{"stashBoxes":[{"endpoint":"https://box.test/graphql"}]},"scraping":{"excludeTagPatterns":[]}}}`
			case strings.Contains(query, "findScenes"):
				asked = append(asked, variables["ids"])
				raw = `{"findScenes":{"count":1,"scenes":[{"id":"7","stash_ids":[],"tags":[],"files":[]}]}}`
			default:
				t.Fatalf("unexpected query %s", query)
			}
			return json.Unmarshal([]byte(raw), target)
		}
		result, err := runSource(conn, nil, "tags", "scan", false, Plan{Trigger: "scan", Scenes: []int64{7}}.only(), io.Discard)
		if err != nil || result.(map[string]any)["skipped"] != 1 {
			t.Fatalf("scan plan = %v, %v", result, err)
		}
		// A trigger changed while the plan waited skips the action.
		if result, err := runSource(conn, nil, "tags", "schedule", false, Plan{Trigger: "schedule", Scenes: []int64{}}.only(), io.Discard); err != nil ||
			result.(map[string]any)["skipped"] != true {
			t.Fatalf("changed trigger = %v, %v", result, err)
		}
		trigger("schedule")
		if _, err := runSource(conn, nil, "tags", "schedule", false, Plan{Trigger: "schedule", Scenes: []int64{}}.only(), io.Discard); err != nil {
			t.Fatal(err)
		}
		if len(asked) != 2 || !slices.Equal(asked[0].([]string), []string{"7"}) || asked[1] != nil {
			t.Fatalf("scenes asked = %#v", asked)
		}
	})
}

// An empty list must never widen to the whole library.
func TestScenePagesReadTheLibraryOrExactlyTheList(t *testing.T) {
	previous := call
	t.Cleanup(func() { call = previous })
	list := make([]int64, 150)
	for _, test := range []struct {
		name  string
		only  []int64
		pages []int // rows of each answer
		ids   []int // IDs of each request; -1 asks for the whole library
	}{
		{"library", nil, []int{100, 50}, []int{-1, -1}},
		{"empty library", nil, []int{0}, []int{-1}},
		{"library that shrinks", nil, []int{100, 0}, []int{-1, -1}},
		{"list", list, []int{100, 50}, []int{100, 50}},
		{"empty list", []int64{}, nil, nil},
	} {
		var asked []int
		call = func(_ *stash.Connection, _ string, variables map[string]any, target any) error {
			ids, listed := variables["ids"].([]string)
			page, count := variables["filter"].(map[string]any)["page"], len(ids)
			if !listed {
				count = -1
			}
			asked = append(asked, count)
			if want := map[bool]int{true: 1, false: len(asked)}[listed]; page != want {
				t.Errorf("%s: page %v, want %d", test.name, page, want)
			}
			return json.Unmarshal(mustJSON(map[string]any{"findScenes": map[string]any{"count": 150, "scenes": make([]tagScene, test.pages[len(asked)-1])}}), target)
		}
		read := 0
		err := eachScenePage(nil, test.only, "id", func(scenes []tagScene, _ int) error { read += len(scenes); return nil })
		want := 0
		for _, rows := range test.pages {
			want += rows
		}
		if err != nil || read != want || !slices.Equal(asked, test.ids) {
			t.Errorf("%s: read %d, asked %v, %v", test.name, read, asked, err)
		}
	}
}

func TestSourceRepliesAreOneJSONValue(t *testing.T) {
	var value map[string]any
	if err := stash.Decode(json.NewDecoder(strings.NewReader(`{"data":{}} invalid`)), &value); err == nil {
		t.Fatal("trailing data was accepted")
	}
	if err := stash.Decode(json.NewDecoder(strings.NewReader("{\"data\":{}}\n")), &value); err != nil {
		t.Fatal(err)
	}
}

func TestRenewedSessionIsAdopted(t *testing.T) {
	connection := &stash.Connection{SessionCookie: &stash.Cookie{Name: "session", Value: "old"}}
	response := &http.Response{Header: http.Header{"Set-Cookie": {"other=x; Max-Age=60", "session=; Max-Age=0", "session=new; Path=/; Max-Age=3600"}}}
	connection.Renew(response)
	if got := connection.SessionCookie.Value; got != "new" {
		t.Fatalf("session = %v", got)
	}
}

func pluginRevision(conn *sql.Conn) (int64, error) {
	snapshot, err := storage.Snapshot(conn, PluginID)
	if err != nil {
		return 0, err
	}
	return snapshot["revision"].(int64), nil
}
