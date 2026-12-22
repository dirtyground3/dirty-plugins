package tasks

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/stash"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

// Each scheduled action keeps the last slot it handled. A slot runs once:
// automatically within the grace period, otherwise it is offered as missed until someone runs or skips it.
// Changing a schedule, or leaving it and coming back, starts it afresh from now.
const (
	scheduleNamespace = "dirtyTasks.schedule"
	dueNamespace      = "dirtyTasks.scheduleDue"
	// A failed queue, for example while DirtyTasks is disabled, is retried this much later.
	// Past the grace period the slot is offered as missed instead.
	retry = time.Minute
)

var now = time.Now

func seconds(t time.Time) float64 { return float64(t.UnixNano()) / 1e9 }

func fromSeconds(s float64) time.Time {
	whole, fraction := math.Modf(s)
	return time.Unix(int64(whole), int64(fraction*1e9))
}

// slots yields slot times from now's day in one direction (step -1 or 1), local server time.
func (s Schedule) slots(at time.Time, step int, yield func(time.Time) bool) {
	hours, _ := strconv.Atoi(s.Time[:2])
	minutes, _ := strconv.Atoi(s.Time[3:])
	for offset := range 8 {
		slot := time.Date(at.Year(), at.Month(), at.Day()+offset*step, hours, minutes, 0, 0, time.Local)
		// Go numbers weekdays from Sunday, the schedule from Monday.
		if weekday := (int(slot.Weekday()) + 6) % 7; containsInt(s.Days, weekday) && !yield(slot) {
			return
		}
	}
}

func containsInt(values []int, value int) bool {
	for _, v := range values {
		if v == value {
			return true
		}
	}
	return false
}

func (s Schedule) latest(at time.Time) (slot time.Time, ok bool) {
	s.slots(at, -1, func(t time.Time) bool {
		if !t.After(at) {
			slot, ok = t, true
			return false
		}
		return true
	})
	return
}

func (s Schedule) next(at time.Time) (slot time.Time, ok bool) {
	s.slots(at, 1, func(t time.Time) bool {
		if t.After(at) {
			slot, ok = t, true
			return false
		}
		return true
	})
	return
}

func (s Schedule) fingerprint() string {
	raw, _ := json.Marshal(s)
	return string(raw)
}

type slotState struct {
	Schedule string   `json:"schedule"`
	Slot     float64  `json:"slot"`
	Previous *float64 `json:"previous,omitempty"`
}

// Missed is a slot that is more than the grace period late, for the user to run or skip.
type Missed struct {
	Key   string  `json:"key"`
	Label string  `json:"label"`
	Slot  float64 `json:"slot"`
}

// forgetUnscheduled drops the slots of actions that no longer run on a schedule.
// Their saved time stays in the settings, so a kept slot would make every time
// that passed meanwhile look missed once the action is scheduled again.
func forgetUnscheduled(conn *sql.Conn, actions []action) error {
	stored, err := storage.Query(conn, func(row storage.Row, key *string) error { return row.Scan(key) },
		"SELECT key FROM dirty_metadata WHERE namespace=?", scheduleNamespace)
	if err != nil {
		return err
	}
	stale := slices.DeleteFunc(stored, func(key string) bool {
		return slices.ContainsFunc(actions, func(a action) bool { return a.key == key && a.schedule != nil })
	})
	if len(stale) == 0 {
		return nil
	}
	return storage.Write(conn, func() error {
		for _, key := range stale {
			if _, err := conn.ExecContext(ctx(), "DELETE FROM dirty_metadata WHERE namespace=? AND key=?", scheduleNamespace, key); err != nil {
				return err
			}
		}
		return nil
	})
}

// due splits the scheduled actions into on-time and missed slots and returns the
// next slot. A new or changed schedule starts at now, so nothing before it is due.
func due(conn *sql.Conn, actions []action, at time.Time) (onTime, missed []Missed, upcoming *float64, err error) {
	if err = forgetUnscheduled(conn, actions); err != nil {
		return
	}
	grace := time.Duration(graceMinutes) * time.Minute
	for _, a := range actions {
		if a.schedule == nil {
			continue
		}
		fingerprint := a.schedule.fingerprint()
		var state slotState
		if err = storage.Metadata(conn, scheduleNamespace, a.key, &state); err == nil && state.Schedule != fingerprint {
			err = storage.Write(conn, func() error {
				if err := storage.Metadata(conn, scheduleNamespace, a.key, &state); err != nil || state.Schedule == fingerprint {
					return err
				}
				state = slotState{Schedule: fingerprint, Slot: seconds(at)}
				return storage.PutMetadata(conn, scheduleNamespace, a.key, state)
			})
		}
		if err != nil {
			return
		}
		if latest, ok := a.schedule.latest(at); ok && seconds(latest) > state.Slot {
			item := Missed{a.key, a.label, seconds(latest)}
			if at.Sub(latest) <= grace {
				onTime = append(onTime, item)
			} else {
				missed = append(missed, item)
			}
		}
		if next, ok := a.schedule.next(at); ok && (upcoming == nil || seconds(next) < *upcoming) {
			value := seconds(next)
			upcoming = &value
		}
	}
	return
}

// claim marks a slot handled. Only one process gets true for each slot.
func claim(conn *sql.Conn, a action, slot float64) (bool, error) {
	claimed := false
	err := storage.Write(conn, func() error {
		var state slotState
		if err := storage.Metadata(conn, scheduleNamespace, a.key, &state); err != nil {
			return err
		}
		if state.Schedule != a.schedule.fingerprint() || state.Slot >= slot {
			return nil
		}
		previous := state.Slot
		claimed = true
		return storage.PutMetadata(conn, scheduleNamespace, a.key, slotState{state.Schedule, slot, &previous})
	})
	return claimed, err
}

