# DirtyTasks release notes

Newest first. Each GitHub Release of DirtyTasks uses the entry that names its version.

- **DirtyTasks 1.2.3:** an encoding rule no longer shows a saving above 100% when scenes have several files.

- **DirtyTasks 1.2.2:** a guide for your first visit, repairs you check first, safer starting settings and a weekly backup.
  - The first time you open DirtyTasks, a short guide points at the page's own buttons and explains them. The **?** beside
    the tabs opens it again.
  - **Back up library data** now runs every Monday at 03:00, also for you if you never chose a trigger in DirtyTasks.
  - A new installation keeps the newest two backups. If you already have backups, all of them are kept, new ones too,
    until you choose a number in **Keep newest backups** in the **Backup** tab.
  - The last folder or filename rule can go without a filter. It then takes every scene the other rules left. Only your
    first rule starts with the StashID and Organized filters.
  - The **Backup** tab shows the backup folder, and you choose it in the **General** tab of the DirtyPlugins settings.
  - In a new installation, moving files is off until you turn it on, and a last folder rule sends all other scenes to
    `unknown`. Encoding has two rules to start from, both disabled: one for high-bitrate videos and one for repairs.
  - **Run…** replaces **Preview**. It still shows a preview first, and nothing changes until you start it.
  - Repair profiles let you choose what to look for, each marked cheap or expensive: sound that browsers cannot play,
    videos that fail to jump to a later point, a missing ending, damaged sound and damaged pictures.
  - Repairs have two steps. The preview does the cheap checks at once. **Check** reads the other files in full, with an
    estimate of the time, and **Repair** then repairs what was found.
  - A repair can add a repaired copy or replace the original file. An original is deleted only after its repair passed a
    check of every frame, and it stays if the repair may lack something.
  - Repaired files keep their data tracks when the file type allows it.
  - In **Encoding**, a green line tells when your original files are kept, and files have a colour for their state.
  - The database stays small: a run saves only what changed and keeps only its results. Old previews are deleted; your
    run history stays.
  - The list of files to encode shows the current and the new bitrate, such as **21 → ~12 Mbps**.
  - Encoding runs only when you start it. A trigger or schedule that an encoding rule had before no longer does anything.
  - Two videos that differ only in their file type, such as `clip.avi` and `clip.wmv`, no longer get the same new file name.
  - A new file is no longer rejected for good because it could not be read for a moment. A check that got no answer
    counts as failed instead of **No damage found**.
  - A scene deleted from Stash no longer blocks **Make all new files primary** and **Delete all old files…** for the others.
  - Repairs read a damaged file only once where possible, and previews of encodes and of large file moves are faster.
    If many files would get the same name, the preview names the first scenes and counts the rest.
  - The **Encoding** tab asks for news only while something is going on, and its messages no longer show folder paths.
  - The filename length and separator show what was really saved.
  - If files cannot be moved after you confirm, the window tells you why. Settings that did not load can no longer
    overwrite the saved ones.
  - **Balanced 1080p** uses H.265 in a new installation. **Performance** uses **Balanced** unless you chose a profile.
  - Folder and filename rules that run by themselves are saved only once you approve their changes. Changing only the
    name of a rule needs no approval.
  - A wide list of files scrolls by itself and no longer makes the whole page wider than the window.
  - In a new installation, the longest filename is automatic and `-` separates multiple values.
  - Folder rules can **Move only primary files**, and filename rules can **Rename only primary files**. Both are off
    until you turn them on. The scene's other files then stay as they are, and the new name has no number.
  - A file whose filename variables are all missing really keeps its name, also when its scene has several files.
  - A file that belongs to several scenes is no longer moved or renamed.
  - **Update scene tags** updates only scenes with a StashID from the source. It can leave out tags that Stash doesn't
    have yet.
  - The **Backup** tab shows how many backups the folder holds. A backup that lacks a part you chose deletes no older one.
  - **Encoding** comes before **Catalogue**, and **Reload sources** is the last entry in the list of sources.

