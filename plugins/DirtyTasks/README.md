# DirtyTasks

DirtyTasks combines file organization, encoding, optional scene tag and
performer detail updates and library backups.
It depends on DirtyPlugins, Python 3.9+, and (for encoding) FFmpeg/FFprobe.
Open **Dirty Plugins → DirtyTasks**.

Switch between **File organization**, **Catalogue**, **Encoding**, **Backup** and **Settings**.
DirtyTasks remembers your last tab. A dot marks tabs with unsaved edits.
Switching tabs keeps your drafts and previews open. Use **Save** for the file
strategy. Catalogue, Encoding, Backup and trigger settings save automatically.

Press **Ctrl+Z** to undo and **Ctrl+Y** or **Ctrl+Shift+Z** to redo settings
edits on the current tab, including autosaved changes. On Mac, use Command instead of
Ctrl. Each tab keeps up to 50 edits until you leave DirtyTasks. Restoring a
file strategy clears its preview. History never runs tasks, reverses file
operations or changes completed backups.

![DirtyTasks file organization, tag update and encoding rule triggers](../../docs/images/dirty-tasks-settings.png)

## Action triggers

Move into folders, Rename files, Update scene tags, Update performer details,
each encoding rule and Back up library data have an independent **Manual only**,
**Run after Scan**, **Run after Generate** or **Run on a schedule** selector.
Triggers autosave. Queued work continues without the browser.
Point to the ⓘ beside a trigger for details. Changing a trigger does not
launch work. Manual Preview/Run, the Refresh buttons and Back up now remain
available.

## Settings

**Automation listener** applies to all automatic triggers on this Stash server.
The choice saves automatically and leaves the triggers and approvals unchanged.

- **Browser** (default) listens on any open Stash page. Keep one tab connected
  when a Scan or Generate job finishes or a scheduled task is due.
