import { categoryEligible, confidenceRevisionFor, pairToken, poolFor, precisionTier, rankPerformers } from "./rank";
import { DEFAULT_THRESHOLDS, expectedDeviationAfterBattle, verdictInformation } from "./rating";
import { confidenceGroups, confidencePresetName, settingsFromConfiguration } from "./settings";
import { normalQuantile } from "./numbers";
import { verdictFor } from "./verdicts";
import type { PoolVerdicts } from "./verdicts";
import type {
  RankCategory,
  RankConfidence,
  RankEntry,
  RankOpponentCandidate,
  RankPairCandidate,
  RankPairResult,
  RankPerformer,
  RankPool,
  RankSettings,
} from "../types";
const ORDER_CONFIDENCE_Z = 0.84,
  MATCHMAKER_FOCUS_LIMIT = 48,
  // Share of the less needy side's weighted gain that a pair also earns: the needier side
  // leads. In simulated 300-performer libraries a quarter ranked better than both in full.
  PARTNER_GAIN_SHARE = 0.25;
type CategorySummary = { key: string; entries: RankEntry[]; confidence?: RankConfidence };
// Library arrays are immutable snapshots. Weak ownership releases replaced populations.
const categorySummaries = new WeakMap<RankPerformer[], Map<string, CategorySummary>>();
function categorySummary(performers: RankPerformer[], category: RankCategory, cohort: string, settings: RankSettings) {
  let summaries = categorySummaries.get(performers);
  if (!summaries) {
    summaries = new Map();
    categorySummaries.set(performers, summaries);
  }
  const scope = category.id + "|" + cohort;
  const key = confidenceRevisionFor(category.id, cohort) + "|" + JSON.stringify([category, settings]);
  let summary = summaries.get(scope);
  if (!summary || summary.key !== key) {
    summary = { key, entries: buildCategoryEntries(performers, category, cohort, settings) };
    summaries.set(scope, summary);
  }
  return summary;
}
export function representativeOpponent(pool: RankPool, opponentDeviation: number, settings: RankSettings) {
  return { rating: pool.rating, deviation: opponentDeviation, matches: 1 };
}
/**
 * Verdicts until `pool` reaches `targetDeviation` against a similar opponent who keeps
 * battling too. `discountUncertainOpponents` suits Gauntlet, where only the target does.
 */
export function estimatedMatchesToConfidence(
  pool: RankPool,
  targetDeviation: number,
  opponent: RankPool | null,
  settings: RankSettings,
  discountUncertainOpponents = true,
) {
  if (pool.matches > 0 && pool.deviation <= targetDeviation) return 0;
  let subject = Object.assign({}, pool);
  let counterpart = Object.assign({}, opponent || representativeOpponent(pool, settings.initialDeviation, settings));
  for (let matches = 1; matches <= 1000; matches += 1) {
    const nextSubjectDeviation = expectedDeviationAfterBattle(
      subject,
      counterpart,
      settings,
      DEFAULT_THRESHOLDS,
      discountUncertainOpponents,
    );
    const nextOpponentDeviation = expectedDeviationAfterBattle(
      counterpart,
      subject,
      settings,
      DEFAULT_THRESHOLDS,
      discountUncertainOpponents,
    );
    subject = Object.assign({}, subject, { deviation: nextSubjectDeviation, matches: subject.matches + 1 });
    counterpart = Object.assign({}, counterpart, {
      deviation: nextOpponentDeviation,
      matches: counterpart.matches + 1,
    });
    if (nextSubjectDeviation <= targetDeviation) return matches;
  }
  return 1000;
}
type RatingPoint = Pick<RankPool, "rating" | "deviation">;
/**
 * The group a performer counts in: the highest one they are not yet clearly below. A
 * performer leaves a group once their rating is ORDER_CONFIDENCE_Z combined deviations below
 * the performer holding its last place, so both ratings' uncertainty must settle first.
 */
