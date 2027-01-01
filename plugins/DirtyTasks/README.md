# DirtyTasks

DirtyTasks combines file organization, encoding, optional scene tag and
performer detail updates and library backups.
It depends on DirtyPlugins and, for encoding, FFmpeg/FFprobe.
Open **Dirty Plugins → DirtyTasks**.

On your first visit, a short guide points at the page's own buttons and explains
them. It never changes a setting. The **?** beside the tabs opens it again.

Switch between **File organization**, **Encoding**, **Catalogue** and **Backup**.
DirtyTasks remembers your last tab. A dot marks tabs with unsaved edits.
Switching tabs keeps your drafts and previews open. Use **Save** for the file
strategy. Catalogue, Encoding, Backup and trigger settings save automatically.

Press **Ctrl+Z** to undo and **Ctrl+Y** or **Ctrl+Shift+Z** to redo settings
edits on the current tab, including autosaved changes. On Mac, use Command instead of
Ctrl. Each tab keeps up to 50 edits until you leave DirtyTasks. Restoring a
file strategy clears its preview. History never runs tasks, reverses file
operations or changes completed backups.

![DirtyTasks encoding rules and the preview of a run](../../docs/images/dirty-tasks-settings.png)

## Action triggers

Move into folders, Rename files, Update scene tags, Update performer details
and Back up library data have an independent **Manual only**,
**Run after Scan**, **Run after Identify** or **Run on a schedule** selector.
Triggers autosave. Automatic tasks run on the Stash server. Point to the ⓘ beside a trigger for details. Changing a
trigger does not launch work. **Run…**, the Refresh buttons and
Back up now remain available. Encoding rules run only when you start them.

In a new installation, **Back up library data** runs every Monday at 03:00 and
everything else is **Manual only**.

### How automatic triggers run

DirtyTasks keeps no process running. Each trigger runs inside a normal Stash
request, so nothing needs to start again after a machine or container restart.

- **Run after Scan** handles the scenes a Scan adds or changes, and the scenes
  edited since the last Scan, for example matched with the Tagger. One task
  starts when the Scan finishes. If nothing was changed or edited, nothing runs.
  Scans started by Dirty plugins do not count.
  Stash does not tell plugins about a Scan that finds no new or changed file.
  An open Stash page reports it, so keep one open for edited scenes to run then;
  otherwise they wait for a later Scan.
- **Run after Identify** handles the scenes whose details an Identify changed,
  whether it covers the whole library, chosen folders or selected scenes.
  Stash does not report performer changes.
- Generate and Auto Tag do not notify plugins, so they cannot start tasks. An
  earlier **Run after Generate** choice now reads as **Manual only**.

Queued tasks appear in Stash's job queue and continue without the browser.
DirtyTasks must stay installed and enabled for its triggers to run.

## Schedules

**Run on a schedule** shows a time and weekday buttons; it starts every day at
03:00. Times are the Stash server's local time. A schedule keeps its time and
days while its action uses another trigger.

Schedules are checked whenever Stash runs a Dirty plugin, for example when a
page opens, a plugin saves or a Scan reports a scene. A time reached while
Stash is in use runs then. If Stash was idle, the task runs at the next
activity within ten minutes of its time. Later, **Missed scheduled tasks** on
the next page load lets you run the selected ones now or skip them
until their next time. Closing the card asks again on the next page load. Each
action offers only its latest missed time, and each time runs or is skipped
once, whichever tab answers. A new or changed schedule, or one you switch back
to, starts from the moment it is saved, so its earlier times never count as missed. Disabled actions
are not scheduled. Documentation captures (`?docsCapture=1`) never show
the card.

Move and Rename run only their scheduled action, using the approved file
strategy. For example, Scan can move files and Identify can rename them. Tag
and performer updates use their own triggers and do not need file-organization approval.
Queued work rechecks its trigger before starting. Deferred Scan, Identify and
scheduled work are retained separately; waiting scheduled slots add up to one run.

