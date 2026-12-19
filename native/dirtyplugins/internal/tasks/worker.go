package tasks

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
	"modernc.org/sqlite"
)

type change struct {
	action Automation
	err    error
	ready  bool
}

// A completion keeps its attempt count so a transient failure can retry it.
// The receiver deduplicates by job ID and start time, so a retry is safe.
type queued struct {
	action Automation
	tries  int
}

type answer struct {
	result   operationResult
	err      error
	item     queued
	revision int64
}

func (a answer) schedule() bool { return a.item.action.Mode == "" }

const (
	maxTries = 3
	// A worker that cannot read its claim for this long gives way.
	expires = 50 * time.Second
)

// The reader cancels in-flight HTTP immediately on a hub step. It never waits
// on a heartbeat, a task dispatch or a full automation queue.
func readJobs(ctx context.Context, connection map[string]any, events chan<- change, stop context.CancelFunc) {
	post := func(c change) error {
		select {
		case events <- c:
			return nil
		default:
			return ErrNetwork
		}
	}
	job, err := Subscribe(ctx, connection, func() error { return post(change{ready: true}) }, func(a Automation) error { return post(change{action: a}) })
	if job.HubStep() != "" {
		stop()
		return
	}
	select {
	case events <- change{err: err}:
	case <-ctx.Done():
	}
}

// owned reports whether the token still holds the saved claim in background
// mode. Freshness decides takeovers only. A worker resuming from sleep keeps
// running until another claim replaces its token. The receiver rechecks the
// token before acting. A busy database returns its error for a retry.
func owned(db *sql.Conn, token string) (bool, error) {
	if token == "" {
		return false, nil
	}
	enabled, err := background(db)
	if err != nil || !enabled {
		return false, err
	}
	prior, err := current(db)
	return err == nil && prior.Token == token, err
}

func busy(err error) bool {
	var sqliteErr *sqlite.Error
	return errors.As(err, &sqliteErr) && sqliteErr.Code()&255 == 5
}

// pick decides whether to dispatch and whether the first pending completion
// goes rather than a schedule check. A reconnect check skips the failure
// pause, since a hub update may have started while the subscription was
// down. After a completion, an overdue schedule gets the next turn so
// failing retries cannot starve it past its grace period.
func pick(alive, recheck, paused, due, turn bool, pending int) (start, take bool) {
	start = alive && (recheck || !paused && (pending > 0 || due))
	return start, start && pending > 0 && !(due && turn)
}