function groupIndex(point: RatingPoint, cutoffs: readonly RatingPoint[]) {
  const index = cutoffs.findIndex(
    cutoff =>
      cutoff.rating - point.rating <
      ORDER_CONFIDENCE_Z * Math.sqrt(point.deviation * point.deviation + cutoff.deviation * cutoff.deviation),
  );
  return index === -1 ? cutoffs.length : index;
}
/** The performers holding the last place of the top and next groups, for points in descending rating order. */
function groupCutoffs(points: readonly RatingPoint[], settings: RankSettings) {
  const groups = confidenceGroups(settings);
  return [groups[0].count, groups[1].count].map(count => points[Math.min(count, points.length) - 1]);
}
/** Ratings for `count` unrated performers: each place holds that quantile of a normal around the initial rating. */
function priorRatings(count: number, settings: RankSettings) {
  return Array.from(
    { length: count },
    (_value, place) => settings.initialRating + settings.initialDeviation * normalQuantile(1 - (place + 0.5) / count),
  );
}
/** Group edges of a finished leaderboard: the performers at each group's last place settle at its deviation. */
function settledCutoffs(ratings: readonly number[], settings: RankSettings) {
  const groups = confidenceGroups(settings);
  return groupCutoffs(
    ratings.map(rating => ({ rating, deviation: 0 })),
    settings,
  ).map((cutoff, index) => ({ rating: cutoff.rating, deviation: groups[index].deviation }));
}
/**
 * The deviation at which a performer who ends at `rating` is placed as precisely as their group
 * asks. Near a group's edge that is the deviation that rules them in or out.
 */
function settledDeviation(rating: number, deviation: number, cutoffs: readonly RatingPoint[], settings: RankSettings) {
  const groups = confidenceGroups(settings);
  let settled = deviation;
  while (
    settled > settings.deviationFloor &&
    settled > groups[groupIndex({ rating, deviation: settled }, cutoffs)].deviation
  )
    settled = Math.ceil(settled) - 1;
  return settled;
}
export interface GroupEstimate {
  label: string;
  performers: number;
  deviation: number;
  battles: number;
}
export interface BattleEstimate {
  battles: number;
  performers: number;
  capped: boolean;
  groups: GroupEstimate[];
}
/**
 * Verdicts a fresh category needs until every performer reaches their group's deviation.
 * Ratings are assumed to spread like the prior, so each place holds that quantile of a normal
 * around the initial rating; a performer near a group's edge needs extra verdicts to rule them
 * in or out. Informative, similarly rated opponents refine both participants.
 */