// release makes a slot due again after its job could not be queued.
func release(conn *sql.Conn, key string, slot float64) error {
	return storage.Write(conn, func() error {
		var state slotState
		if err := storage.Metadata(conn, scheduleNamespace, key, &state); err != nil || state.Slot != slot {
			return err
		}
		state.Slot = 0
		if state.Previous != nil {
			state.Slot = *state.Previous
		}
		state.Previous = nil
		return storage.PutMetadata(conn, scheduleNamespace, key, state)
	})
}

// run claims each slot, then queues one DirtyTasks job for every claimed action.
func run(conn *sql.Conn, connection *stash.Connection, actions []action, items []Missed) ([]string, error) {
	byKey := make(map[string]action, len(actions))
	for _, a := range actions {
		byKey[a.key] = a
	}
	var claimed []Missed
	for _, item := range items {
		a, ok := byKey[item.Key]
		if !ok || a.schedule == nil {
			continue
		}
		ok, err := claim(conn, a, item.Slot)
		if err != nil {
			return nil, err
		}
		if ok {
			claimed = append(claimed, item)
		}
	}
	if len(claimed) == 0 {
		return []string{}, nil
	}
	var slot float64
	var keys, names []string
	for _, item := range claimed {
		slot = max(slot, item.Slot)
		keys = append(keys, item.Key)
		names = append(names, item.Label)
	}
	description := schedulePrefix + strings.Join(names, ", ") + " (" + fromSeconds(slot).Format("Mon 2006-01-02 15:04") + ")"
	_, err := queue(connection, description, map[string]any{"mode": "automation", "automationTrigger": "schedule", "actions": keys, "slot": slot})
	if err != nil {
		for _, item := range claimed {
			if releaseErr := release(conn, item.Key, item.Slot); releaseErr != nil {
				err = errors.Join(err, releaseErr)
			}
		}
		return nil, fmt.Errorf("DirtyTasks could not queue %s: %w", strings.Join(names, ", "), err)
	}
	return keys, nil
}

type nextDue struct {
	At       *float64 `json:"at"`
	Revision int64    `json:"revision"`
}

// CheckDue is the best-effort scheduler that every DirtyPlugins call runs. The
// common case is one read of the stored next-due time: no Stash request and no write.
// Only a due slot, or changed DirtyTasks settings, reads the schedules again.
func CheckDue(conn *sql.Conn, connection *stash.Connection) (queued []string, err error) {
	var stored, revision sql.NullString
	err = conn.QueryRowContext(ctx(), `SELECT
 (SELECT value FROM dirty_metadata WHERE namespace=? AND key='next'),
 (SELECT value FROM dirty_metadata WHERE namespace='dirtyPlugins.settings' AND key=?)`,
		dueNamespace, "plugin-revision:"+PluginID).Scan(&stored, &revision)
	// No DirtyTasks settings, so no schedules.
	if err != nil || !stored.Valid && !revision.Valid {
		return nil, err
	}
	var next nextDue
	json.Unmarshal([]byte(stored.String), &next)
	current, _ := strconv.ParseInt(revision.String, 10, 64)
	at := now()
	if stored.Valid && next.Revision == current && (next.At == nil || seconds(at) < *next.At) {
		return nil, nil
	}
	actions, err := automatic(conn)
	if err != nil {
		return nil, err
	}
	onTime, _, upcoming, err := due(conn, actions, at)
	if err != nil {
		return nil, err
	}
	queued, err = run(conn, connection, actions, onTime)
	if err != nil {
		later := seconds(at.Add(retry))
		if upcoming == nil || later < *upcoming {
			upcoming = &later
		}
	}
	return queued, errors.Join(err, storage.Write(conn, func() error {
		return storage.PutMetadata(conn, dueNamespace, "next", nextDue{upcoming, current})
	}))
}

// checkSchedules lists missed slots for the browser to ask about. On-time
// slots were already queued by this call's CheckDue.
func checkSchedules(conn *sql.Conn) (any, error) {
	actions, err := automatic(conn)
	if err != nil {
		return nil, err
	}
	_, missed, upcoming, err := due(conn, actions, now())
	if missed == nil {
		missed = []Missed{}
	}
	return map[string]any{"missed": missed, "next": upcoming}, err
}

// missedChoice is the panel's answer to one missed schedule.
type missedChoice struct {
	Key  string  `json:"key"`
	Slot float64 `json:"slot"`
	Run  bool    `json:"run"`
}

// resolveMissed runs or skips the missed slots the user answered. Slots that
// another tab handled meanwhile are ignored.
func resolveMissed(conn *sql.Conn, connection *stash.Connection, choices []missedChoice, log func(string)) (any, error) {
	actions, err := automatic(conn)
	if err != nil {
		return nil, err
	}
	byKey := make(map[string]action, len(actions))
	for _, a := range actions {
		byKey[a.key] = a
	}
	var selected []Missed
	skipped := []string{}
	for _, choice := range choices {
		a, known := byKey[choice.Key]
		if !known || a.schedule == nil || choice.Slot == 0 {
			continue
		}
		item := Missed{choice.Key, a.label, choice.Slot}
		if choice.Run {
			selected = append(selected, item)
			continue
		}
		skipped = append(skipped, choice.Key)
		ok, err := claim(conn, a, choice.Slot)
		if err != nil {
			return nil, err
		}
		if ok {
			log("DirtyTasks skipped the missed " + a.label + " run scheduled for " + fromSeconds(choice.Slot).Format("Mon 2006-01-02 15:04") + ".")
		}
	}
	queued, err := run(conn, connection, actions, selected)
	return map[string]any{"queued": queued, "skipped": skipped}, err
}
