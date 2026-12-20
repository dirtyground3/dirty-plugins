package rank

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"unicode/utf8"
)

type choice struct {
	pool                       poolID
	id, left, right, low, high string
}

func parseChoice(args map[string]any, settings settings, recording bool) (choice, error) {
	c := choice{id: cleanText(args["verdictId"]), left: cleanText(args["leftId"]), right: cleanText(args["rightId"])}
	if c.left == "" || c.right == "" || c.left == c.right {
		return c, errors.New("A verdict requires two different performers")
	}
	c.low, c.high = min(c.left, c.right), max(c.left, c.right)
	if c.id == "" || utf8.RuneCountInString(c.id) > 160 {
		return c, errors.New("A verdict requires a valid idempotency ID")
	}
	var err error
	c.pool, err = settings.pool(args, recording, true)
	return c, err
}

func wholeNumber(value any) (int64, bool) {
	number, valid := value.(json.Number)
	if !valid {
		return 0, false
	}
	integer, err := number.Int64()
	return integer, err == nil
}

func level(value any) (int64, error) {
	if value == nil {
		return 0, nil
	}
	if number, ok := wholeNumber(value); ok && number >= 1 && number <= int64(len(constants.LevelOffsets)) {
		return number, nil
	}
	return 0, fmt.Errorf("A performer's level must be a whole number from 1 to %d", len(constants.LevelOffsets))
}