export function freshCategoryBattleEstimate(performerCount: number, settings: unknown): BattleEstimate {
  const effective = settingsFromConfiguration(settings);
  const count = Math.max(0, Math.floor(performerCount));
  const groups = confidenceGroups(effective);
  const members = [Math.min(groups[0].count, count), Math.min(groups[1].count, count), count];
  const estimate: BattleEstimate = {
    battles: 0,
    performers: count,
    capped: false,
    groups: groups.map((group, index) => ({
      label: group.label,
      performers: members[index] - (index ? members[index - 1] : 0),
      deviation: group.deviation,
      battles: 0,
    })),
  };
  if (count < 2) return estimate;
  const initial = { rating: effective.initialRating, deviation: effective.initialDeviation, matches: 0 };
  const ratings = priorRatings(count, effective);
  const cutoffs = settledCutoffs(ratings, effective);
  const matchesTo = new Map<number, number>();
  const participations = [0, 0, 0];
  ratings.forEach((rating, place) => {
    const deviation = settledDeviation(rating, effective.initialDeviation, cutoffs, effective);
    if (!matchesTo.has(deviation))
      matchesTo.set(deviation, estimatedMatchesToConfidence(initial, deviation, initial, effective, false));
    const matches = matchesTo.get(deviation)!;
    if (matches === 1000) estimate.capped = true;
    participations[place < members[0] ? 0 : place < members[1] ? 1 : 2] += matches;
  });
  estimate.groups.forEach((group, index) => {
    group.battles = Math.ceil(participations[index] / 2);
  });
  estimate.battles = Math.ceil((participations[0] + participations[1] + participations[2]) / 2);
  return estimate;
}
export function confidenceProgress(completedBattles: number, remainingBattles: number) {
  const total = completedBattles + remainingBattles;
  return total > 0 ? (completedBattles / total) * 100 : 0;
}
export function categoryEntries(
  performers: RankPerformer[],
  category: RankCategory,
  cohort: string,
  settings: RankSettings,
) {
  return categorySummary(performers, category, cohort, settings).entries;
}
function buildCategoryEntries(
  performers: RankPerformer[],
  category: RankCategory,
  cohort: string,
  settings: RankSettings,
) {
  return performers
    .filter(performer => categoryEligible(performer, category, settings, cohort))
    .map(performer => ({ performer, pool: poolFor(performer, category.id, cohort, settings) }))
    .sort((left, right) => {
      if (right.pool.rating !== left.pool.rating) return right.pool.rating - left.pool.rating;
      if (left.pool.matches !== right.pool.matches) return right.pool.matches - left.pool.matches;
      return String(left.performer.name || "").localeCompare(String(right.performer.name || ""), undefined, {
        numeric: true,
        sensitivity: "base",
      });
    });
}
export function categoryConfidence(
  performers: RankPerformer[],
  category: RankCategory,
  cohort: string,
  settings: RankSettings,
): RankConfidence {
  const cached = categorySummary(performers, category, cohort, settings);
  if (!cached.confidence) cached.confidence = buildCategoryConfidence(cached.entries, settings);
  return cached.confidence;
}
function buildCategoryConfidence(entries: RankEntry[], settings: RankSettings): RankConfidence {
  const activeWeights = new Map<string, number>();
  entries.forEach(entry => {
    activeWeights.set(String(entry.performer.id), 0.02);
  });
  const pools = entries.map(entry => entry.pool);
  type Goal = Pick<RankConfidence, "completedBattles" | "established" | "goalTotal" | "goalUnit" | "remainingBattles">;
  const summary = (goal: Goal): RankConfidence => ({
    activeWeights,
    entries,
    eligible: entries.length,
    goalLabel: confidencePresetName(settings),
    rated: pools.filter(pool => pool.matches > 0).length,
    refined: pools.filter(pool => precisionTier(pool, settings).id !== "provisional").length,
    excellent: pools.filter(pool => precisionTier(pool, settings).id === "excellent").length,
    progress: confidenceProgress(goal.completedBattles, goal.remainingBattles),
    ...goal,
  });
  // A lone performer has no one to battle, so no verdicts are left, as in the settings estimate.
  if (entries.length < 2)
    return summary({
      completedBattles: 0,
      established: 0,
      goalTotal: 0,
      goalUnit: "performers",
      remainingBattles: 0,
    });
  const deviations = pools.map(pool => pool.deviation).sort((left, right) => left - right);
  const opponentDeviation = deviations[Math.floor(deviations.length / 2)] || settings.initialDeviation;
  const completedBattles = Math.floor(pools.reduce((sum, pool) => sum + pool.matches, 0) / 2);
  const groups = confidenceGroups(settings);
  const cutoffs = groupCutoffs(
    entries.map(entry => entry.pool),
    settings,
  );
  // Matchmaking counts a performer in the highest group they could still reach. The estimate,
  // like the settings one, assumes the finished leaderboard: rated performers end near their
  // ratings and the unrated spread like the prior, so most of them only need to leave the top.
  const unrated = priorRatings(pools.filter(pool => !pool.matches).length, settings);
  let unratedPlace = 0;
  const finalRatings = pools.map(pool => (pool.matches ? pool.rating : unrated[unratedPlace++]));
  const finalCutoffs = settledCutoffs(
    finalRatings.slice().sort((left, right) => right - left),
    settings,
  );
  let established = 0;
  let remainingParticipations = 0;
  let maximumIndividualBattles = 0;
  entries.forEach((entry, index) => {
    const pool = entry.pool;
    const target = groups[groupIndex(pool, cutoffs)].deviation;
    if (pool.matches > 0 && pool.deviation <= target) {
      established += 1;
      return;
    }
    const uncertainty = Math.max(1, pool.deviation / target);
    activeWeights.set(String(entry.performer.id), pool.matches > 0 ? Math.min(12, 1 + uncertainty * uncertainty) : 8);
    const requiredBattles = Math.max(
      1,
      estimatedMatchesToConfidence(
        pool,
        settledDeviation(finalRatings[index], pool.deviation, finalCutoffs, settings),
        representativeOpponent(pool, opponentDeviation, settings),
        settings,
        false,
      ),
    );
    remainingParticipations += requiredBattles;
    maximumIndividualBattles = Math.max(maximumIndividualBattles, requiredBattles);
  });
  return summary({
    completedBattles,
    established,
    goalTotal: entries.length,
    goalUnit: "performers",
    remainingBattles: Math.max(Math.ceil(remainingParticipations / 2), maximumIndividualBattles),
  });
}
/** Leaderboard positions (1-based) by performer ID. */
function rankIndex(performers: RankPerformer[], category: RankCategory, cohort: string, settings: RankSettings) {
  const ranks: Record<string, number> = {};
  rankPerformers(performers, category.id, cohort, settings).forEach((performer, index) => {
    ranks[performer.id] = index + 1;
  });
  return ranks;
}
/** A tiny jitter so equally informative pairs do not always come in the same order. */
function jittered(score: number) {
  return score * (0.995 + Math.random() * 0.01);
}
/**
 * The pair whose verdict adds the most expected information toward the performers still
 * above their matchmaking group's RD. Judged pairs compete too: their answer replaces the saved
 * verdict, so they only win when the saved verdict looks like a slip.
 */
