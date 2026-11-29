import { Field } from "../Primitives";
import { LEADERBOARD_TOP_OPTIONS } from "../../constants";
import {
  leaderboardPerformerCount,
  leaderboardPerformerCountError,
  leaderboardTopCount,
} from "../../domain/navigation";
import {
  CONFIDENCE_GROUP_KEYS,
  CONFIDENCE_PRESETS,
  OVERALL_SCORE_PARAMETERS,
  OVERALL_SCORE_STRATEGIES,
  confidenceGroupError,
  confidencePresetFor,
  overallScoreParameterError,
  overallScoreStrategy,
} from "../../domain/settings";
import type { ConfidenceGroupKey } from "../../domain/settings";
import { React, ui } from "../../runtime";
import type * as R from "react";
import { limits } from "@generated/dirtyRank.settings";
import { leaderboardPerformerCountMaximum } from "../../domain/navigation";
import type { RankSettingsDraft, RankSettingsSectionProps } from "../../types";
function presentationToggles(
  definitions: Array<[keyof RankSettingsDraft, R.ReactNode]>,
  draft: RankSettingsDraft,
  changed: (update: Partial<RankSettingsDraft>) => void,
) {
  return definitions.map(definition => {
    const key = definition[0];
    return (
      <ui.SettingsToggle
        key={key}
        checked={draft[key as keyof RankSettingsDraft] as boolean}
        label={definition[1]}
        onChange={(value: boolean) => {
          const update: Partial<RankSettingsDraft> = {};
          Object.assign(update, { [key]: value });
          changed(update);
        }}
      />
    );
  });
}
export function BattleSettings(props: RankSettingsSectionProps) {
  const draft = props.draft;
  const changed = props.changed!;
  return (
    <React.Fragment>
      <ui.SettingsSection
        title="Battle screen"
        description="Control what is revealed on performer cards. These choices do not change the ratings."
      >
        <div className="dirty-rank-settings-row">
          {presentationToggles(
            [
              ["showBattlesInMenu", "Show Battles in the Stash header"],
              ["showRatingsBeforeVote", "Show ratings and ranks before voting"],
              ["hidePerformerImages", "Hide performer images in battles"],
              ["hideBattleStandings", "Hide standings during battles"],
              [
                "autoPlayTopScenes",
                <span title="Automatic previews play each performer's highest-rated full scene, muted, from a random point between 30% and 70%. Photos remain clickable for voting unless hidden above.">
                  Automatically play top scenes
                </span>,
              ],
              ["includePerformersWithoutImages", "Include performers without profile images"],
            ],
            draft,
            changed,
          )}
        </div>
      </ui.SettingsSection>
      <MatchmakingSettings {...props} />
    </React.Fragment>
  );
}
const GROUP_ROWS: Array<{
  name: string;
  count: "groupTopCount" | "groupNextCount" | null;
  deviation: "groupTopDeviation" | "groupNextDeviation" | "groupRestDeviation";
  countHelp?: string;
}> = [
  { name: "Top group", count: "groupTopCount", deviation: "groupTopDeviation" },
  { name: "Next group", count: "groupNextCount", deviation: "groupNextDeviation", countHelp: "Counts the top group." },
  { name: "Everyone else", count: null, deviation: "groupRestDeviation" },
];
function verdictCount(battles: number, capped: boolean) {
  return (capped ? "≥" : "≈") + battles.toLocaleString() + " verdicts";
}
/** Group sizes and deviations, a preset that fills them, and the verdicts each group needs. */
function MatchmakingSettings(props: RankSettingsSectionProps) {
  const draft = props.draft;
  const changed = props.changed!;
  const estimate = props.presetEstimate;
  const preset = confidencePresetFor(draft);
  const invalid = confidenceGroupError(draft);
  const pending = props.estimateError ? "Verdict estimate unavailable" : "Loading verdict estimate…";
  const numberInput = (key: ConfidenceGroupKey, label: string, help?: string) => {
    const id = "dirty-rank-" + key;
    return (
      <Field id={id} label={label} help={help} error={invalid && invalid.key === key ? invalid.message : ""}>
        <input
          className="form-control"
          id={id}
          max={limits[key].max}
          min={limits[key].min}
          onChange={event => {
            changed({ [key]: event.target.value });
          }}
          step={limits[key].step}
          type="number"
          value={draft[key]}
        />
      </Field>
    );
  };
  return (
    <ui.SettingsSection
      title="Matchmaking"
      description="Battles bring each group of performers to its rating deviation (RD): a lower RD needs more verdicts. A performer counts in the highest group their rating could still reach, so performers near a group's edge get the verdicts that rule them in or out. The initial deviation only places a group. Each battle is the pair whose verdict adds the most information toward these targets."
    >
      <div className="dirty-rank-settings-grid dirty-rank-settings-grid-compact">
        <Field id="dirty-rank-confidence-preset" label="Preset">
          <select
            className="form-control"
            id="dirty-rank-confidence-preset"
            onChange={event => {
              const chosen = CONFIDENCE_PRESETS.find(item => item.id === event.target.value);
              if (!chosen) return;
              const update: Partial<RankSettingsDraft> = {};
              CONFIDENCE_GROUP_KEYS.forEach(key => Object.assign(update, { [key]: chosen[key] }));
              changed(update);
            }}
            value={preset ? preset.id : "custom"}
          >
            {CONFIDENCE_PRESETS.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
        </Field>
      </div>
      <div className="dirty-rank-confidence-groups">
        {GROUP_ROWS.map((row, index) => {
          const group = estimate ? estimate.groups[index] : null;
          return (
            <div className="dirty-rank-confidence-group" key={row.deviation}>
              <div className="dirty-rank-confidence-group-name">
                <strong>{row.name}</strong>
                <span>
                  {group
                    ? group.performers.toLocaleString() +
                      " performers · " +
                      verdictCount(group.battles, Boolean(estimate && estimate.capped))
                    : pending}
                </span>
              </div>
              {row.count ? (
                numberInput(row.count, "Performers", row.countHelp)
              ) : (
                <p className="dirty-rank-confidence-group-rest">Everyone outside the next group.</p>
              )}
              {numberInput(row.deviation, "RD")}
            </div>
          );
        })}
      </div>
      <p
        className="dirty-rank-confidence-total"
        role="status"
        aria-live="polite"
        title="Fresh category for the gender box selected under Categories, with ratings spread like the initial deviation. Assumes informative close matchups; each verdict updates two performers. Actual totals depend on your verdicts."
      >
        {estimate
          ? verdictCount(estimate.battles, estimate.capped) +
            " to rank 1 category for " +
            estimate.performers.toLocaleString() +
            " performers"
          : pending}
      </p>
    </ui.SettingsSection>
  );
}
export function LeaderboardSettings(props: RankSettingsSectionProps) {
  const draft = props.draft;
  const changed = props.changed!;
  return (
    <ui.SettingsSection
      title="Leaderboard layout"
      description="Choose the featured layout and standings view for every leaderboard."
    >
      <div className="dirty-rank-settings-grid dirty-rank-leaderboard-settings">
        <Field id="dirty-rank-leaderboard-top-count" label="Featured performers">
          <select
            className="form-control"
            id="dirty-rank-leaderboard-top-count"
            onChange={event => {
              const topCount = leaderboardTopCount(event.target.value);
              changed({
                leaderboardTopCount: topCount,
                leaderboardPerformerCount: leaderboardPerformerCount(draft.leaderboardPerformerCount, topCount),
              });
            }}
            value={draft.leaderboardTopCount}
          >
            {LEADERBOARD_TOP_OPTIONS.map(option => {
              return (
                <option key={option.count} value={option.count}>
                  {option.name}
                </option>
              );
            })}
          </select>
        </Field>
        <Field
          id="dirty-rank-leaderboard-performer-count"
          label="Performers per page"
          help={
            "Includes the featured performers. Use a multiple of " +
            draft.leaderboardTopCount +
            "; changing the layout rounds the count up to a valid multiple."
          }
          error={leaderboardPerformerCountError(draft)}
        >
          <input
            className="form-control"
            id="dirty-rank-leaderboard-performer-count"
            type="number"
            min={Number(draft.leaderboardTopCount) * 2}
            max={leaderboardPerformerCountMaximum(Number(draft.leaderboardTopCount))}
            step={draft.leaderboardTopCount}
            value={draft.leaderboardPerformerCount}
            onChange={event => {
              changed({ leaderboardPerformerCount: event.target.value });
            }}
          />
        </Field>
        <Field id="dirty-rank-leaderboard-view" label="Standings view">
          <select
            className="form-control"
            id="dirty-rank-leaderboard-view"
            onChange={event => {
              changed({ leaderboardView: event.target.value });
            }}
            value={draft.leaderboardView}
          >
            <option value="gallery">Gallery</option>
            <option value="table">Table</option>
          </select>
        </Field>
      </div>
      <div className="dirty-rank-settings-row">
        {presentationToggles([["showLeaderboardsInMenu", "Show Leaderboards in the Stash header"]], draft, changed)}
      </div>
    </ui.SettingsSection>
  );
}
export function OverallScoringSettings(props: RankSettingsSectionProps) {
  const draft = props.draft;
  const changed = props.changed!;
  return (
    <ui.SettingsSection
      title="Overall score"
      description="How the weighted categories above combine into the Overall leaderboard and Stash's Overall score performer sort. Switching recalculates immediately; category ratings and battle history are kept."
    >
      <div className="dirty-rank-settings-grid">
        <Field
          id="dirty-rank-overall-strategy"
          label="Scoring strategy"
          help={overallScoreStrategy(draft.overallScoreStrategy).description}
        >
          <select
            className="form-control"
            id="dirty-rank-overall-strategy"
            value={draft.overallScoreStrategy}
            onChange={event => {
              changed({ overallScoreStrategy: event.target.value });
            }}
          >
            {OVERALL_SCORE_STRATEGIES.map(strategy => {
              return (
                <option key={strategy.id} value={strategy.id}>
                  {strategy.name}
                </option>
              );
            })}
          </select>
        </Field>
        {OVERALL_SCORE_PARAMETERS.filter(definition => definition.strategy === draft.overallScoreStrategy).map(
          definition => {
            const id = "dirty-rank-" + definition.key;
            return (
              <Field
                key={definition.key}
                id={id}
                label={definition.label}
                help={definition.help}
                error={overallScoreParameterError(draft[definition.key as keyof RankSettingsDraft], definition)}
              >
                <input
                  className="form-control"
                  id={id}
                  type="number"
                  min={definition.min}
                  max={definition.max}
                  step={definition.step}
                  value={draft[definition.key as keyof RankSettingsDraft] as number | string}
                  onChange={event => {
                    const update: Partial<RankSettingsDraft> = {};
                    Object.assign(update, { [definition.key]: event.target.value });
                    changed(update);
                  }}
                />
              </Field>
            );
          },
        )}
      </div>
    </ui.SettingsSection>
  );
}