On upgrade from the shared running strategy, its selection is copied to every
existing action. Templates, approvals, rule order and enabled
states are preserved.

## File organization

### Choose where files go

Moving and renaming are off in a new installation: tick the ones you want.

Open **File organization → Move into folders**. The default destination keeps
each file in its own Stash source. Folder levels start at the source root.
For example, with `D:\Media` configured as the source, a single `{year}` level
and renaming off, `D:\Media\Inbox\clip.mp4` becomes `D:\Media\2025\clip.mp4`
for a scene dated 2025. Removing all levels places files directly in the source.

The first folder and filename rules start with **Stash ID is set** and
**Organized**. Rules you add after them start without a filter. All of them start
with **Require all variables used by this rule**. If a variable is missing for a file, DirtyTasks tries the next rule.
With the requirement off, missing values become `Unknown` in folder names
and are skipped in filenames.

Turn on **Move only primary files** in a folder rule to move just the scene's primary
file. The other files stay in their folders. If a file with the same name is already in
the new folder, the file stays where it is and nothing is overwritten.

A new installation also has a last folder rule, **Everything else**, which sends
all other scenes to a folder named `unknown`. Delete it to leave those files
where they are.

Each rule shows the number and percentage of library scenes it matches after
earlier rules, plus a random example of the current and proposed paths. The
example stays on the same scene while you edit if it still matches. **No match**
counts scenes with no file assigned to any rule in this list. A scene with
multiple versions counts once per rule that handles one or more of its files.
Preview checks conflicts and free space for the whole plan.

1. Give the first rule a name if you like. Use **Edit filter** or **Choose filter**
   to combine criteria, search, or load a saved
   filter in Stash's Scenes dialog, then select **Use filter**. **View scenes**
   opens the matches in a new tab. If you previously required a Stash ID for
   moves, your rule already has that filter.
2. Pick a **Destination source** and edit the folder levels for that rule.
   Select a configured video source or keep each file in its current one.
   Use **+ Add folder level** for each subfolder. Use the up and down arrows
   to reorder levels and **×** to remove a level.
   **Final folder** shows the template. Missing values become `Unknown`.
3. **+ Add destination rule** starts a rule without a filter. Only the
   last rule can go without a filter; it then takes every scene the others left,
   and new rules are added above it. Use the arrows in each rule's header to change the order.
   The first match decides where the scene's files go. Files that match no
   rule keep their current folder. Renaming works independently.
4. Choose **Run… → Show files** to compare current and proposed paths.
   **Between sources** marks files that move to another source.

For example, put a 4K scene filter first and send those scenes to your archive
by year. Put a studio filter second and use `{studio}` then `{year}` on another
source. Without a last rule for everything else, all other files stay in their current folders.

### Choose how files are named

**Rename files** uses the same kind of ordered rules. Each rule has a name, a
Stash scene filter and a **Filename pattern**; **+ Insert variable** adds
values such as `{date}` or `{studio}`. Only the last rule can go without a
filter, to name the files of every scene the others left. The first
matching rule names the scene's files; scenes that match no rule keep their
names. If you previously renamed only scenes with a Stash ID, your rule
already has that filter, and existing approvals stay valid. **Advanced** holds
two settings for all rules:

- **Maximum filename length** is automatic: the longest name that suits the
  system Stash runs on. Enter a number to use a shorter one.
- **Separator for multiple values** goes between performers or tags. A new
  installation uses `-`.

Stash performs the moves. DirtyTasks blocks conflicting paths, unavailable
targets and transfers that exceed the space available on the receiving volume.

A file that belongs to several scenes is blocked, as each scene may want another
place or name for it.

If a scene has several files, each new name ends with a number of its own, such as
`Holiday - file-12.mp4`, so they never get the same name. The number goes again once
only one file is left. A file whose variables are all missing keeps its name.