- **DirtyTasks 1.2.1:** long lists of scenes and performers load faster. Two of the plugin's style rules made the browser
  work through every card again when more were added. Nothing looks different.

- **DirtyTasks 1.2.0:** no Python needed, automatic tasks without an open tab, encoding profiles, video repair and parallel encoding.
  - Python is no longer needed. DirtyPlugins now includes the program that does the
    server work, for Windows, Linux and macOS.
  - For this update, install the new version of DirtyPlugins and of every other
    Dirty plugin you use, then hard-refresh Stash (Ctrl+F5).
  - Organization and encoding now use the same DirtyTasks settings and job
    controls. Organization notifications and tag update logs use the DirtyTasks
    name. Existing approvals, rules and run history stay in place.
  - Organization recovery waits for jobs triggered by Scan, Identify or a
    schedule. Empty scene selections stay empty when queued tasks merge.
    Before moving a file, DirtyTasks checks its identity, size and exact
    modification time against the approved preview.
  - If DirtyPlugins is missing or disabled, one notice explains how to restore it.
  - **Move into folders** now lets you name and reorder destination rules. A
    single rule can match all scenes. With multiple rules, each needs a Stash
    filter. The first match wins and unmatched files keep their current folder.
    The old Stash ID requirement becomes a filter and existing approvals carry over.
  - Each new rule starts blank. Use the arrows to reorder folder levels. The
    editor rejects invalid characters and explains how to add a subfolder.
    Preview highlights moves between sources and supports one-run overrides per file.
  - File organization, Tags, Encoding and Backup have separate tabs. Use Ctrl+Z
    and Ctrl+Y to undo and redo settings changes on the current tab. Tag settings
    save independently of the file strategy.
  - Changing file organization options back to their saved values restores the
    existing automation approval, even when you change them back by hand.
  - **Performance & parallelism** adds four profiles and custom limits for processors,
    encoders, quality samples, disk space and validation. Sequential remains the default.
  - Limit simultaneous files per rule, drive or folder. See active files, processing
    rates, time estimates and resource use during a run. Stash attaches one output at a time.
  - **Encoding profiles** hold the resolution, quality, codec, encoder and audio settings.
    A rule now needs only its scenes and a profile, rules can share one, and profiles can be
    exported and imported. Existing rules keep their settings, in profiles named after them.
  - The Encoding tab is simpler, with fewer clicks and less text. Quality and speed are direct
    controls, and profiles accept extra FFmpeg options and video filters.
  - Encoding converts audio that browsers cannot play, such as WMA, to AAC. A profile can
    also level the volume, or change only the audio and copy the video unchanged.
  - A **Repair** profile finds videos that freeze, skip, stop early or show a wrong length,
    such as two minutes shown as four. It copies a damaged video into a clean file and
    re-encodes only the parts that are still broken. A quick check reads only keyframes.
    Healthy files are skipped, and originals stay until you replace them.
  - Catalogue lets you choose which performer details are updated.
  - The refresh tasks are now named **refresh all scene tags** and **refresh all performer details**.
  - Stash loads the DirtyTasks settings panel only when you open it.
  - Automatic triggers run on the Stash server with no background process.
  - **Run after Scan** handles the scenes a Scan changed and those you edited or matched
    since the last Scan, instead of the whole library. Keep a Stash page open when you scan
    without new files, or edited scenes wait for a later Scan.
  - A Scan you start after restarting Stash no longer goes unnoticed when it gets the
    same job number as an earlier Scan that DirtyTasks started itself.
  - **Run after Identify** replaces **Run after Generate**, which Stash does not
    report to plugins. Saved after-Generate triggers become **Manual only**.
  - Schedules run during any Dirty plugin activity on the server. A time
    reached while Stash was idle runs at the next activity within ten minutes;
    later, Stash asks first.
  - Switching an action back to **Run on a schedule** no longer shows its earlier times
    as missed.

