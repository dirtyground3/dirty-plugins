"use strict";
const assert = require("node:assert/strict");
const { requireSource, runSource } = require("./plugin_paths");
const a = requireSource("DirtyTasks", "src/encoding/domain/rules.ts");
const files = requireSource("DirtyTasks", "src/encoding/domain/profileFile.ts");
const rule = a.newRule();
const check = profile => a.validation({ rules: [], profiles: [profile] });
assert.equal(rule.enabled, false);
assert.equal(rule.mode, undefined);
assert.equal(a.validation(a.normalize({ rules: [rule] })), "", "settings start with profiles that a new rule can use");
rule.enabled = true;
assert.equal(a.validation(a.normalize({ rules: [rule] })), "", "an empty filter takes every scene");
assert.equal(a.filterSummary(rule.condition), "All scenes");
assert.match(a.validation({ rules: [{ ...rule, profile: "gone" }], profiles: [] }), /Choose a profile/);
assert.equal(a.normalize({ profiles: [] }).profiles.length, 0, "deleted profiles stay deleted");
const fresh = a.normalize({});
assert.equal(a.validation(fresh), "");
assert.deepEqual(
  Array.from(fresh.rules, item => [
    item.name,
    item.enabled,
    a.filterSummary(item.condition),
    a.findProfile(item.profile, fresh.profiles).name,
  ]),
  [
    ["Re-encode high-bitrate", false, "Bitrate > 20 Mbps", "Smaller files"],
    ["Find and repair damaged videos", false, "All scenes", "Repair"],
  ],
);
assert.equal(a.findProfile(fresh.rules[1].profile, fresh.profiles).check, "quick", "repairs check the keyframes only");
for (const [index, item] of fresh.rules.entries()) {
  // The saved query and the scene filter must select the same scenes.
  const { query, ...condition } = item.condition;
  assert.equal(a.filterSummary(condition), a.filterSummary(item.condition), "rule " + index);
}
assert.equal(a.normalize({ rules: [], profiles: fresh.profiles }).rules.length, 0, "deleted rules stay deleted");
assert.equal(
  a.newRule([{ ...a.newProfile(), id: "only" }]).profile,
  "only",
  "without the usual one, the first profile",
);
assert.equal(a.newRule([]).profile, "", "without profiles, the rule asks for one");
const profile = a.newProfile();
assert.equal(profile.format, "allow", "older containers such as WMV can become MP4");
assert.equal(profile.quality, "balanced", "new profiles use a quality preset instead of a raw bitrate");
assert.match(check({ ...profile, name: " " }), /Name each profile/);
profile.mbps = "bad";
assert.equal(check(profile), "", "presets ignore the hidden custom bitrate");
profile.quality = "custom";
assert.match(check(profile), /bitrate/);
profile.mbps = 4;
delete profile.quality;
assert.equal(check(profile), "", "profiles without a quality use their custom bitrate");
{
  // Only what changes the encoded files or the scene choice invalidates a preview.
  const own = a.newProfile(undefined, "Mine");
  const value = a.normalize({ profiles: [own, ...a.DEFAULT_PROFILES], rules: [{ ...rule, profile: own.id }] });
  const plan = changes => a.planKey({ ...value, ...changes });
  assert.equal(plan({ profiles: [{ ...own, name: "Renamed" }] }), a.planKey(value));
  assert.equal(plan({ rules: [{ ...value.rules[0], maxFiles: 1 }] }), a.planKey(value));
  assert.notEqual(plan({ profiles: [{ ...own, codec: "h264" }] }), a.planKey(value));
  assert.notEqual(plan({ rules: [{ ...value.rules[0], profile: "profile-smaller" }] }), a.planKey(value));
}
{
  const own = {
    ...a.newProfile(undefined, "4K: H.265 / slow"),
    codec: "hevc",
    quality: "visual",
    vmaf: 97,
    speed: "slow",
    fps: 30,
    bits: 10,
    encoder: "cpu",
    options: "-bf 4",
    filters: "hflip",
  };
  const { id, ...exported } = own;
  const { id: importedId, ...imported } = files.readProfile(files.profileText(own));
  const sorted = value => JSON.stringify(Object.entries(value).sort());
  assert.equal(sorted(imported), sorted(exported), "an exported profile imports unchanged");
  assert.notEqual(importedId, id, "importing never replaces a profile");
  assert.equal(files.profileFileName(own), "4K-H-265-slow.encoding-profile.json");
  const file = changes => JSON.stringify({ ...JSON.parse(files.profileText(own)), ...changes });
  assert.equal(files.readProfile(file({ audio: "keep", surprise: 1 })).surprise, undefined);
  for (const text of ["", "null", "[]", "{}", file({ name: 7 })])
    assert.throws(() => files.readProfile(text), /not a DirtyTasks encoding profile/);
  for (const changes of [{ codec: "av1" }, { encoder: "other" }, { format: "zip" }])
    assert.throws(() => files.readProfile(file(changes)), /does not support/);
  assert.throws(() => files.readProfile(file({ vmaf: 12 })), /visual quality target/);
  assert.throws(() => files.readProfile(file({ speed: "warp" })), /encoding speed/);
  assert.throws(() => files.readProfile(file({ options: "-x265-params csv=C:/x.csv" })), /not available here/);
  assert.throws(() => files.readProfile(file({ filters: 7 })), /extra options/);
  const { bits: _bits, ...older } = JSON.parse(files.profileText(own));
  assert.equal(files.readProfile(JSON.stringify(older)).bits, undefined, "a missing choice stays the default");
}
assert.equal(a.targetMbps({ quality: "balanced", codec: "h264" }, 1920, 1080), 5);
assert.equal(a.targetMbps({ quality: "balanced", codec: "hevc" }, 3840, 2160), 8.49);
assert.equal(a.targetMbps({ quality: "small", codec: "hevc" }, 854, 480), 0.53);
assert.equal(a.targetMbps({ quality: "custom", mbps: "2.5", codec: "h264" }, 3840, 2160), 2.5);
assert.equal(
  a.targetMbps({ quality: "balanced", codec: "h264" }, 1920, 1080, 60),
  7.07,
  "matches the backend's frame-rate factor",
);
assert.equal(a.targetMbps({ quality: "source", codec: "hevc" }, 1920, 1080, 30, 7500000), 7.5);
assert.equal(
  a.actionSummary({ action: "reencode", codec: "hevc", quality: "source" }),
  "Reencode · H.265 · same bitrate",
);
const rulesApi = a;
assert.equal(rulesApi.timeLeft(45), "less than a minute left");
assert.equal(rulesApi.timeLeft(25 * 60 + 10), "about 25 min left");
assert.equal(rulesApi.timeLeft(3 * 3600 + 5 * 60), "about 3 h 5 min left");
assert.equal(rulesApi.timeLeft(2 * 3600), "about 2 h left");
assert.equal(rulesApi.duration(80 * 3600), "about 3 days");
const hd = { size: 100e6, duration: 100, width: 1920, height: 1080, bit_rate: 50e6, frame_rate: 30 };
const balanced = { action: "reencode", codec: "h264", quality: "balanced" };
assert.equal(
  Math.round(rulesApi.fileSaving(balanced, hd)),
  34618000,
  "5 Mbps video + typical audio, with the planner's 2% margin",
);
assert.equal(rulesApi.fileSaving(balanced, Object.assign({}, hd, { bit_rate: 4e6 })), 0, "already below target");
assert.equal(
  rulesApi.fileSaving({ action: "resize", width: 1920, height: 1080, codec: "h264", quality: "balanced" }, hd),
  0,
  "already within the resolution",
);
assert(
  rulesApi.fileSaving({ action: "resize", width: 1280, height: 720, codec: "h264", quality: "balanced" }, hd) >
    34618000,
);
assert.equal(
  rulesApi.fileSaving({ action: "reencode", codec: "hevc", quality: "source" }, hd),
  0,
  "conversions are not counted as savings",
);
assert.match(check({ ...a.newProfile(), action: "delete" }), /choose an action/);
const legacyAudio = { action: "audio" };
const reencode = { ...a.newProfile(), action: "reencode" };
const audio = { ...reencode, audio: "only", quality: "custom", mbps: "bad" };
assert.deepEqual(
  a.normalize({ profiles: [{ ...reencode, audio: "aac" }] }),
  a.normalize({ profiles: [reencode] }),
  "explicit AAC and the default have the same stored form",
);
assert.equal(a.normalize({ profiles: [{ ...reencode, audio: "keep" }] }).profiles[0].audio, "keep");
assert.equal(
  JSON.stringify(a.normalize({ rules: [{ ...a.newRule(), condition: { all: true } }] }).rules[0].condition),
  JSON.stringify({}),
  "All scenes became an empty filter",
);
assert.equal(check(audio), "", "converting only audio copies the video, so video settings are hidden");
assert.equal(a.actionSummary(audio), "Audio for browsers · video copied");
assert.equal(a.actionSummary({ ...audio, level: true }), "Audio for browsers · volume leveled · video copied");
assert.equal(a.actionSummary(legacyAudio), "Audio for browsers · video copied", "stored runs keep their label");
assert.equal(rulesApi.fileSaving(audio, hd), 0, "audio conversions are not counted as savings");
const repair = a.normalize({
  profiles: [
    {
      ...reencode,
      action: "repair",
      quality: "visual",
      audio: "keep",
      fps: 30,
      bits: 8,
      level: true,
      options: "-bf 0",
    },
  ],
}).profiles[0];
assert.equal(repair.quality, "balanced");
for (const key of ["audio", "fps", "bits", "level", "options"])
  assert(!(key in repair), key + " has no use in a repair");