Turn on **Rename only primary files** in a rule to rename just the scene's primary
file, without a number. The other files keep their names; folder rules are not
affected. If the new name is already taken in the folder, or two files would get the
same one, those files stay as they are and nothing is overwritten.

### Save and approve

**Run…** always shows a preview first, and files move only once you confirm it.
**Save** stores folder and filename rules that you run yourself.

Rules with an automatic trigger can move many files without asking, so they are
saved only once you approve them. **Needs approval** shows when that is due, and
**Save** then offers **Show changes**. Below them, **Approve…** leads to
**Approve and save** or **Approve and run now**. Until then, automatic runs keep
using the settings you approved before. If you put everything back as it was, or
change only the name of a rule, no new approval is needed. Automation applies the
approved strategy to the scenes a Scan or Identify changed.

## Catalogue

The **Catalogue** tab updates scenes and performers from a configured stash-box
source, each with its own source, trigger and **Existing values** choice:

- **Update scene tags** updates the scenes that have a StashID from the source.
  Other scenes are left alone. **Merge** adds the source's tags and keeps the others.
  **Replace** sets exactly the source's tags; a scene whose source has no
  tags, after Stash's tag exclusions, is left unchanged. **Create tags that Stash
  doesn't have yet** is on; turn it off to use only the tags you already have.
- **Update performer details** updates performers linked to the source by a
  stash ID: gender, birth and death dates, country, ethnicity, eye and hair
  colour, height, measurements, breast type, career, tattoos, piercings,
  aliases and URLs, converted as Stash converts them when scraping.
  **Merge** fills in empty details and adds missing aliases and URLs.
  **Replace** lets the source's values win; details it leaves empty are kept.
  **Details to update** chooses which of these may change; the others are left
  as they are.
  Names, disambiguations and images never change. Performers linked more than
  once, or whose source entry is missing, deleted or merged, are skipped.

Successful checks are cached for one day; **Refresh tags now** and **Refresh
performers now** bypass that cache. Changing Merge or Replace, or the
details to update, checks everything again. Each action saves independently once it has a source
and something to update.
Reopening Catalogue refreshes the available sources. If your saved source
is unavailable, choose **Reload sources** at the end of the list.

An interrupted organization task shows a warning and **Recover organization
task** button only when its saved reservation remains and Stash has no active
organization job. Recovery releases the abandoned reservation and resumes
waiting tasks; it does not undo file operations. The warning stays hidden
while tasks are running, queued, or stopping. Its status refreshes when this
page opens, organization jobs change, and the Stash tab regains focus.

## Encoding

Ordered rules choose scenes through native Stash filters, and each rule's
**Profile** says how to encode them. A rule without a filter takes every scene. The first enabled
matching rule wins. Rules that repair and rules that only change audio (see
below) each follow the same order among themselves, but never compete with the
others: wherever they are in the list, repairs come first and audio rules take
the files that the other rules leave unchanged.
Rules and profiles autosave; new rules are disabled. Rules run only when you
select **Run…**, which shows a preview first.

A new installation has two rules to start from, both disabled: **Re-encode
high-bitrate** for videos above 20 Mbps, and **Find and repair damaged videos**.

### Previews, runs and history

**Run…** looks at each file and lists what it would do. Nothing changes until you
start it from there. A green line tells when your original files are kept; it is
missing when a profile replaces them. The colours in the list of files tell the
result: finished files are filled, files that need a repair are amber and failed
ones red.

Only the latest preview is kept. It goes once you cancel it, close it, start it or
select **Run…** again. Runs are never deleted: **Run history** shows the last 50,
and **View run** reopens one with the result of each file. While a run works, only
what changed is saved, compressed. Once it ends, only its results stay, with what
**Repair**, **Make all new files primary** and **Delete all old files…** need.

### Profiles

A profile holds the encoding settings. Any number of rules can share one, and
changing it changes all of them.

A rule only has a name, a scene filter and a profile. Every encoding setting is
in **Profiles**, below the rules: select a profile to change it. The everyday
settings come first; **Advanced** holds the rest and lists what differs from the
defaults. Point at a setting for a short explanation.