- **DirtyTasks 1.0.16:** the schedule check that runs on every Stash page is faster.
  - Organization, backup and the tag source load only for the tasks that use them.

- **DirtyTasks 1.0.15:** backups leave out earlier backups.
  - When the backup folder is inside the blobs or scrapers folder, a new backup no longer includes the earlier
    backups, unfinished backups or temporary database copies kept there.

- **DirtyCaptions 1.0.11, DirtyFileExtractor 1.0.8, DirtyPlugins 1.0.23 and
  DirtyTasks 1.0.14:** when Stash's FFmpeg and FFprobe paths are empty, the
  plugins find the same programs Stash uses: in its configuration folder, on
  PATH, or in `~/.stash`. Captions, encoding and marker clips no longer fail
  when Stash relies on the FFmpeg it downloaded itself.

- **DirtyTasks 1.0.13:** deletion shows progress while reading originals and
  encoded replacements for verification, and updates the Stash task queue.

- **DirtyTasks 1.0.12:** time schedules and library backups.
  - **Schedules:** Move, Rename, Update tags, each encoding rule and the backup
    can **Run on a schedule** at a time on chosen weekdays, in the Stash
    server's time. An open Stash tab runs them at that time through Stash's
    task queue, like Scan and Generate automation.
  - **Missed runs:** a schedule missed while no Stash tab was open shows
    **Missed scheduled tasks** on the next page load. Run the selected ones or
    skip them until their next time; each time runs or is skipped once,
    whichever tab answers.
  - **Backup:** **Back up library data** writes one zip with the Stash
    database, copied safely while Stash runs, and, by choice, blobs,
    `config.yml` with custom CSS, JavaScript and locales, the scrapers folder
    and the DirtyPlugins database. It is also under **Settings → Tasks**.
  - **Backup settings:** a folder chosen with **Browse…** or Stash's backup
    folder, **Keep newest backups**, the included parts, **Back up now**, and
    the last backup's date and size. Backups run manually, after Scan or
    Generate, or on a schedule.

- **DirtyTasks 1.0.11 and DirtyCaptions 1.0.9:** an encoding run that no Stash
  task is running any more, for example after Stash restarted, no longer blocks
  file organization. Organization pauses it and goes ahead, **Pause** and
  **Cancel** act on it at once, and the Stash log says when organization has to
  wait. Bulk edits of selected scenes no longer start one caption-index job per
  scene.

- **DirtyTasks 1.0.10:** Resize/Reencode preserves continuous MP4/M4V timecode
  tracks and copies MOV timecode tracks. Outputs must retain their timecode;
  other unsupported data tracks remain blocked with their format identified.

- **DirtyTasks 1.0.9:** job file-action buttons are enabled only while eligible
  files remain. Availability follows current scene files and primary choices;
  missing replacements, removed originals and shared files disable the affected
  action. Full content checks still run before deletion.

- **DirtyTasks 1.0.8:** validation now reports decode progress. Full content
  checks show byte-based progress, and indexing/attachment show separate
  activity labels. Validation checks and encoding settings are unchanged.

- **DirtyTasks 1.0.7:** **View scenes** beside each encoding rule's filter
  selector opens its matching scenes in a new tab with the selected filter.

- **DirtyTasks 1.0.6:** finished Resize/Reencode job details have **Make all new
  files primary** and **Delete all old files…** actions for the whole job.
  Already-primary new files are skipped. Confirmed deletion verifies each
  replacement and original, retains shared or changed files, and uses Stash's
  trash setting. Actions run in the task queue with progress counts and recovery
  for interrupted work.

- **DirtyTasks 1.0.5:** encoding runs have **Pause** and **Resume**. Pausing
  stops the current encode at once and discards its unfinished output; resuming
  starts that file again and continues with the rest. Results say how much
  smaller each new file is than its original instead of reporting added disk space.