assert.equal(check(repair), "");
assert.equal(a.actionSummary(repair), "Repair · all checks, every frame · adds a repaired copy");
assert(!("check" in repair) && !("direct" in repair));
const quick = a.normalize({ profiles: [{ ...repair, check: "quick", direct: true }] }).profiles[0];
assert.equal(a.actionSummary(quick), "Repair · all checks · adds a repaired copy");
const some = checks => a.normalize({ profiles: [{ ...quick, skipChecks: checks }] }).profiles[0];
assert.equal(JSON.stringify(some(["picture", "other", "audio"]).skipChecks), '["audio","picture"]');
assert.equal(a.actionSummary(some(["picture", "audio"])), "Repair · 3 cheap checks · adds a repaired copy");
assert.equal(a.actionSummary(some(["sound", "jumps"])), "Repair · 3 of 5 checks · adds a repaired copy");
for (const none of [[], "sound", ["other"]]) assert(!("skipChecks" in some(none)));
assert.match(check(some(["sound", "jumps", "ending", "audio", "picture"])), /at least one check/);
const video = a.normalize({ profiles: [{ ...some(["sound"]), action: "reencode" }] }).profiles[0];
assert(!("check" in video) && !("direct" in video) && !("skipChecks" in video));
assert.equal(rulesApi.fileSaving(repair, hd), 0);
// The list shows the bitrate that the filter used, which includes the sound, next to the expected one.
const planned = {
  rule: { quality: "balanced", codec: "hevc" },
  crf: 24,
  mbps: 11.99,
  identity: { size: 4883040209 },
  media: { bitrate: 19780167, duration: 1858.890998 },
};
assert.equal(rulesApi.fileMbps(planned).toFixed(2), "21.01");
assert.equal(rulesApi.bitrateChange(planned), "21 → ~12 Mbps");
assert.equal(
  rulesApi.bitrateChange({ ...planned, crf: undefined, mbps: 0.53, rule: { quality: "custom" } }),
  "21 → 0.53 Mbps",
);
assert.equal(rulesApi.bitrateChange({ ...planned, convert: true, mbps: 4.2 }), "4.2 Mbps (original bitrate)");
assert.equal(rulesApi.bitrateChange({ ...planned, media: undefined }), "~12 Mbps", "an unknown bitrate is left out");
assert.equal(rulesApi.repairSummary({ status: "ready" }), "Not checked yet");
assert.equal(rulesApi.repairSummary({ status: "completed" }), "Copied into a clean file");
assert.equal(rulesApi.repairSummary({ status: "unchanged" }), "Nothing to repair");
assert.equal(rulesApi.repairSummary({ status: "completed", remade: "audio" }), "Audio re-encoded");
assert.match(check({ ...audio, audio: "loud" }), /audio/);
assert.equal(check({ ...audio, level: true }), "");
assert.match(check({ ...audio, level: "yes" }), /Level volume/);
assert.equal(a.normalize({ profiles: [{ ...reencode, level: true }] }).profiles[0].level, true);
for (const dropped of [{ level: false }, { level: true, audio: "keep" }])
  assert(!("level" in a.normalize({ profiles: [{ ...reencode, ...dropped }] }).profiles[0]));