export function selectPair(
  performers: RankPerformer[],
  category: RankCategory,
  cohort: string,
  settings: RankSettings,
  verdicts: PoolVerdicts | null,
  excluded: Set<string> = new Set(),
): RankPairResult {
  const confidence = categoryConfidence(performers, category, cohort, settings);
  const eligible = confidence.entries.map(entry => entry.performer);
  if (eligible.length < 2) return { pair: null, eligible: eligible.length, ranks: {} };
  const ranks = rankIndex(eligible, category, cohort, settings);
  const thresholds = verdicts ? verdicts.thresholds : DEFAULT_THRESHOLDS;
  const weight = (entry: RankEntry) => confidence.activeWeights.get(String(entry.performer.id)) || 0;
  const byId = new Map(confidence.entries.map(entry => [String(entry.performer.id), entry]));
  const focus = confidence.entries
    .slice()
    .sort((left, right) => weight(right) - weight(left) || right.pool.deviation - left.pool.deviation)
    .slice(0, MATCHMAKER_FOCUS_LIMIT);
  const evaluated = new Set<string>();
  let best: RankPairCandidate | null = null;
  function consider(leftEntry: RankEntry, rightEntry: RankEntry) {
    if (leftEntry.performer.id === rightEntry.performer.id) return;
    const token = pairToken(leftEntry.performer, rightEntry.performer);
    if (evaluated.has(token) || excluded.has(token)) return;
    evaluated.add(token);
    const saved = verdictFor(verdicts, leftEntry.performer.id, rightEntry.performer.id);
    const information = verdictInformation(leftEntry.pool, rightEntry.pool, settings, thresholds, saved);
    const leftValue = information.leftGain * (0.25 + weight(leftEntry));
    const rightValue = information.rightGain * (0.25 + weight(rightEntry));
    let score = Math.max(leftValue, rightValue) + Math.min(leftValue, rightValue) * PARTNER_GAIN_SHARE;
    // Without rated opponents, still give everyone a first verdict before anyone a second.
    if (leftEntry.pool.matches === 0 && rightEntry.pool.matches === 0) score *= 1.12;
    score = jittered(score);
    if (!best || score > best.score)
      best = { information, left: leftEntry.performer, right: rightEntry.performer, score, saved };
  }
  for (const leftEntry of focus) {
    for (const rightEntry of confidence.entries) consider(leftEntry, rightEntry);
  }
  // A slip between two settled performers can matter as much as a new pair.
  if (verdicts) {
    for (const key of verdicts.byPair.keys()) {
      const [lowId, highId] = key.split(":");
      const low = byId.get(lowId),
        high = byId.get(highId);
      if (low && high) consider(low, high);
    }
  }
  if (!best) return { pair: null, eligible: eligible.length, ranks };
  const chosen: RankPairCandidate = best;
  const swap = Math.random() < 0.5;
  return {
    eligible: eligible.length,
    expectedInformation: chosen.information.leftGain + chosen.information.rightGain,
    goalLabel: confidence.goalLabel,
    pair: swap ? [chosen.right, chosen.left] : [chosen.left, chosen.right],
    ranks,
    saved: chosen.saved ? (swap ? { ...chosen.saved, score: -chosen.saved.score } : chosen.saved) : null,
  };
}
/**
 * Orient the next pair so a performer who stays from the previous battle keeps their
 * side. The saved verdict, scored from the left, follows the swap.
 */