- **DirtyTasks 1.0.4:** the summary of imported Tidy and Compactor settings
  can be closed, and stays closed.

- **DirtyTasks 1.0.3:** show organization recovery as a warning only when an
  abandoned reservation is blocking file work. Active and stopping jobs keep
  the warning hidden; recovery clears it after rechecking the current task.

- **DirtyTasks 1.0.2:** independent Manual, Scan, or Generate triggers for Move,
  Rename, Tags, and each encoding rule. The previous shared choice is copied to
  existing actions while templates, approvals and rule enable states are kept.
  Scan and Generate retain separate deferred work; encoding rule priority and
  duplicate prevention remain unchanged.

- **DirtyTasks 1.0.1:** one shared running strategy controls organization, tag
  updates and every enabled encoding rule: Manual only, after Scan or after
  Generate. Separate automation switches and per-rule modes are removed.
  Existing organization approvals and disabled rules are preserved.

- **DirtyTasks 1.0.0, DirtyPlugins 1.0.6:** DirtyTidy and DirtyCompactor are now one
  plugin with organization, encoding and tag updates. Resize/Reencode add a
  validated alternate file to the existing scene and keep the original primary
  file. Media deletion and output review are removed. Settings migrate once;
  old Delete rules are retired, pending trial outputs are discarded, and a new
  preview is required before enabling automation. Upgrade instructions are in
  [DirtyTasks](../../plugins/DirtyTasks/).

- **DirtyTidy 1.0.6:** optional tag updates after Scan. Choose a configured stash-box
  Tagger source and save to enable the task. It adds missing tags without removing
  existing ones or changing other scene metadata, and saves only scenes gaining tags.
  Duplicate tabs queue one task; unmatched or ambiguous scenes are skipped.
  Tag-only source lookups run in batches of up to 20 without fetching images.
  Successful checks are cached for 24 hours; **Refresh tags now** bypasses the cache.

- **DirtyTidy and DirtyCompactor 1.0.5:** planning work follows the active strategy.
  - Tidy requests only needed template fields, reuses normalized paths within each
    plan, and computes scene-level template values once while retaining file-level values.
  - Quality samples budget encoder and VMAF threads per worker and use single-thread
    decoding/filter pipelines. Up to three workers remain; smaller CPUs use fewer.
    The measurement version changes so saved quality samples are recalculated.

- **DirtyCompactor and DirtyFileExtractor 1.0.5:** subprocess reliability.
  - Quality samples, packet scans, and marker encoders share Windows child
    containment so forced parent termination stops them. Silent pipes cannot
    block cancellation/deadlines; diagnostics remain bounded.
  - Packet scans observe preview/run cancellation. Marker extraction stops and
    reaps its child before removing partial output, and callback cancellation
    can still abort before publication. Forced Stash termination can leave a
    partial file and an empty reservation, without leaving its encoder running.

- **DirtyCaptions 1.0.6, DirtyCompactor and DirtyFileExtractor 1.0.5:** backend efficiency.
  - Captions reuses short database reads during indexing, reads pending revisions
    per scene page, and limits queue batches in SQLite. Unchanged media still
    requires no file access; cancellation, leases, and queue revisions stay fresh.
  - Compactor polling reads no longer reserve the shared database's writer lock.
    Ownership checks before encoding and replacement query the affected scene
    instead of downloading the library. Native rule criteria and the attachment
    set are checked again; files with another owner remain blocked.
  - Extractor resolves scenes in batches of 25 and markers/images in batches
    of 100 while preserving order, missing-item reporting, and collision planning.
    FFmpeg configuration is
    resolved once per run, including runs with multiple failed marker clips.