- **Python (background)** starts a Python process alongside Stash. Wait for
  **Connected**, then close the browser. The process uses the connection Stash
  provides in memory, without saving a password or API key. It reconnects
  after a Stash restart and keeps a signed-in session renewed. After a machine
  or container restart, open Stash once to relaunch the listener, or
  [start it with the container](#start-with-the-container). No operating system
  startup service is installed.

**Restart listener** reconnects using the current Stash session, for example
after changing credentials. An open tab takes over when the Python process
ends or reconnects. On filesystems without file locking, detecting an
unexpected exit can take up to 50 seconds.
A Scan or Generate completion missed by both listeners cannot be replayed.
Switching to Browser stops the Python listener and leaves queued jobs running.

### Server requirements

Both modes need Python 3.9 or newer on the Stash server. The background listener
reuses the interpreter that runs DirtyTasks, including a virtual environment.
It needs no extra packages. A phone or computer used to browse a remote Stash
server needs no Python installation.

| Installation | What to check |
| --- | --- |
| Windows, macOS or Linux | If Stash cannot find Python, set **Settings → System → Python Executable Path** to the interpreter on that machine. |
| Service or NAS | The Stash service account needs permission to run Python and write to the DirtyPlugins database. Choose Browser if the service blocks background processes. |
| Docker | The official `stashapp/stash` image includes Python. Store the plugins and their database on persistent storage. The listener uses Stash's internal connection and needs no additional published port. |
| HTTPS or reverse proxy | Python must trust the certificate on the connection Stash supplies. If a proxy handles that connection, allow WebSocket upgrades for the GraphQL endpoint. |

If the job feed is unavailable, an open tab can handle job completions.
Python can still check schedules while the regular Stash API remains reachable.
The status in Settings distinguishes launch, certificate, authentication and
connection errors. Selecting Browser always stops the background listener.

### Start with the container

Stash has no plugin hook for server startup, so a restarted container waits for
a Stash page before the Python listener runs. To start it without a browser,
launch the included helper beside Stash. In Docker Compose:

```yaml
services:
  stash:
    image: stashapp/stash:latest
    init: true
    command: ["sh", "-c", "(python3 /root/.stash/plugins/dirtyTasks/dirty_tasks_autostart.py &); exec stash"]
```

With `docker run`, add `--init` and put
`sh -c "(python3 /root/.stash/plugins/dirtyTasks/dirty_tasks_autostart.py &); exec stash"`
after the image name. Recreate the container to apply it.

- Use the DirtyTasks folder inside the container. `/root/.stash/plugins` is the
  official image's default plugins folder.
- The helper waits for Stash, starts the listener only when **Python
  (background)** is selected, writes one `DirtyTasks startup:` line to the
  container log and exits. `init: true` lets Docker clean up after it.
- If Stash requires a login, generate an API key under **Settings → Security**.
  The helper reads it from the `config.yml` that Stash uses (`STASH_CONFIG_FILE`)
  and sends it only to Stash on this container. It never stores, prints or passes
  the key on a command line.
- It finds Stash through `STASH_PORT` or the `port` in `config.yml`. It connects
  directly to the local server and refuses redirects. For HTTPS, the certificate
  must match the configured local host and Python must trust it.
- Stash still starts if the helper is missing. To undo, remove the `command`
  and `init` lines and recreate the container.

## Schedules

**Run on a schedule** shows a time and weekday buttons; it starts every day at
03:00. Times are the Stash server's local time. A schedule keeps its time and
days while its action uses another trigger.

The selected listener queues each action at its scheduled time. If the listener
reconnects within ten minutes of a missed time, the task runs automatically. Later, **Missed scheduled tasks**
lets you run the selected ones now or skip them
until their next time. Closing the card asks again on the next page load. Each
action offers only its latest missed time, and each time runs or is skipped
once, whichever tab answers. A new or changed schedule starts from the moment
it is saved, so its earlier times never count as missed. Disabled actions and
rules are not scheduled. Documentation captures (`?docsCapture=1`) never show
the card.

Move and Rename run only their scheduled action, using the approved file
strategy. For example, Scan can move files and Generate can rename them. Tag
and performer updates use their own triggers and do not need file-organization approval.
Queued work rechecks its trigger before starting. Deferred Scan, Generate and
scheduled work are retained separately; waiting scheduled slots add up to one run.

On upgrade from the shared running strategy, its selection is copied to every
existing action and encoding rule. Templates, approvals, rule order and enabled
states are preserved. New and duplicated encoding rules start with Manual.

## File organization

### Choose where files go

Open **File organization → Move into folders**. The default destination keeps
each file in its own Stash source. Folder levels start at the source root.
For example, with `D:\Media` configured as the source, a single `{year}` level
and renaming off, `D:\Media\Inbox\clip.mp4` becomes `D:\Media\2025\clip.mp4`
for a scene dated 2025. Removing all levels places files directly in the source.

New folder and filename rules start with **Stash ID is set**, **Organized**
and **Require all variables used by this rule**. Existing rules keep their
filters. If a variable is missing for a file, DirtyTasks tries the next rule.
With the requirement off, missing values become `Unknown` in folder names
and are skipped in filenames.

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
3. **+ Add destination rule** starts a rule with the default filters. With multiple rules, each
   needs a filter. Use the arrows in each rule's header to change the order.
   The first match decides where the scene's files go. Files that match no
   rule keep their current folder. Renaming works independently.
4. Choose **Preview → Show files** to compare current and proposed paths.
   **Between sources** shows ready transfers. A file's source selector changes
   only its destination for this run, keeping the rule's folder levels.
   Select **Update preview** and review the new paths before confirming.

For example, put a 4K scene filter first and send those scenes to your archive
by year. Put a studio filter second and use `{studio}` then `{year}` on another
source. All other files stay in their current folders.

### Choose how files are named

**Rename files** uses the same kind of ordered rules. Each rule has a name, a
Stash scene filter and a **Filename pattern**; **+ Insert variable** adds
values such as `{date}` or `{studio}`. A single rule applies to all scenes
unless it has a filter, and with multiple rules each needs one. The first
matching rule names the scene's files; scenes that match no rule keep their
names. If you previously renamed only scenes with a Stash ID, your rule
already has that filter, and existing approvals stay valid. **Advanced** sets
the maximum filename length and the separator for multiple values for all rules.

Stash performs the moves. DirtyTasks blocks conflicting paths, unavailable
targets and transfers that exceed the space available on the receiving volume.
Per-file overrides never become automation rules. Later automated runs use
the approved filters again and may move those files back. Preview without
overrides to approve a new automated strategy.

### Save and approve

Folder and filename strategies retain explicit Save and Preview/Confirm/Run.
If you change options and then restore all saved values before saving, the
existing automation approval returns. To run manually after an edit, generate
and confirm a fresh preview. Automation applies the
approved strategy after a successful Scan or Generate observed by the
selected listener. Multiple files in a scene receive stable file-ID suffixes when renamed.

## Catalogue

The **Catalogue** tab updates scenes and performers from a configured stash-box
source, each with its own source, trigger and **Existing values** choice:

- **Update scene tags** matches scenes by their stash ID, or else by file
  fingerprints. **Merge** adds the source's tags and keeps the others.
  **Replace** sets exactly the source's tags; a scene whose source has no
  tags, after Stash's tag exclusions, is left unchanged.
- **Update performer details** updates performers linked to the source by a
  stash ID: gender, birth and death dates, country, ethnicity, eye and hair
  colour, height, measurements, breast type, career, tattoos, piercings,
  aliases and URLs, converted as Stash converts them when scraping.
  **Merge** fills in empty details and adds missing aliases and URLs.
  **Replace** lets the source's values win; details it leaves empty are kept.
  Names, disambiguations and images never change. Performers linked more than
  once, or whose source entry is missing, deleted or merged, are skipped.

Successful checks are cached for one day; **Refresh tags now** and **Refresh
performers now** bypass that cache. Changing Merge or Replace checks
everything again. Each action saves independently once it has a source.
Reopening Catalogue refreshes the available sources. If your saved source
is unavailable, select **Reload sources**.

An interrupted organization task shows a warning and **Recover organization
task** button only when its saved reservation remains and Stash has no active
organization job. Recovery releases the abandoned reservation and resumes
waiting tasks; it does not undo file operations. The warning stays hidden
while tasks are running, queued, or stopping. Its status refreshes when this
page opens, organization jobs change, and the Stash tab regains focus.

## Encoding

In **Run history**, select **View run** beside a date to reopen the run details.

Ordered rules choose scenes through native Stash filters and resize or
reencode them. A rule without a filter takes every scene. The first enabled
matching rule wins, for both manual and automatic evaluations.
If that rule uses a different trigger, the scene is skipped instead of falling
through to a later rule. Rules that only convert audio (see below) follow the
same order among themselves, but never compete with the others: wherever they
are in the list, they take the files that the other rules leave unchanged.
Rules autosave; new rules are disabled.
Quality presets, visual-quality measurement, custom bitrate, codec, hardware
encoder detection/CPU fallback and container preservation remain available.
MP4/M4V files with a single continuous embedded timecode track are supported;
MOV timecode tracks are copied. The output must preserve the timecode, video,
audio and subtitles. Unknown data tracks and timecode layouts that cannot be
preserved remain blocked, even when the source file exists.
Audio is copied unchanged, except WMA: browsers cannot play it, so Stash could
only stream the file through a live conversion. WMA audio becomes AAC
(96 kbps per channel), and a WMV with **Allow MP4 or MKV if needed** becomes
an MP4 that Stash plays directly. Every encode has a keyframe every two seconds, so
seeking starts close to the chosen time.
Reencode's **Audio** choice changes this:

- **Convert WMA audio to AAC** is the default described above.
- **Keep all audio as it is** copies WMA audio as well.
- **Only convert WMA audio · keep the video** fixes files whose video already
  plays in browsers, such as H.265 MKVs that still carry WMA audio: it
  converts only the audio and copies the video unchanged. Filter by **Audio
  codec** = `wmav2` to find them. It also accepts files that an earlier rule
  created; files without WMA audio, or with video that browsers cannot play
  (such as VC-1 in a WMV), are skipped.

**View scenes** beside the filter selector opens the matching scene list in a
new tab, with the selected filters applied.

Preview and confirm a manual run. Each validated output is saved beside its
source with a distinct name, scanned, and attached to the **same scene**.
Both files remain on disk and attached. The original remains the primary file
until you choose otherwise in the finished job's details.
Results compare each new file with its original (**Created a 40% smaller
file**); both files stay on disk, so no space is reclaimed. Outputs must pass stream, dimensions, duration,
size and decode validation before publication. Generated versions are skipped
by later encoding runs, and the same original/settings combination is not
encoded again while its output remains attached.
Validation shows progress through the full decode. Content checks show progress
through the file's bytes, and indexing/attachment have their own activity labels.

### Performance & parallelism

Open **Encoding → Performance & parallelism**. Settings save automatically
and apply to new previews and runs, including automatic runs. Active and
paused runs keep the limits they started with.

| Profile | Files at once | Files per drive | FFmpeg processes | Hardware / software encoders | CPU thread budget |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sequential (default) | 1 | 1 | 3 | 3 / 3 | 100% |
| Conservative | 2 | 1 | 2 | 1 / 1 | 50% |
| Balanced | 3 | 2 | 4 | 2 / 1 | 75% |
| Maximum throughput | 6 | 4 | 8 | 4 / 2 | 100% |

These are ceilings. Sequential can still measure three short quality samples
from one file together. Start with Balanced for a fast drive. Compare files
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
reported to Stash. Under a rule's **Advanced** options, **Files at once for this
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
Polling does not reread full media contents; deletion still performs its full content checks.

Deletion asks for confirmation, checks each original and replacement against
their recorded content, and skips shared, changed or missing files. It makes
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
`dirty-backup-YYYYMMDD_HHMMSS.zip`. It goes to the **Backup folder** chosen
with **Browse…**, or, after **Use Stash's folder**, to Stash's backup folder
(the database's folder unless **Backup directory path** is set). While backups go
to Stash's folder, the section suggests another folder, ideally on an external
disk, so a backup survives the loss of Stash's drive. It holds:

- the Stash database (`stash-go.sqlite`), copied through SQLite while Stash runs;
- blobs (covers and images), when Stash stores them on the filesystem;
- `config.yml` and any `custom.css`, `custom.js` and `custom-locales.json`;
- the scrapers folder, without Python caches;
- DirtyPlugins' `dirty_plugins.sqlite3` (all plugin settings, DirtyRank
  ratings and battles, caption index and task journals);
- `backup.json`, which lists where each part came from.

Every part except the Stash database can be turned off. **Keep newest
backups** deletes older `dirty-backup-…` zips in that folder after a successful
backup; 0 keeps them all, and other files are never touched. Settings
autosave; the section shows the last backup and a failed attempt after it.

Generated files, the cache and installed plugins are left out: Generate and the
package sources recreate them. `config.yml` contains Stash's API key, password
hash and stash-box keys, so keep backups private. The task checks free space
first, writes to a `.partial` file and removes it if anything fails.

To restore, stop Stash, then put each part back where `backup.json` says. Delete
any `-wal` and `-shm` files next to a database you replace, then start Stash.

## Upgrade from DirtyTidy / DirtyCompactor

1. Finish or cancel old workers. Resolve interrupted replacements with the old
   Compactor first; keep all recorded original backups until recovery succeeds.
2. Disable DirtyTidy and DirtyCompactor, install DirtyTasks and the updated
   DirtyPlugins hub (1.0.6 or newer), and reload plugins.
3. Hard-refresh Stash (Ctrl+F5) and open DirtyTasks. The one-time migration imports
   both settings sections, removes Delete rules, discards pending trial review
   outputs, and imports the running strategy. Its summary stays at the top of the
   panel until you close it. Review a fresh preview before running.
4. Choose the trigger for each action. Remove the disabled old plugin
   installations only after migration succeeds.

Historical records and tag checks stay in DirtyPlugins' shared SQLite database.
Migration does not launch any work. Organization automation needs a new approval because multi-file naming now
keeps each version distinct. Encoding uses a
new journal namespace so old replacement jobs cannot resume as additive jobs.

## Development

Run `npm ci` and `npm test`. Install only `.build/plugins/DirtyTasks/` into
Stash's `plugins/dirtyTasks/`, alongside the staged DirtyPlugins hub. The single
Python protocol entry is `dirty_tasks.py`; organization and encoding remain
independent internal modules. Metadata comes from `schemas/dirtyTasks.settings.json`.
All transport, shared UI, capture masking, autosave and navigation protection
use DirtyPlugins. Runtime data and temporary media are excluded from packages.

Use isolated Stash fixtures with synthetic media for attachment/recovery checks.
`?docsCapture=1` masks private paths and media in the interface.

## License

MIT; see [LICENSE](LICENSE). FFmpeg is provided by the host and is not bundled.