| Setting | What it does |
| --- | --- |
| **Type** | **Video** uses all the settings below. **Audio only** copies the video and changes only the audio. **Repair** fixes damaged files |
| **Quality** | **Constant quality** uses the slider below. **Match visual quality** measures each video, **Same bitrate** only converts, and **Custom bitrate** sets one yourself |
| **Quality level** | The CRF: right looks better, left makes smaller files. The space each rule saves follows the slider |
| **Encoding speed** | How long encoding takes, not how the video plays. Slower encodes use the space better: a cleaner picture, a smaller file or both. The effect is small on a GPU |
| **Resolution** | A limit takes only videos above it and never upscales |
| **Frame rate** | A limit drops frames evenly: 50 fps becomes 25 and 59.94 becomes 29.97. It never raises the rate. Files with a timecode track are blocked |
| **Color** | **8-bit** plays everywhere. **10-bit** needs H.265 and shows smoother gradients |
| **Audio** | Audio that browsers cannot play becomes AAC, or every track stays as it is. Profiles that limit the resolution always convert it |
| **Level volume** | Brings quiet and loud videos to a similar volume. Off by default |
| **Video codec**, **Encoder**, **Container** | H.264 or H.265, GPU or CPU (this computer's encoders are detected when you open a profile), and whether the file type may change |

A setting left at **Same as original** or **Medium** is not stored, so videos
encoded before these settings existed are not encoded again.

Two boxes cover what the controls do not:

- **Extra FFmpeg options** takes encoder options as name and value pairs, such
  as `-bf 4 -tune film` or `-x265-params "aq-mode=3:psy-rd=2"`. Each encoder has
  its own options, so choose CPU or a GPU instead of Auto. If that GPU is
  unavailable, the file fails instead of using the CPU.
- **Extra video filters** takes filters separated by commas, such as
  `hqdn3d=1.5,unsharp`. They run before resizing. Useful ones are `bwdif` and
  `yadif` (deinterlace), `hqdn3d` and `nlmeans` (reduce noise), `deband`,
  `deblock`, `unsharp`, `cas`, `eq`, `hue`, `delogo`, `hflip` and `vflip`.

DirtyTasks tests both with FFmpeg after each change and shows what is wrong.
**Run…** blocks the files of a profile that FFmpeg refuses. **Match visual
quality** measures with the same options and compares with the filtered
original. **Show full command** shows the FFmpeg command of the profile.

Only options and filters that cannot open another file are accepted, because
profiles can be imported. Options that a control already sets, and filters that
change the picture size, such as `crop`, are refused too.

- Each profile shows how many rules use it. To change only one of them,
  **Duplicate** the profile from its menu and choose the copy in that rule.
- Four profiles are there from the start. Change, rename or delete them as you like.

  | Profile | Use it for |
  | --- | --- |
  | **Balanced 1080p** | Shrinking 4K and other large videos to at most 1080p, in H.265 |
  | **Smaller files** | The same resolution in less space, in H.265. Old devices and some browsers cannot play it |
  | **Plays everywhere** | Old formats such as WMV or AVI: high-quality H.264 at the same resolution |
  | **Repair** | Videos that freeze, skip, stop early or show a wrong length |

  They keep the container when it fits and otherwise create an MP4 or MKV.
- The **Profiles** list below the rules adds, edits, duplicates and deletes
  them. A profile that a rule uses cannot be deleted.
- **Export** saves a profile as a small JSON file, and **Import…** adds one from
  a file as a new profile. The file holds only the profile's name and encoding settings.

Rules made before profiles keep their settings in a profile named after them.
Rules with the same settings share one. Nothing is encoded again, and
renaming a profile never changes what a rule does.

### Repairing damaged videos

A **Repair** profile finds damaged videos and does the least that gives a video
without errors. **Look for** says which problems count:

| Look for | Cost | What it does |
| --- | --- | --- |
| **Sound browsers cannot play** | Cheap | Looks only at the audio format, such as AC3 or WMA |
| **Jumping to a later point fails** | Cheap | Tries three points of each H.264 video |
| **Missing ending** | Cheap | Reads the last seconds, to find downloads and copies that stopped early |
| **Damaged sound** | Expensive | Decodes all the sound, which reads the whole file |
| **Damaged picture** | Expensive | Decodes the picture, which reads the whole file |

**Pictures to check** belongs to the last one. **Key pictures**, the choice for new
repair profiles, are the complete pictures in a video, usually one every few seconds. It is
many times faster than **Every frame** but can miss small damage between them.

A repair takes up to three steps:

1. **Run…** does the cheap checks at once and lists what it found under **Need a
   repair**. **Repair** repairs those files.
2. **Check** reads the others in full, if the profile looks for damaged sound or
   pictures. The preview says about how long that takes. A check changes nothing.
   It lists what it found, and **Repair** then repairs those files.
3. A repair copies the damaged video into a clean file, without losing quality, and
   checks the copy. If errors remain, it re-encodes only the damaged part, the
   video or the audio, with the profile's quality settings. If that is not enough,
   it re-encodes both. **Always re-encode what is damaged** leaves out the copy, for
   videos it did not help.

A video without damage is not checked again until the file, or what you look for,
changes. A result that is not certain is not remembered.

**Add a repaired copy** keeps the original beside the new file. **Replace the
original file** deletes each original when the run ends, or moves it to Stash's
trash folder if you set one, but only after its repair passed a check of every
frame. The original stays if the repaired file may lack something it holds, such
as a track that could not be copied.

Missing parts cannot be brought back: a video that was cut off ends where its
data ends, and a damaged moment can still show a glitch. An MP4 that was cut off
before its index cannot be read at all and needs a new download.

### Files and results

MP4/M4V files with a single continuous embedded timecode track are supported;
MOV timecode tracks are copied. The output must preserve the timecode, video,
audio and subtitles. Timecode layouts that cannot be preserved remain blocked,
even when the source file exists. An encode with unknown data tracks is blocked too.
A repair keeps data tracks when the file type allows it, and writes streaming hints
anew because they describe the old file.
Audio is copied unchanged when it is AAC, MP3, Opus or Vorbis. Stash can only
stream other audio, such as WMA, AC3 or MP2, through a live conversion, so it
becomes AAC (96 kbps per channel), and a WMV with **MP4 or MKV if needed** becomes
an MP4 that Stash plays directly. Every encode has a keyframe every two seconds, so
seeking starts close to the chosen time.
A profile can change this:

- **Audio → Convert for browsers** is the default described above.
- **Audio → Same as original** copies every track.
- **Type → Audio only** fixes files whose video already
  plays in browsers, such as H.265 MKVs that still carry WMA audio: it
  converts only the audio and copies the video unchanged. Filter by **Audio
  codec** = `wmav2` or `ac3` to find them. It also accepts files that an earlier
  rule created; files whose audio already plays, or with video that browsers
  cannot play (such as VC-1 in a WMV), are skipped.
- **Level volume** measures each audio track and moves all of it to about
  -16 LUFS, by at most 20 dB. Quiet and loud moments keep their difference, and
  a limiter catches peaks. Changed tracks become AAC. In an **Audio only**
  profile, the new file is about as large as the original, which is kept;
  videos that are already level and files that DirtyTasks created are skipped.
  In a **Video** profile, it applies to the videos that the profile encodes.

**View scenes** beside the filter selector opens the matching scene list in a
new tab, with the selected filters applied.

Select **Run…**, then **Encode**, to start a run. Each validated output is saved beside its
source with a distinct name, scanned, and attached to the **same scene**.
Both files remain on disk and attached. The original remains the primary file
until you choose otherwise in the finished job's details.
The list of files shows the current and the new bitrate, such as **21 → ~12 Mbps**.
Results compare each new file with its original (**Created a 40% smaller
file**); both files stay on disk, so no space is reclaimed. Outputs must pass stream, dimensions, duration,
size and decode validation before publication. Generated versions are skipped
by later encoding runs, and the same original/settings combination is not
encoded again while its output remains attached.
Validation shows progress through the full decode. Content checks show progress
through the file's bytes, and indexing/attachment have their own activity labels.

### Performance

Open **Encoding → Performance**. Settings save automatically
and apply to new previews and runs. Active and
paused runs keep the limits they started with.

| Profile | Files at once | Files per drive | FFmpeg processes | Hardware / software encoders | CPU thread budget |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sequential | 1 | 1 | 3 | 3 / 3 | 100% |
| Conservative | 2 | 1 | 2 | 1 / 1 | 50% |
| Balanced (default) | 3 | 2 | 4 | 2 / 1 | 75% |
| Maximum throughput | 6 | 4 | 8 | 4 / 2 | 100% |

These are ceilings. Sequential can still measure three short quality samples
from one file together. Compare files
per hour on similar material before increasing the limits. Concurrent reads can
slow a mechanical drive or a busy network share.

**Custom** starts from Balanced. Clear a number to restore its automatic value.

- Set limits for files, FFmpeg processes, hardware and software encoders, audio
  conversions, quality samples and validations. Metadata probes and file hashes
  have separate limits. Quality samples share the encoder and FFmpeg limits.
- The CPU budget divides logical processors among simultaneous media jobs.
  A software encoder can request a specific number of threads within that budget.
  FFmpeg and codecs may create additional helper threads. Process priority applies
  to child tools. On Unix it uses `nice` when available.
- **NVIDIA GPU index** chooses the NVENC device, starting at 0. Other hardware
  encoders use their default device. Auto falls back to CPU even if the device
  fails after detection. **Hardware fallback** applies when a rule names a
  specific hardware encoder. Choose CPU fallback, hardware retries at five-second
  intervals (up to twelve retries), or failure of just that file. Files in one
  batch share the detection result for the same codec and encoder choice.
  Other encoders can start during retries if their resource slots are available.
- **Free space to keep** sets a reserve on each output filesystem. DirtyTasks
  checks the estimated space for the whole batch plus at least 64 MiB before
  starting work. Actual file sizes can vary. If no remaining file fits, the
  default is to fail those files. **Wait for disk space** keeps the Stash task
  and file reservation active and rechecks every five seconds until space is
  available. Pause or cancel to release the reservation.

Use **Add folder…** to cap a drive root or library folder. Files share
the limits of all their parent folders. Drives are identified by the filesystem
reported to Stash. **Files at once per
rule** caps how many of that rule's files are processed together, for example
to keep a 4K or visual-quality rule from taking every slot. Empty uses
**Simultaneous files**. The tightest applicable limit wins.

DirtyTasks prepares a batch together, then rechecks, publishes, scans and
attaches one file at a time. The next batch waits for those attachments.
The run shows each active file and its stage, plus occupied slots against
the configured limits. Speed and remaining time use the average pace of
processed files, including skips and failures. Large differences in file
length can make early estimates inaccurate.

### Finished jobs and recovery

Finished job details offer **Make all new files primary** and **Delete all old
files…**, covering successful encodes across every page of that job. Making
primary skips scenes where a new file is already primary. If several originals
were encoded in one scene, it prefers the current primary's new version;
each scene can have only one primary.
Both buttons are disabled when no eligible files remain, or availability cannot
be checked. Availability refreshes from current scene attachments, primary choices,
file presence and size, and shared-file ownership across the whole job.
These checks do not reread full media contents; deletion still performs its full content checks.

Deletion asks for confirmation, checks each original and replacement against
their recorded content, and skips shared, changed or missing files, and originals
whose repaired file may lack something they hold. It makes
the replacement primary first when needed, then removes the original through
Stash, respecting Stash's trash setting. Other scene files and metadata stay
intact. Both actions run in Stash's task queue and report changed, skipped and
failed counts. During deletion, job details show the current file and verification
progress, and the Stash queue shows overall progress. Use **Recover interrupted file action**
in the details' file action menu if its Stash task stopped before finishing.

Pause stops active encoders and discards unpublished temporary outputs.
Resume revalidates and encodes those files again, then continues with the rest.
While paused, the run releases its file reservation so organization can run.
Cancel stops active encoders and cleans their unfinished temporary outputs.
If another application locks a temporary file during pause or cancellation,
DirtyTasks cleans up the other files and releases the reservation. Close the
application and choose **Retry recovery** to finish the original pause or
cancellation. This cleanup does not restart encoding.
If an encode fails and its partial output is locked, other files can still
finish. DirtyTasks retries removal when the run ends and offers the same
cleanup action if the file is still locked.
Once an output is published, attachment finishes before cancellation. An interrupted
publication or failed attachment keeps the output and offers Retry recovery;
recovery never replaces or deletes the original. File organization and encoding
reserve file work through shared SQLite so they cannot run concurrently.
A run that no Stash task is running any more, for example after Stash
restarted, does not hold the files: organization pauses it and goes ahead, and
Pause or Cancel on it takes effect at once. Resume it later from Encoding. Only
a run with an encoded file still waiting to be attached keeps the files until
its recovery. When organization has to wait, the Stash log says so, and it runs
once the other task finishes.
Internal refresh scans do not trigger another automation cycle.

## Backup

The **Backup** section's **Back up now**, its trigger, and **Settings → Tasks →
Plugin Tasks → Back up library data** all write one
`dirty-backup-YYYYMMDD_HHMMSS.zip`. It goes to the **Backup folder**, which the
section shows and you choose in the DirtyPlugins **General** tab. It holds:

- the Stash database (`stash-go.sqlite`), copied through SQLite while Stash runs;
- blobs (covers and images), when Stash stores them on the filesystem;
- `config.yml` and any `custom.css`, `custom.js` and `custom-locales.json`;
- the scrapers folder, without `__pycache__` folders;
- DirtyPlugins' `dirty_plugins.sqlite3` (all plugin settings, DirtyRank
  ratings and battles, caption index and task journals);