export function keepSides(previous: RankPerformer[] | null | undefined, next: RankPairResult): RankPairResult {
  if (!previous || previous.length !== 2 || !next.pair) return next;
  const [left, right] = next.pair.map(performer => String(performer.id));
  const [wasLeft, wasRight] = previous.map(performer => String(performer.id));
  if (left === wasLeft || right === wasRight || (right !== wasLeft && left !== wasRight)) return next;
  return Object.assign({}, next, {
    pair: [next.pair[1], next.pair[0]],
    saved: next.saved ? { score: -next.saved.score, confirmations: next.saved.confirmations } : next.saved,
  });
}
/**
 * The opponent whose verdict tells the most about the target performer's rating. Only the
 * target keeps battling, so an uncertain opponent counts for less.
 */
export function selectGauntletPair(
  performers: RankPerformer[],
  target: RankPerformer,
  category: RankCategory,
  cohort: string,
  settings: RankSettings,
  verdicts: PoolVerdicts | null,
  excluded: Set<string> = new Set(),
): RankPairResult {
  const eligible = performers.filter(performer => categoryEligible(performer, category, settings, cohort));
  const targetEntry = eligible.find(performer => String(performer.id) === String(target.id));
  const ranks = rankIndex(eligible, category, cohort, settings);
  if (!targetEntry || eligible.length < 2) return { pair: null, eligible: eligible.length, ranks };
  const thresholds = verdicts ? verdicts.thresholds : DEFAULT_THRESHOLDS;
  const targetPool = poolFor(targetEntry, category.id, cohort, settings);
  let best: RankOpponentCandidate | null = null;
  for (const opponent of eligible) {
    if (String(opponent.id) === String(targetEntry.id) || excluded.has(pairToken(targetEntry, opponent))) continue;
    const opponentPool = poolFor(opponent, category.id, cohort, settings);
    const saved = verdictFor(verdicts, targetEntry.id, opponent.id);
    const information = verdictInformation(targetPool, opponentPool, settings, thresholds, saved, true);
    const score = jittered(information.leftGain + information.rightGain * 0.08);
    if (!best || score > best.score) best = { information, opponent, score, saved };
  }
  const chosen = best as RankOpponentCandidate | null;
  return {
    eligible: eligible.length,
    expectedInformation: chosen ? chosen.information.leftGain : 0,
    goalLabel: "Target performer",
    pair: chosen ? [targetEntry, chosen.opponent] : null,
    ranks,
    saved: chosen ? chosen.saved : null,
  };
}
