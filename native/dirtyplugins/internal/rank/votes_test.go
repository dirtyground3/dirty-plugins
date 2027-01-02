package rank

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"reflect"
	"strings"
	"testing"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

type values = map[string]any

// votes sends DirtyRank's requests to a database of its own.
type votes struct {
	*testing.T
	root string
}

func newVotes(t *testing.T) votes {
	t.Setenv("DIRTY_PLUGINS_DATABASE_PATH", "")
	return votes{t, t.TempDir()}
}

func (v votes) try(mode string, target any, args ...values) error {
	v.Helper()
	all := values{}
	for _, some := range args {
		for key, value := range some {
			all[key] = value
		}
	}
	raw, err := json.Marshal(all)
	if err != nil {
		v.Fatal(err)
	}
	output, err := Run(mode, protocol.Request{Args: raw}, v.root, io.Discard)
	if err != nil {
		return err
	}
	if raw, err = json.Marshal(output); err == nil && target != nil {
		err = json.Unmarshal(raw, target)
	}
	return err
}

func (v votes) must(mode string, target any, args ...values) {
	v.Helper()
	if err := v.try(mode, target, args...); err != nil {
		v.Fatalf("%s %v: %v", mode, args, err)
	}
}

func (v votes) refuse(message, mode string, args ...values) {
	v.Helper()
	if err := v.try(mode, nil, args...); err == nil || !strings.Contains(err.Error(), message) {
		v.Errorf("%s %v: %v, want %q", mode, args, err, message)
	}
}

func (v votes) database(use func(conn *sql.Conn) error) {
	v.Helper()
	if _, err := storage.WithDatabase(v.root, func(conn *sql.Conn, _ string) (any, error) {
		return nil, storage.Write(conn, func() error { return use(conn) })
	}); err != nil {
		v.Fatal(err)
	}
}

func (v votes) exec(statement string, args ...any) {
	v.Helper()
	v.database(func(conn *sql.Conn) error {
		_, err := conn.ExecContext(context.Background(), statement, args...)
		return err
	})
}

type leaderboard struct {
	Revision int64
	States   map[string]performerState
}

func (v votes) all() (board leaderboard) {
	v.Helper()
	v.must("loadAll", &board)
	return board
}

func (v votes) near(label string, got, want float64) {
	v.Helper()
	if math.Abs(got-want) > 5e-8 {
		v.Errorf("%s = %.10f, want %.10f", label, got, want)
	}
}

func TestAVoteIsUndoneAfterItsCategoryOrBoxIsDisabled(t *testing.T) {
	v := newVotes(t)
	settings := func(box, category bool) values {
		boxes, _ := json.Marshal([]values{{"id": "BOX-TEST", "enabled": box}, {"id": "BOX-OTHER", "enabled": true}})
		categories, _ := json.Marshal(values{"BOX-TEST": []values{{"id": "first", "name": "First", "enabled": category}, {"id": "other", "name": "Other"}}})
		return values{"genderBoxes": string(boxes), "categories": string(categories)}
	}
	pair := values{"categoryId": "first", "cohort": "BOX-TEST", "leftId": "2", "rightId": "10"}
	v.must("saveSettings", nil, values{"settings": settings(true, true), "expectedRevision": 0})
	v.must("record", nil, pair, values{"score": 2, "verdictId": "one"})
	v.must("record", nil, pair, values{"score": 1, "verdictId": "two"})

	v.must("saveSettings", nil, values{"settings": settings(true, false), "expectedRevision": 1})
	v.refuse("disabled DirtyRank category", "record", pair, values{"score": 1, "verdictId": "three"})
	v.must("undo", nil, pair, values{"verdictId": "two"})

	v.must("saveSettings", nil, values{"settings": settings(false, true), "expectedRevision": 2})
	v.refuse("battles are disabled", "record", pair, values{"score": 1, "verdictId": "three"})
	v.must("undo", nil, pair, values{"verdictId": "one"})

	var stored struct{ Verdicts [][]any }
	if v.must("loadVerdicts", &stored, pair); len(stored.Verdicts) != 0 {
		t.Errorf("after undoing: %v", stored.Verdicts)
	}
}