- `backup.json`, which lists where each part came from.

Every part except the Stash database can be turned off. **Keep newest
backups** deletes older `dirty-backup-…` zips in that folder after a successful
backup. A new installation starts at 2. If you already have backups, all are kept until you
choose a number. 0 keeps them all, and other files are never touched. A backup that lacks
a part you chose deletes none; for scrapers, that is when an earlier backup in the
folder has them. Settings autosave; the section shows how many backups the
folder holds, the newest one and a failed attempt after it.

Generated files, the cache and installed plugins are left out: Generate and the
package sources recreate them. `config.yml` contains Stash's API key, password
hash and stash-box keys, so keep backups private. The task checks free space
first, writes to a `.partial` file and removes it if anything fails.

To bring back only the settings and data of Dirty plugins, use **Import a backup…**
in the DirtyPlugins **General** tab. To restore everything, stop Stash, then put each part back where `backup.json` says. Delete
any `-wal` and `-shm` files next to a database you replace, then start Stash.

## Development

Run `npm ci` and `npm test`. Install only `.build/plugins/DirtyTasks/` into
Stash's `plugins/dirtyTasks/`, alongside the staged DirtyPlugins hub. The
server code lives in `native/dirtyplugins/internal/tasks`. Metadata comes from `schemas/dirtyTasks.settings.json`.
All transport, shared UI, capture masking, autosave and navigation protection
use DirtyPlugins. Runtime data and temporary media are excluded from packages.

Use isolated Stash fixtures with synthetic media for attachment/recovery checks.
`?docsCapture=1` masks private paths and media in the interface.

## License

MIT; see [LICENSE](LICENSE). FFmpeg is provided by the host and is not bundled.