assert.match(check({ ...a.newProfile(), audio: "keep" }), /audio/, "only Reencode has an audio choice");
assert.equal(
  a.normalize({ profiles: [{ ...a.newProfile(), action: "resize", audio: "keep" }] }).profiles[0].audio,
  undefined,
  "switching to Resize drops the audio choice",
);
assert.equal(
  a.actionSummary({ action: "reencode", codec: "h264", quality: "custom", mbps: 3, audio: "keep" }),
  "Reencode · H.264 · 3 Mbps · audio kept",
);
assert.equal(
  JSON.stringify(rulesApi.outputSize(1080, 1920, { action: "resize", width: 1280, height: 720 })),
  "[720,1280]",
  "portrait keeps orientation",
);
const sampled = rulesApi.estimate(balanced, {
  count: 10,
  filesize: 1e9,
  scenes: [{ files: [hd, Object.assign({}, hd, { bit_rate: 3e6 })] }],
});
assert.equal(Math.round(sampled.saved), 173090000, "sample savings scale to the filter's total size");
assert.equal(sampled.targetMbps, 5, "averages only files that would shrink");
assert.equal(Math.round(sampled.sourceMbps * 1000), 49872, "video bitrate excludes the typical audio track");
assert.equal(
  rulesApi.fileBitrates({ action: "resize", width: 1280, height: 720, codec: "h264", quality: "custom", mbps: 20 }, hd)
    .target,
  20,
);
assert.equal(
  rulesApi.fileBitrates({ action: "resize", width: 1280, height: 720, codec: "h264", quality: "custom", mbps: 60 }, hd),
  null,
  "never above the original",
);
assert.equal(sampled.exact, false);
// Stash's total size leaves out a scene's other files, while every file counts in the saving.
const versions = rulesApi.estimate(balanced, { count: 1, filesize: Number(hd.size), scenes: [{ files: [hd, hd] }] });
assert.equal(versions.total, 2 * Number(hd.size));
assert(versions.saved > 0 && versions.saved < versions.total, "a rule never saves more than its files hold");
assert.equal(
  JSON.stringify(rulesApi.qualities("resize").map(item => item[0])),
  JSON.stringify(["crf", "visual", "custom"]),
  "Resize cannot keep the source bitrate",
);
const visual = Object.assign(a.newProfile(), {
  action: "reencode",
  quality: "visual",
  vmaf: 95,
});
assert.equal(check(visual), "");
assert.match(check(Object.assign({}, visual, { vmaf: 80 })), /visual quality target/);
assert.equal(a.actionSummary(visual), "Reencode · H.265 · visual match VMAF 95");
assert.equal(
  a.targetMbps(Object.assign({}, visual, { vmaf: 97 }), 1920, 1080),
  5,
  "visual estimates follow the nearest preset",
);
assert.match(
  rulesApi.qualityHint({ action: "reencode", codec: "hevc", quality: "balanced" }),
  /^Constant quality \(CRF 24\)/,
);
assert.match(rulesApi.qualityHint(visual), /When the run reaches each video/, "quality is measured during the run");
assert(rulesApi.qualities("reencode").some(item => item[0] === "source"));
assert.equal(
  rulesApi.normalize({ profiles: [{ id: "p", action: "resize", quality: "source" }] }).profiles[0].quality,
  "balanced",
  "Resize profiles move to a preset",
);
assert.equal(
  rulesApi.normalize({ profiles: [{ id: "p", action: "reencode", quality: "source" }] }).profiles[0].quality,
  "source",
);
assert.equal(
  a.actionSummary({ action: "resize", width: 1280, height: 720, codec: "hevc", quality: "small" }),
  "Resize · max 720p · H.265 · small files",
);
assert.equal(
  a.actionSummary({ action: "reencode", codec: "h264", quality: "custom", mbps: 3 }),
  "Reencode · H.264 · 3 Mbps",
);
const tuned = { ...a.newProfile(), codec: "hevc", quality: "crf", crf: 23, speed: "slow", fps: 30, bits: 10 };
assert.equal(check(tuned), "");
assert.equal(a.actionSummary(tuned), "Resize · max 1080p · H.265 · CRF 23 · slow · max 30 fps · 10-bit");
for (const bad of [{ crf: 60 }, { crf: 22.5 }, { speed: "warp" }, { fps: 12 }, { bits: 12 }, { codec: "h264" }])
  assert.notEqual(check({ ...tuned, ...bad }), "", JSON.stringify(bad));