func TestVotesAreRecordedConfirmedAndUndone(t *testing.T) {
	v := newVotes(t)
	var saved struct {
		Revision int64
		Settings values
	}
	if v.must("getSettings", &saved); saved.Revision != 0 || len(saved.Settings) != 0 {
		t.Fatalf("a new database has settings: %+v", saved)
	}
	settings := func(first, other string) values {
		categories, _ := json.Marshal(values{"BOX-TEST": []values{{"id": "first", "name": first}, {"id": "other", "name": other}}})
		return values{"genderBoxes": `[{"id":"BOX-TEST","enabled":true}]`, "categories": string(categories), "initialDeviation": "320"}
	}
	v.must("saveSettings", nil, values{"settings": settings("E\u0301lan ⓐ", "Other"), "expectedRevision": 0})

	pool := values{"categoryId": "first", "cohort": "BOX-TEST"}
	pair := values{"categoryId": "first", "cohort": "BOX-TEST", "leftId": "2", "rightId": "10"}
	type vote struct {
		Verdict   []any
		Duplicate bool
		Changed   []changedPerformer
		Left      changedPerformer
	}
	var first, confirmed, repeated vote
	v.must("record", &first, pair, values{"score": 2, "leftLevel": 4, "rightLevel": 2, "verdictId": "first"})
	if !reflect.DeepEqual(first.Verdict, []any{"10", "2", -2.0, 0.0}) {
		t.Errorf("verdict = %v", first.Verdict)
	}
	v.must("record", &confirmed, pair, values{"score": 2, "verdictId": "confirm"})
	if len(confirmed.Changed) != 0 || confirmed.Left.State.Revision != first.Left.State.Revision {
		t.Errorf("the same answer changed ratings: %+v", confirmed)
	}
	// A request sent twice counts once.
	if v.must("record", &repeated, pair, values{"score": -1, "verdictId": "first"}); !repeated.Duplicate {
		t.Errorf("repeated = %+v", repeated)
	}
	v.must("record", nil, pair, values{"rightId": "30", "score": -3, "rightLevel": 5, "verdictId": "third"})
	v.must("record", nil, pair, values{"leftId": "10", "rightId": "30", "score": 0, "verdictId": "draw"})
	v.must("record", nil, pair, values{"categoryId": "other", "score": 1, "verdictId": "other-pool"})
	v.refuse("whole number", "record", pair, values{"score": 4, "verdictId": "invalid"})
	v.refuse("score has the wrong type", "record", pair, values{"score": 1.5, "verdictId": "invalid"})
	v.refuse("later verdict", "undo", pair, values{"verdictId": "first"})

	var stored struct {
		Verdicts [][]any
		Placed   []string
	}
	v.must("loadVerdicts", &stored, pool)
	want := [][]any{{"10", "2", -2.0, 1.0}, {"10", "30", 0.0, 0.0}, {"2", "30", -3.0, 0.0}}
	if !reflect.DeepEqual(stored.Verdicts, want) || !reflect.DeepEqual(stored.Placed, []string{"10", "2", "30"}) {
		t.Errorf("stored = %+v", stored)
	}

	// Votes belong to a category's ID, so swapping two names moves none of them.
	swapped := settings("Other", "E\u0301lan ⓐ")
	swapped["evidenceWeight"] = 2.75
	v.must("saveSettings", nil, values{"settings": swapped, "expectedRevision": 1})
	v.refuse("changed in another session", "saveSettings", values{"settings": swapped, "expectedRevision": 1})
	if v.must("loadVerdicts", &stored, pool); !reflect.DeepEqual(stored.Verdicts, want) {
		t.Errorf("after the rename: %v", stored.Verdicts)
	}

	v.must("undo", nil, pair, values{"verdictId": "confirm"})
	v.must("undo", nil, pair, values{"verdictId": "first"})
	if v.must("loadVerdicts", &stored, pool); !reflect.DeepEqual(stored.Verdicts, want[1:]) {
		t.Errorf("after undoing: %v", stored.Verdicts)
	}
	v.refuse("explicit RESET confirmation", "resetPool", pool)
	var reset struct{ Reset int }
	if v.must("resetPool", &reset, pool, values{"confirm": "RESET"}); reset.Reset != 3 {
		t.Errorf("reset %d performers", reset.Reset)
	}
	if v.must("loadVerdicts", &stored, pool); len(stored.Verdicts) != 0 || len(stored.Placed) != 0 {
		t.Errorf("after the reset: %+v", stored)
	}
	for id, state := range v.all().States {
		if len(state.Pools) != 1 || state.Pools["other|BOX-TEST"].Matches != 1 {
			t.Errorf("the reset reached another category of %s: %+v", id, state.Pools)
		}
	}
}

