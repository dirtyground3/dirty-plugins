package rank

import (
	"context"
	"database/sql"
	"errors"
	"maps"
	"math"
	"slices"
	"time"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

const stateVersion = 2
const writeTolerance = 0.01
const poolColumns = "performer_id,category_id,cohort,rating,deviation,matches,wins,losses,draws,last_rated_at"

type repository struct {
	ctx  context.Context
	conn *sql.Conn
}

type performerState struct {
	Version  int               `json:"version"`
	Revision int64             `json:"revision"`
	Pools    map[string]rating `json:"pools"`
}

type changedPerformer struct {
	ID    string          `json:"id"`
	State *performerState `json:"state"`
}

func timestamp() string {
	now := time.Now().UTC().Truncate(time.Microsecond)
	if now.Nanosecond() == 0 {
		return now.Format(time.RFC3339)
	}
	return now.Format("2006-01-02T15:04:05.000000Z")
}

func (r repository) exec(query string, args ...any) error {
	_, err := r.conn.ExecContext(r.ctx, query, args...)
	return err
}

func (r repository) revision() (int64, error) {
	var revision int64
	err := storage.Metadata(r.conn, PluginID, "revision", &revision)
	return revision, err
}

func (r repository) incrementRevision() error {
	revision, err := r.revision()
	if err != nil {
		return err
	}
	return storage.PutMetadata(r.conn, PluginID, "revision", revision+1)
}

func scanPool(rows *sql.Rows, id *string, p *poolID, score *rating) error {
	return rows.Scan(id, &p.category, &p.cohort, &score.Rating, &score.Deviation, &score.Matches,
		&score.Wins, &score.Losses, &score.Draws, &score.LastRatedAt)
}

func newState(revision int64) *performerState {
	return &performerState{stateVersion, revision, map[string]rating{}}
}

func (r repository) allStates() (any, error) {
	revision, err := r.revision()
	if err != nil {
		return nil, err
	}
	rows, err := r.conn.QueryContext(r.ctx, "SELECT "+poolColumns+" FROM dirty_rank_pools ORDER BY performer_id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	states := map[string]*performerState{}
	for rows.Next() {
		var id string
		var p poolID
		var score rating
		if err := scanPool(rows, &id, &p, &score); err != nil {
			return nil, err
		}
		if states[id] == nil {
			states[id] = newState(revision)
		}
		states[id].Pools[p.key()] = score
	}
	return map[string]any{"version": stateVersion, "revision": revision, "states": states}, rows.Err()
}

func (r repository) state(id string, revision int64) (*performerState, error) {
	rows, err := r.conn.QueryContext(r.ctx, "SELECT "+poolColumns+" FROM dirty_rank_pools WHERE performer_id=?", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	state := newState(revision)
	for rows.Next() {
		var performer string
		var p poolID
		var score rating
		if err := scanPool(rows, &performer, &p, &score); err != nil {
			return nil, err
		}
		state.Pools[p.key()] = score
	}
	return state, rows.Err()
}

func (r repository) pools(p poolID) (map[string]rating, error) {
	rows, err := r.conn.QueryContext(r.ctx, "SELECT "+poolColumns+" FROM dirty_rank_pools WHERE category_id=? AND cohort=?", p.category, p.cohort)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]rating{}
	for rows.Next() {
		var id string
		var pool poolID
		var score rating
		if err := scanPool(rows, &id, &pool, &score); err != nil {
			return nil, err
		}
		result[id] = score
	}
	return result, rows.Err()
}

func (r repository) verdicts(p poolID) ([]verdict, error) {
	rows, err := r.conn.QueryContext(r.ctx, `SELECT low_id,high_id,score,confirmations,updated_at FROM dirty_rank_verdicts
		WHERE category_id=? AND cohort=? ORDER BY low_id,high_id`, p.category, p.cohort)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []verdict
	for rows.Next() {
		var row verdict
		if err := rows.Scan(&row.low, &row.high, &row.score, &row.confirmations, &row.updatedAt); err != nil {
			return nil, err
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

// Old verdicts lack levels. Keep their performers marked placed, while the
// most recent active level for each performer still determines their prior.
func (r repository) placements(p poolID) (map[string]int, map[string]bool, error) {
	rows, err := r.conn.QueryContext(r.ctx, `SELECT low_id,high_id,low_level,high_level FROM dirty_rank_verdict_log
		WHERE category_id=? AND cohort=? AND undone_at IS NULL
		AND (low_level IS NULL OR low_level>0 OR high_level>0) ORDER BY sequence`, p.category, p.cohort)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	levels, placed := map[string]int{}, map[string]bool{}
	for rows.Next() {
		var low, high string
		var lowLevel, highLevel sql.NullInt64
		if err := rows.Scan(&low, &high, &lowLevel, &highLevel); err != nil {
			return nil, nil, err
		}
		if !lowLevel.Valid {
			placed[low], placed[high] = true, true
		}
		if lowLevel.Int64 > 0 {
			levels[low], placed[low] = int(lowLevel.Int64), true
		}
		if highLevel.Int64 > 0 {
			levels[high], placed[high] = int(highLevel.Int64), true
		}
	}
	return levels, placed, rows.Err()
}

func (r repository) thresholds(p poolID) ([3]float64, error) {
	values := constants.VerdictThresholds
	err := r.conn.QueryRowContext(r.ctx, "SELECT slightly,better,much FROM dirty_rank_scales WHERE category_id=? AND cohort=?",
		p.category, p.cohort).Scan(&values[0], &values[1], &values[2])
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return values, err
}

func samePool(a, b rating) bool {
	return math.Abs(a.Rating-b.Rating) < writeTolerance && math.Abs(a.Deviation-b.Deviation) < writeTolerance &&
		a.Matches == b.Matches && a.Wins == b.Wins && a.Losses == b.Losses && a.Draws == b.Draws &&
		(a.LastRatedAt == nil && b.LastRatedAt == nil ||
			a.LastRatedAt != nil && b.LastRatedAt != nil && *a.LastRatedAt == *b.LastRatedAt)
}

func (r repository) refit(p poolID, settings fitSettings) (map[string]bool, error) {
	verdicts, err := r.verdicts(p)
	if err != nil {
		return nil, err
	}
	stored, err := r.pools(p)
	if err != nil {
		return nil, err
	}
	levels, _, err := r.placements(p)
	if err != nil {
		return nil, err
	}
	ratings, thresholds := fit(verdicts, levels, settings)
	if len(verdicts) == 0 {
		err = r.exec("DELETE FROM dirty_rank_scales WHERE category_id=? AND cohort=?", p.category, p.cohort)
	} else {
		err = r.exec(`INSERT INTO dirty_rank_scales(category_id,cohort,slightly,better,much) VALUES (?,?,?,?,?)
			ON CONFLICT(category_id,cohort) DO UPDATE SET slightly=excluded.slightly,better=excluded.better,much=excluded.much`,
			p.category, p.cohort, thresholds[0], thresholds[1], thresholds[2])
	}
	if err != nil {
		return nil, err
	}
	changed := map[string]bool{}
	for id, score := range ratings {
		if previous, ok := stored[id]; ok && samePool(previous, score) {
			continue
		}
		err := r.exec(`INSERT INTO dirty_rank_pools(performer_id,category_id,cohort,rating,deviation,matches,wins,losses,draws,last_rated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(performer_id,category_id,cohort) DO UPDATE SET
			rating=excluded.rating,deviation=excluded.deviation,matches=excluded.matches,wins=excluded.wins,
			losses=excluded.losses,draws=excluded.draws,last_rated_at=excluded.last_rated_at`,
			id, p.category, p.cohort, score.Rating, score.Deviation, score.Matches, score.Wins, score.Losses, score.Draws, score.LastRatedAt)
		if err != nil {
			return nil, err
		}
		changed[id] = true
	}
	for id := range stored {
		if _, ok := ratings[id]; ok {
			continue
		}
		if err := r.exec("DELETE FROM dirty_rank_pools WHERE performer_id=? AND category_id=? AND cohort=?", id, p.category, p.cohort); err != nil {
			return nil, err
		}
		changed[id] = true
	}
	return changed, nil
}

func (r repository) loadVerdicts(p poolID) (any, error) {
	verdicts, err := r.verdicts(p)
	if err != nil {
		return nil, err
	}
	_, placed, err := r.placements(p)
	if err != nil {
		return nil, err
	}
	thresholds, err := r.thresholds(p)
	if err != nil {
		return nil, err
	}
	revision, err := r.revision()
	if err != nil {
		return nil, err
	}
	result := make([][]any, 0, len(verdicts))
	for _, v := range verdicts {
		result = append(result, []any{v.low, v.high, v.score, v.confirmations})
	}
	return map[string]any{"categoryId": p.category, "cohort": p.cohort, "revision": revision,
		"thresholds": thresholds, "verdicts": result, "placed": append([]string{}, slices.Sorted(maps.Keys(placed))...)}, nil
}

func (r repository) resetPool(p poolID) (any, error) {
	var count int
	err := r.conn.QueryRowContext(r.ctx, "SELECT COUNT(*) FROM dirty_rank_pools WHERE category_id=? AND cohort=?", p.category, p.cohort).Scan(&count)
	if err != nil {
		return nil, err
	}
	for _, table := range ratingTables {
		if err := r.exec("DELETE FROM "+table+" WHERE category_id=? AND cohort=?", p.category, p.cohort); err != nil {
			return nil, err
		}
	}
	queue, err := r.pendingPools()
	if err != nil {
		return nil, err
	}
	remaining := slices.DeleteFunc(queue, func(key [2]string) bool {
		return key == [2]string{p.category, p.cohort}
	})
	if len(remaining) != len(queue) {
		if err := r.writeRefitQueue(remaining); err != nil {
			return nil, err
		}
	}
	return map[string]int{"reset": count}, r.incrementRevision()
}