// hold waits until a replaced worker exits and returns the claim with the lock.
func hold(ctx context.Context, db *sql.Conn, path, token string) (owner, func(), error) {
	confirmed := time.Now()
	for {
		ok, err := owned(db, token)
		if err == nil && !ok || err != nil && !busy(err) {
			return owner{}, nil, errRevoked
		}
		if err == nil {
			confirmed = time.Now()
			f, held := lock(path)
			if !held {
				release := func() {
					if f != nil {
						// Windows may release a closed handle's lock late, so unlock first.
						unlock(f)
						f.Close()
					}
				}
				prior, err := current(db)
				if err == nil && prior.Token == token {
					prior.Locked = f != nil
					return prior, release, nil
				}
				release()
				if !busy(err) {
					return owner{}, nil, errRevoked
				}
			}
		} else if time.Since(confirmed) > expires {
			return owner{}, nil, errRevoked
		}
		select {
		case <-ctx.Done():
			return owner{}, nil, ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func Listen(parent context.Context, db *sql.Conn, path, token string, connection map[string]any) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	// A locked writer must never hold up replacement of the executable.
	if _, err := db.ExecContext(ctx, "PRAGMA busy_timeout=0"); err != nil {
		return err
	}
	o, release, err := hold(ctx, db, path, token)
	if err != nil {
		return err
	}
	defer release()
	defer func() {
		o.Health = Health{State: "offline"}
		o.Locked = false
		_ = o.publish(db) // Best effort only. The lock also tells the next caller we exited.
	}()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	events := make(chan change, 64)
	done := make(chan answer, 1)
	confirmed := time.Now()
	// pause delays every dispatch after a failure. recheck makes sure some
	// dispatch, and so a fresh package check, starts after each reconnect.
	// beat is the wall time of the last saved heartbeat. The receiver judges
	// freshness by wall time, which keeps running while a machine sleeps.
	var next, heartbeat, reconnect, pause, beat time.Time
	var pending []queued
	revision := int64(-1)
	// turn lets an overdue schedule go between failing completion retries.
	active, reading, recheck, turn := false, false, false, false
	delay := time.Second
	// Lifetime of a signed-in session once Stash has reported one. Requests
	// renew it, so the worker checks again well before it lapses.
	var session time.Duration
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if _, err := os.Stat(path); err != nil {
			return errRevoked
		}
		// Compare wall times only. The monotonic clock pauses during suspend
		// on Linux and macOS and would hide a heartbeat that went stale.
		now := time.Now().Round(0)
		switch ok, err := owned(db, token); {
		case err == nil && ok:
			confirmed = now
		case !busy(err) || now.Sub(confirmed) > expires:
			return errRevoked
		}
		if !reading && !now.Before(reconnect) {
			reading = true
			go readJobs(ctx, connection, events, cancel)
		}
		// A clock set back also renews at once, since the receiver rejects a
		// heartbeat from the future.
		if !now.Before(heartbeat) || now.Before(beat) {
			if err := o.publish(db); err == nil {
				beat, heartbeat = now, now.Add(15*time.Second)
			} else if !busy(err) {
				return err
			}
		}
		rev, err := storage.Revision(db, pluginID)
		if busy(err) {
			rev, err = revision, nil
		}
		if err != nil {
			return err
		}
		// Dispatch only with a heartbeat the receiver still accepts as fresh.
		alive := now.Sub(beat) < 40*time.Second
		due := rev != revision || !now.Before(next)
		if start, take := pick(alive, recheck, now.Before(pause), due, turn, len(pending)); !active && start {
			active, recheck = true, false
			var item queued
			if take {
				item, pending = pending[0], pending[1:]
			}
			turn = item.action.Mode != ""
			// Goroutines receive values. Only this loop replaces the connection.
			go func(connection map[string]any, item queued, rev int64) {
				result, err := dispatch(ctx, connection, token, item.action)
				done <- answer{result, err, item, rev}
			}(connection, item, rev)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		case event := <-events:
			switch {
			case event.err != nil:
				reading = false
				reconnect = time.Now().Add(delay)
				delay = min(delay*2, 30*time.Second)
				o.State = "reconnecting"
				o.Issue = "network"
				if event.err == ErrAuth || event.err == ErrCertificate || event.err == ErrWebSocket {
					o.Issue = event.err.Error()
				}
				heartbeat = time.Time{}
			case event.ready:
				o.State = "connected"
				o.Issue = ""
				delay = time.Second
				heartbeat = time.Time{}
				// A reply already in flight started before registration and
				// must not cancel the check that follows it.
				next, pause, recheck = time.Time{}, time.Time{}, true
			default:
				if len(pending) >= 64 {
					return ErrNetwork
				}
				pending = append(pending, queued{action: event.action})
			}
		case reply := <-done:
			active = false
			now := time.Now().Round(0)
			if reply.result.Revoked || errors.Is(reply.err, ErrUnavailable) {
				return errRevoked
			}
			if reply.err != nil {
				o.Failed = true
				heartbeat = time.Time{}
				pause = now.Add(30 * time.Second)
				if reply.schedule() {
					revision, next = reply.revision, pause
				} else if reply.item.tries+1 < maxTries {
					reply.item.tries++
					pending = append([]queued{reply.item}, pending...)
				}
			} else {
				if o.Failed {
					o.Failed = false
					heartbeat = time.Time{}
				}
				if reply.schedule() {
					revision = reply.revision
					next = now.Add(5 * time.Minute)
					if slot := reply.result.Next; slot > 0 && slot < float64(next.Unix()) {
						next = time.UnixMilli(int64(slot * 1000))
					}
					// A slot that is already due must not cause back-to-back checks.
					if floor := now.Add(time.Second); next.Before(floor) {
						next = floor
					}
				}
			}
			if reply.result.connection != nil {
				connection, session = reply.result.connection, reply.result.session
			}
			// Keep the known lifetime, as Python does, even when this reply
			// renewed nothing.
			if renew := now.Add(max(session/2, time.Second)); session > 0 && renew.Before(next) {
				next = renew
			}
		}
	}
}