func TestAnotherSchemaIsRefusedUnchanged(t *testing.T) {
	v := newVotes(t)
	v.must("record", nil, values{"categoryId": "appearance", "cohort": "FEMALE", "leftId": "1", "rightId": "2", "score": 1, "verdictId": "one"})
	v.exec("UPDATE dirty_schema_versions SET version=3 WHERE plugin_id='dirtyRank'")
	for _, mode := range []string{"loadAll", "getSettings"} {
		v.refuse("cannot read database schema 3", mode)
	}
	v.exec("UPDATE dirty_schema_versions SET version=? WHERE plugin_id='dirtyRank'", schemaVersion)
	if board := v.all(); len(board.States) != 2 {
		t.Errorf("states = %+v", board.States)
	}
}

// Changed settings refit one pool after the other. A run that stops in between goes on where it was.
func TestALargeRefitGoesOnAfterAFailure(t *testing.T) {
	v := newVotes(t)
	v.all()
	const performers = 1200
	const date = "2026-01-01T00:00:00.000000Z"
	v.database(func(conn *sql.Conn) error {
		insert := func(category, low, high string, score int) error {
			_, err := conn.ExecContext(context.Background(), "INSERT INTO dirty_rank_verdicts VALUES (?,'FEMALE',?,?,?,0,?,?)",
				category, low, high, score, date, date)
			return err
		}
		for i := range performers {
			if err := insert("appearance", fmt.Sprintf("%04d", i), fmt.Sprintf("%04d", i+1), i%7-3); err != nil {
				return err
			}
		}
		return insert("performance", "0000", "0001", 2)
	})
	v.exec(`CREATE TRIGGER interrupted BEFORE INSERT ON dirty_rank_pools WHEN NEW.category_id='performance'
		BEGIN SELECT RAISE(ABORT, 'interrupted refit'); END`)
	var saved struct{ Revision int64 }
	v.must("saveSettings", &saved, values{"settings": values{"initialRating": 1150, "evidenceWeight": 2}, "expectedRevision": 0})
	if saved.Revision != 1 {
		t.Errorf("settings revision = %d", saved.Revision)
	}
	v.refuse("interrupted refit", "loadAll")
	v.exec("DROP TRIGGER interrupted")
	board := v.all()
	if len(board.States) != performers+1 || board.Revision != 2 {
		t.Fatalf("%d performers, revision %d", len(board.States), board.Revision)
	}
	// Reference ratings: a change here changes every stored leaderboard.
	for _, want := range []struct {
		id, pool          string
		rating, deviation float64
	}{
		{"0000", "appearance|FEMALE", 165.0511711058, 229.9106342367},
		{"0600", "appearance|FEMALE", 1448.2245337560, 135.4156967813},
		{"1200", "appearance|FEMALE", 1638.2554542742, 177.4153053637},
		{"0001", "performance|FEMALE", 956.0522663534, 194.7837478559},
	} {
		got := board.States[want.id].Pools[want.pool]
		v.near(want.id+" rating", got.Rating, want.rating)
		v.near(want.id+" deviation", got.Deviation, want.deviation)
	}
}

func TestResetRecoversACategoryThatCannotRefit(t *testing.T) {
	v := newVotes(t)
	for _, category := range []string{"appearance", "performance"} {
		v.must("record", nil, values{"categoryId": category, "cohort": "FEMALE", "leftId": "1", "rightId": "2", "score": 0, "verdictId": category})
	}
	v.exec(`CREATE TRIGGER broken BEFORE INSERT ON dirty_rank_pools WHEN NEW.category_id='appearance'
		BEGIN SELECT RAISE(ABORT, 'broken refit'); END`)
	for revision, rating := range []int{1200, 1300} {
		v.must("saveSettings", nil, values{"settings": values{"initialRating": rating}, "expectedRevision": revision})
	}
	v.refuse("broken refit", "loadAll")
	v.must("resetPool", nil, values{"categoryId": "appearance", "cohort": "FEMALE", "confirm": "RESET"})
	pools := v.all().States["1"].Pools
	if len(pools) != 1 {
		t.Errorf("pools = %+v", pools)
	}
	v.near("the other category", pools["performance|FEMALE"].Rating, 1300)
}