- **DirtyPlugins, DirtyRank, and DirtyTidy 1.0.5:** workflow and state correctness.
  - Tidy manual confirmation identifies an immutable preview. A later preview
    with the same strategy cannot add unseen moves; each confirmed source and
    destination is checked again before execution. Automation still approves
    a strategy for future library changes. Generate a new preview after updating.
  - Hub settings events refresh the affected plugin while preserving raw edits,
    pending saves, and custom-panel workflows. Numeric autosave now enforces
    authored bounds, integer requirements, and steps.
  - Rank reads ratings/settings with their revision from one database snapshot,
    rejects stale individual replies, and publishes each vote/undo response
    once after updating both performers. Unaffected score caches are retained.

- **DirtyStats 1.0.5 and 1.0.4 for the other plugins:** internal simplification
  with no changes to settings or stored data.
  - The hub registers every plugin once per page. A plugin whose registration
    fails is reported once in the browser console
    (`[<pluginId>] registration failed`) and no longer stops the others.
  - Browser debug timing of patches and routes is recorded only when debugging
    was enabled before the page loaded (set `dirtyPluginsDebug` in localStorage
    and reload). `dirtyPluginsDumpDebugLogs()` still works;
    `DirtyPlugins.dumpDebugLogs()` is removed.
  - Server logs: every backend reports failures in the same form
    (`<Plugin> failed: mode=... after ...ms: ...`), including DirtyCompactor,
    which previously reported them only to the browser. DirtyStats'
    `started`/`finished` lines use the same wording as the other backends.
  - The marker that tells DirtyTidy, DirtyCaptions and DirtyCompactor
    automation to ignore scans started by DirtyCompactor moved to another table
    of the shared database. Markers written before the update are not read, so
    a Compactor-started scan that is still running during the update may be
    treated as an ordinary scan once.
  - Developer-facing: plugins no longer expose `destroy()` handles or the
    `DirtyPlugins.values`/`settingsMetadata`/`unregister*` members.

- **DirtyStats 1.0.4 and 1.0.3 for the other plugins:** internal
  simplification with no behavior changes. The hub's internal modules import
  each other instead of being wired through factory dependency objects, and
  DirtyMultiscreen's components import their bound runtime. Converted
  `var`/`function` code and template-era JSX are modernized, and repeated
  logic is shared: leaderboard paging, the battle vote queue, matchmaking
  scoring, Stats aggregations, shared settings storage, backend start-up and
  the backends' settings parsing and result building.
  Settings, stored data and the hub's public API are unchanged; the
  DirtyPlugins backend's failure log line now matches the other backends.

- **DirtyStats 1.0.3 and 1.0.2 for the other plugins:** dead code and
  compatibility with pre-1.0 developer builds are removed. The hub no longer
  bundles HTM (`react.html`) and exposes only the API members the plugins use;
  older-hub fallbacks and the `?censorMedia=1` alias are gone (use
  `?docsCapture=1`). Readers for data written by pre-1.0 versions were removed
  after a read-only check showed current data no longer uses them: the shared
  Stats rounding key and Stats-only theme, Tidy JSON-string settings, Rank
  cohort-only settings and old category IDs, caption-index records without
  Stash identities, and Compactor outcomes recorded before quick fingerprints.
  DirtyRank's reset message drops its always-zero failure count.

- **DirtyPlugins 1.0.2, DirtyRank 1.0.2, DirtyCompactor 1.0.2:** settings
  labels, defaults, bounds and options, and the constants shared by browser and
  backend, now come from one schema per plugin, so Stash's settings, the browser
  code and the Python backends cannot drift apart. DirtyRank's backend lists
  gender-box categories in a stable order. No visible behavior changes.

- **1.0.1 for all plugins, DirtyStats 1.0.2:** minified release bundles without
  inline source maps, and DirtyStats loads only the ECharts modules it uses.
  Served plugin JavaScript fell from about 8.8 MB to 1.5 MB.

- **1.0.0 for all plugins:** frontends rewritten in TypeScript/TSX, each
  compiled to one bundle that uses Stash's React. Settings, stored data and
  behavior are unchanged.