func (r repository) record(args map[string]any, settings settings) (any, error) {
	c, err := parseChoice(args, settings, true)
	if err != nil {
		return nil, err
	}
	score, valid := wholeNumber(args["score"])
	if !valid || score < -verdictLimit || score > verdictLimit {
		return nil, fmt.Errorf("A verdict score must be a whole number from -%d to %d", verdictLimit, verdictLimit)
	}
	lowLevel, err := level(args["leftLevel"])
	if err != nil {
		return nil, err
	}
	highLevel, err := level(args["rightLevel"])
	if err != nil {
		return nil, err
	}
	if c.left != c.low {
		score = -score
		lowLevel, highLevel = highLevel, lowLevel
	}
	var duplicate bool
	err = r.conn.QueryRowContext(r.ctx, "SELECT EXISTS(SELECT 1 FROM dirty_rank_verdict_log WHERE verdict_id=?)", c.id).Scan(&duplicate)
	if err != nil {
		return nil, err
	}
	if duplicate {
		result, err := r.choiceResult(c, settings.fitSettings, false)
		if err == nil {
			result["duplicate"] = true
		}
		return result, err
	}

	p := c.pool
	var previousScore, previousConfirmations sql.NullInt64
	var previousUpdated sql.NullString
	err = r.conn.QueryRowContext(r.ctx, `SELECT score,confirmations,updated_at FROM dirty_rank_verdicts
		WHERE category_id=? AND cohort=? AND low_id=? AND high_id=?`, p.category, p.cohort, c.low, c.high).
		Scan(&previousScore, &previousConfirmations, &previousUpdated)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	stamp := timestamp()
	same := previousScore.Valid && previousScore.Int64 == score
	confirmations, updatedAt := int64(0), stamp
	if same {
		confirmations, updatedAt = previousConfirmations.Int64+1, previousUpdated.String
	}
	err = r.exec(`INSERT INTO dirty_rank_verdicts(category_id,cohort,low_id,high_id,score,confirmations,created_at,updated_at)
		VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(category_id,cohort,low_id,high_id) DO UPDATE SET
		score=excluded.score,confirmations=excluded.confirmations,updated_at=excluded.updated_at`,
		p.category, p.cohort, c.low, c.high, score, confirmations, stamp, updatedAt)
	if err != nil {
		return nil, err
	}
	err = r.exec(`INSERT INTO dirty_rank_verdict_log(verdict_id,category_id,cohort,low_id,high_id,score,
		previous_score,previous_confirmations,previous_updated_at,created_at,low_level,high_level)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, c.id, p.category, p.cohort, c.low, c.high, score,
		previousScore, previousConfirmations, previousUpdated, stamp, lowLevel, highLevel)
	if err != nil {
		return nil, err
	}
	result, err := r.choiceResult(c, settings.fitSettings, !same || lowLevel != 0 || highLevel != 0)
	if err == nil {
		result["duplicate"], result["categoryId"], result["cohort"] = false, p.category, p.cohort
	}
	return result, err
}

func (r repository) undo(args map[string]any, settings settings) (any, error) {
	c, err := parseChoice(args, settings, false)
	if err != nil {
		return nil, err
	}
	p := c.pool
	var stored poolID
	var low, high string
	var sequence, score int64
	var previousScore, previousConfirmations, lowLevel, highLevel sql.NullInt64
	var previousUpdated sql.NullString
	err = r.conn.QueryRowContext(r.ctx, `SELECT sequence,category_id,cohort,low_id,high_id,score,
		previous_score,previous_confirmations,previous_updated_at,low_level,high_level
		FROM dirty_rank_verdict_log WHERE verdict_id=? AND undone_at IS NULL`, c.id).
		Scan(&sequence, &stored.category, &stored.cohort, &low, &high, &score,
			&previousScore, &previousConfirmations, &previousUpdated, &lowLevel, &highLevel)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("Verdict %s is not available to undo", c.id)
	}
	if err != nil {
		return nil, err
	}
	if low != c.low || high != c.high {
		return nil, errors.New("The stored undo performers do not match this verdict")
	}
	if stored != p {
		return nil, errors.New("The stored undo pool does not match this verdict")
	}
	var latest int64
	err = r.conn.QueryRowContext(r.ctx, `SELECT sequence FROM dirty_rank_verdict_log
		WHERE category_id=? AND cohort=? AND low_id=? AND high_id=? AND undone_at IS NULL
		ORDER BY sequence DESC LIMIT 1`, p.category, p.cohort, c.low, c.high).Scan(&latest)
	if err != nil {
		return nil, err
	}
	if latest != sequence {
		return nil, errors.New("A later verdict on this pair must be undone first")
	}
	if previousScore.Valid {
		err = r.exec(`UPDATE dirty_rank_verdicts SET score=?,confirmations=?,updated_at=?
			WHERE category_id=? AND cohort=? AND low_id=? AND high_id=?`,
			previousScore, previousConfirmations, previousUpdated, p.category, p.cohort, c.low, c.high)
	} else {
		err = r.exec("DELETE FROM dirty_rank_verdicts WHERE category_id=? AND cohort=? AND low_id=? AND high_id=?", p.category, p.cohort, c.low, c.high)
	}
	if err != nil {
		return nil, err
	}
	if err := r.exec("UPDATE dirty_rank_verdict_log SET undone_at=? WHERE sequence=?", timestamp(), sequence); err != nil {
		return nil, err
	}
	ratingsMove := !previousScore.Valid || previousScore.Int64 != score || lowLevel.Int64 != 0 || highLevel.Int64 != 0
	result, err := r.choiceResult(c, settings.fitSettings, ratingsMove)
	if err == nil {
		result["undone"] = true
	}
	return result, err
}

func (r repository) choiceResult(c choice, settings fitSettings, ratingsMove bool) (map[string]any, error) {
	var changed map[string]bool
	if ratingsMove {
		var err error
		changed, err = r.refit(c.pool, settings)
		if err != nil {
			return nil, err
		}
		changed[c.left], changed[c.right] = true, true
		if err := r.incrementRevision(); err != nil {
			return nil, err
		}
	}
	revision, err := r.revision()
	if err != nil {
		return nil, err
	}
	states := map[string]*performerState{}
	side := func(id string) (map[string]any, error) {
		state, err := r.state(id, revision)
		if err != nil {
			return nil, err
		}
		states[id] = state
		var pool any
		if score, ok := state.Pools[c.pool.key()]; ok {
			pool = score
		}
		return map[string]any{"id": id, "pool": pool, "state": state}, nil
	}
	left, err := side(c.left)
	if err != nil {
		return nil, err
	}
	right, err := side(c.right)
	if err != nil {
		return nil, err
	}
	updated := make([]changedPerformer, 0, len(changed))
	for _, id := range slices.Sorted(maps.Keys(changed)) {
		state := states[id]
		if state == nil {
			state, err = r.state(id, revision)
			if err != nil {
				return nil, err
			}
		}
		updated = append(updated, changedPerformer{id, state})
	}
	thresholds, err := r.thresholds(c.pool)
	if err != nil {
		return nil, err
	}
	var score *int
	var confirmations int
	p := c.pool
	err = r.conn.QueryRowContext(r.ctx, `SELECT score,confirmations FROM dirty_rank_verdicts
		WHERE category_id=? AND cohort=? AND low_id=? AND high_id=?`, p.category, p.cohort, c.low, c.high).
		Scan(&score, &confirmations)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return map[string]any{"verdictId": c.id, "left": left, "right": right, "changed": updated,
		"thresholds": thresholds, "verdict": []any{c.low, c.high, score, confirmations}}, err
}