assert.equal(a.withCrf(tuned, 24).quality, "balanced", "a preset's value is stored as the preset");
assert(!("crf" in a.withCrf(tuned, 24)));
assert.equal(a.withCodec(tuned, "h264").bits, undefined, "H.264 has no 10-bit choice");
assert.deepEqual(
  [a.reducedRate(59.94, 30), a.reducedRate(50, 30), a.reducedRate(25, 30), a.reducedRate(40, 30)],
  [29.97, 25, 25, 30],
);
const fast = { size: 1e9, duration: 600, width: 1920, height: 1080, bit_rate: 13e6, frame_rate: 60 };
assert.equal(a.fileSaving(a.newProfile(), fast), 0, "already within the resolution");
assert(a.fileSaving({ ...a.newProfile(), fps: 30 }, fast) > 0, "but above the frame rate limit");
profile.width = "";
assert.match(check(profile), /dimensions/);
profile.action = "reencode";
assert.equal(check(profile), "", "reencode does not use hidden resize dimensions");
assert.equal(a.filterSummary({ scene: {}, find: {} }), "All scenes");
// Mirrors Stash's ListFilterModel.getEncodedParams: braces become parentheses
// outside strings, then the criterion is URI-encoded as one c= parameter.
function stashQuery(criteria) {
  return (
    criteria
      .map(criterion => {
        let quoted = false,
          escaped = false;
        const json = [...JSON.stringify(criterion)]
          .map(c => {
            if (escaped) {
              escaped = false;
              return c;
            }
            if (c === "\\" && quoted) escaped = true;
            else if (c === '"') quoted = !quoted;
            else if (!quoted && c === "{") return "(";
            else if (!quoted && c === "}") return ")";
            return c;
          })
          .join("");
        let encoded = encodeURI(json);
        for (const c of "?#&;=+") encoded = encoded.replaceAll(c, encodeURIComponent(c));
        return "c=" + encoded;
      })
      .join("&") + "&sortby=date"
  );
}
const labelled = {
  query: stashQuery([
    {
      type: "tags",
      modifier: "INCLUDES_ALL",
      value: {
        items: [
          { id: "1", label: "Outdoor (sunny)" },
          { id: "2", label: "B&W" },
        ],
        excluded: [{ id: "3", label: "Amateur" }],
        depth: 0,
      },
    },
    { type: "resolution", modifier: "GREATER_THAN", value: "1080p" },
    { type: "rating100", modifier: "LESS_THAN", value: { value: 50 } },
    { type: "duration", modifier: "BETWEEN", value: { value: 90, value2: 3725 } },
    { type: "organized", value: "false" },
    { type: "path", modifier: "MATCHES_REGEX", value: "\\.wmv$" },
    { type: "performers", modifier: "IS_NULL" },
  ]),
  scene: { tags: {} },
  find: { q: "beach" },
};
assert.equal(
  a.filterSummary(labelled),
  "Search “beach” · Tags: all of Outdoor (sunny), B&W, not Amateur · Resolution > 1080p · " +
    "Rating < 2.5 stars · Duration between 1:30 and 1:02:05 · Organized: no · Path matches “\\.wmv$” · Performers is empty",
);
assert.equal(
  a.filterSummary(labelled, true).split(" · ")[1],
  "Tags: all of 2 tags, not 1 tag",
  "documentation capture hides names",
);
assert.equal(
  a.filterSummary({
    scene: {
      resolution: { value: "FOUR_K", modifier: "EQUALS" },
      rating100: { value: 20, modifier: "LESS_THAN" },
      studios: { value: ["4", "5"], modifier: "INCLUDES", depth: 0 },
      organized: true,
    },
  }),
  "Resolution = 4K · Rating < 1 star · Studio: 2 studios · Organized: yes",
  "scene filters without a saved query still read naturally",
);
assert.equal(a.bytes(1024), "1.00 KiB");

console.log("Encoding rule normalization, estimates and domain parity passed");
