# DirtyPlugins release notes

Newest first. Each GitHub Release of DirtyPlugins uses the entry that names its version.

- **DirtyPlugins 1.2.8:** undo works in DirtyRank after you disable a category.
  - Undoing a DirtyRank verdict no longer fails when its category or box has been disabled since.
  - Without a destination folder, DirtyFileExtractor now says where to choose one.

- **DirtyPlugins 1.2.7:** DirtyTasks keeps originals and backups you may still need, and undoing an import is complete.
  - **Delete all old files…** in DirtyTasks leaves an original when its repaired file may lack something it holds. Repairs
    that add a copy are judged like those that replace the original. This counts for repairs made from now on; copies
    added by earlier repairs carry no such mark.
  - When a DirtyTasks backup finds no scrapers but an earlier backup in the folder has them, no older backup is deleted.
  - Importing the copy made before an import also brings back a plugin that had no data yet, such as on a new
    installation. Until now the imported battles, grids and settings stayed.

- **DirtyPlugins 1.2.6:** the plugins start on a NAS whose shared folders use access lists.
  - On some of them every Dirty plugin stopped with "dirty-plugins-hub in Stash's plugins folder is not executable",
    although the system could run that file.
  - If the program did lose its execute permission, DirtyPlugins restores it, as long as Stash owns the file.

- **DirtyPlugins 1.2.5:** import a backup, and the scene filter window works again.
  - **Import a backup…** in the **General** tab brings plugins back to how they were in a backup, either a DirtyTasks
    backup or one made with **Create backup**. You choose the plugins, and the current database is copied first.
  - You choose the **Backup folder** in the **General** tab, also for the backups of DirtyTasks. Until you choose one,
    **Create backup** saves in Stash's own backup folder instead of the DirtyPlugins folder, and a warning says so.
  - In the DirtyTasks settings, **Use filter** could not be clicked, so the filter of a rule could not be changed.
  - Every window with Stash's filters now has the same look: the search, saved filters, the filter button and the
    filters in use.
  - The settings have no subtitles under plugin names and section titles any more.
  - The tabs of the plugins are in alphabetical order, after **General**.

- **DirtyPlugins 1.2.4:** DirtyFileExtractor can extract a scene titled "NUL" on Windows.
  - Windows keeps a few names, such as NUL, for devices and refuses a folder with that name. With
    **Create a folder for each item** on, the folder is now named after the scene's ID instead, for example `scene-12`.

- **DirtyPlugins 1.2.3:** settings inside Stash's own Settings, and a new default theme.
  - The settings of all Dirty plugins are now the **Dirty Plugins** section of Stash's **Settings**, with a tab for each
    plugin. The button in the header opens it, and existing links still work.
  - **De Stijl Dark** is the new default theme. If you never chose a theme, yours changes from Midnight to De Stijl Dark.
    To go back, choose **Midnight** as the **Suite theme** in the **General** tab.
  - The De Stijl header icons no longer have a frame.
  - Stash's log is quieter: the lines for each call to the server program appear only at the log level **Debug**.

- **DirtyPlugins 1.2.2:** the download is 5.6 MB instead of 26.9 MB.
  - Stash stops a download after 10 seconds, so the large package could fail on a slower connection.
  - On Linux and macOS, refresh the Stash page once after this update. DirtyPlugins then installs the server program for
    your computer by itself, a second download of about 5 MB. Until then, Dirty tasks and actions after a Scan do not
    run.
  - Stash lists four new packages, such as **DirtyPlugins for Linux (ARM)**. You never need to select one.
  - If you install plugins by hand on Linux or macOS, add the package for your system too. See
    [Manual installation](../../README.md#manual-installation).

- **DirtyPlugins 1.2.1:** DirtyStats can compare your library with StashDB.
  - The server program asks StashDB for the DirtyStats 1.2.1 statistics that need it, with the API key you set in Stash. The
    key never reaches the browser.
  - Answers are kept for a day, so opening a page again is quick.

- **DirtyPlugins 1.2.0:** one built-in server program replaces Python.
  - Python is no longer needed. DirtyPlugins now includes the program that does the
    server work, for Windows, Linux and macOS.
  - For this update, install the new version of DirtyPlugins and of every other
    Dirty plugin you use, then hard-refresh Stash (Ctrl+F5).
  - Settings and other server calls answer several times faster.
  - On Windows, an update cannot replace the program while a task runs. If
    DirtyPlugins disappears, install it again; your settings are kept.
  - The hub serves DirtyStats source capacity and DirtyMultiscreen saves, using the existing shared database.
  - The filter dialog keeps criteria visible when a theme hides them and tells
    you when an empty filter matches every scene.
  - Choosing a saved filter no longer triggers the warning about leaving with
    unsaved settings.
  - If Stash cannot start the shared executable, plugin calls report the
    filename and recovery steps without showing private server paths.
  - An open tab can detect a missing hub after an interrupted update.
  - A plugin's settings page comes from that plugin's own package. A package too old to include one keeps its saved
    values and asks you to update it.
  - The first start after a new installation no longer reports "database is locked".

- **DirtyPlugins 1.0.27:** Dirty plugins read their settings with one shared request.
  - Plugins share one settings read without the package definitions that only the settings page needs. It is read
    again after a save or a configuration change, and when the tab was hidden.
  - The shared backend loads its HTTP client only when it calls Stash, so short requests start faster.
  - DirtyRank's box filter dialog shows only the search, saved-filter and filter controls, like its leaderboard filter.

- **DirtyPlugins 1.0.26:** DirtyMultiscreen autosaves now appear in the Stash log only when they fail.
  - The shared backend can skip routine start and finish messages for selected operations. Manual grid and layout saves still appear in the log.

- **DirtyPlugins 1.0.25:** the settings hub shows DirtyMultiscreen's screen buttons as clickable buttons and describes the chosen scene order.
  - A plugin can draw several of its settings as one control of its own, which saves like ordinary settings. DirtyMultiscreen uses it for **Buttons on every screen**.
  - Each choice of a list setting can have a description of its own, shown in place of the setting's description while that choice is selected.

- **DirtyPlugins 1.0.24:** the settings hub shows DirtyMultiscreen's TV mode under Playback.
  - The duration uses the same numeric control and autosave as marker length.
  - Shared action menus support submenus and controls such as the DirtyMultiscreen grid picker.
  - The settings form reads defaults, bounds and sections from each installed plugin's package. Schema changes can ship with that plugin.
  - The hub keeps older installed plugins' settings editable and uses their saved values automatically during the transition.

- **DirtyCaptions 1.0.11, DirtyFileExtractor 1.0.8, DirtyPlugins 1.0.23 and
  DirtyTasks 1.0.14:** when Stash's FFmpeg and FFprobe paths are empty, the
  plugins find the same programs Stash uses: in its configuration folder, on
  PATH, or in `~/.stash`. Captions, encoding and marker clips no longer fail
  when Stash relies on the FFmpeg it downloaded itself.

- **DirtyPlugins 1.0.22:** the settings page shows DirtyMultiscreen's new
  **Move and resize screens without edit mode** and **Snap edges when
  resizing** under Grid. Setting descriptions no longer say whether a toggle is
  enabled or disabled by default.

- **DirtyPlugins 1.0.21:** fixed the native scene search toolbar under themes
  such as Refract. The controls wrap inside the search dialog and the theme's
  toolbar background no longer covers the backdrop.

- **DirtyPlugins 1.0.20:** Stash's own scene search, saved filters and Filter
  button are available inline as `DirtyPlugins.react.NativeSceneFilter`, which
  DirtyMultiscreen's search uses. The scene filter dialog keeps hiding Stash's
  list controls under themes that restyle them, and hides Stash's floating
  pagination bar.

- **DirtyPlugins 1.0.19:** the server folder picker is shared by the suite as
  `DirtyPlugins.ui.pickFolder`. DirtyFileExtractor's destination and DirtyTasks'
  backup folder use it.

- **DirtyPlugins 1.0.18:** the **General** tab offers optional grouping in Nav
  Hub's **Plugins** menu when Nav Hub is active.

- **DirtyMultiscreen 1.0.24 and DirtyPlugins 1.0.17:** the header button plays
  the list another plugin's page announces through a `stash-scenes:context`
  event, such as Cherry Pick's For you, in that plugin's own order when it asks
  for one (see [For plugin authors](../../README.md#for-plugin-authors)). Search and the
  performer buttons stay inside the list. The new Advanced settings choose
  whose lists play and how many items one list may hold. The button also
  launches from tag lists, tag selections and tag pages. **Total screens** is
  empty by default and fills every grid cell. When every other scene is already
  on a screen, Next moves on and repeats one. Every settings tab except
  DirtyRank's and DirtyTasks' has a **Reset to defaults** button.

- **DirtyMultiscreen 1.0.23 and DirtyPlugins 1.0.16:** a performer button loads
  that performer's scenes in the session's sort and moves to the next one, which
  is much faster on large libraries, and "No other scenes" clears after a
  second. Each button is a dark pill with the portrait and a Next icon beside it.
  The title, search and performer buttons show and hide with the player's
  control bar. **Show performer next-scene buttons** in the Navigation settings
  turns the portraits off. Documentation capture blurs video frames instead of
  covering whole screens, so the player controls stay visible.

- **DirtyPlugins 1.0.15, DirtyStats 1.0.13, DirtyRank 1.0.10 and DirtyMultiscreen
  1.0.21:** the new **StockStash** suite theme makes the suite look like Stash
  itself, with its slate surfaces, flat blue and red buttons, sunken fields and
  underlined tabs. Every suite theme now has its own navigation icons: De Stijl
  Dark keeps the previous ones and De Stijl uses light versions of them. A Stash
  theme that sizes navbar icons itself keeps that size. In DirtyStats, **Age at
  scene** now counts scenes instead of performers and shows native scene cards.

- **DirtyStats 1.0.12, DirtyRank 1.0.9 and DirtyPlugins 1.0.14:** the new **Scenes
  per studio** statistic is a multi-level pie chart with up to four levels of
  studios, as a page and a dashboard widget. Click a segment to zoom into a studio
  and show its scenes. **Tag DNA** has a **View** choice beside the treemap: a **Bar
  chart** of average rating colored by scene count, and a **Cluster plot** that
  groups tags appearing on the same scenes. The entries of the DirtyStats page menu
  and the DirtyRank leaderboard menu are real links, so they can be opened in a new
  tab or window.

- **DirtyPlugins 1.0.13:** the package list says that DirtyPlugins is the required
  runtime and adds only a settings link on its own, and it shows every plugin's
  full description instead of cutting longer ones off after the first line.

- **DirtyMultiscreen 1.0.20 and DirtyPlugins 1.0.12:** the new **Avoid the same
  scene on several screens** setting, enabled by default, starts every screen on
  a different scene and skips scenes already playing on another screen when a
  screen moves forward. Going back and search results never skip, so the same
  scene can still play on several screens on purpose. It is greyed out while
  **Split scenes between panes** is on, where screens never share a scene. A
  shuffle button beside the close button reshuffles every screen: its menu
  lists the scene orders with the current one checked, and choosing another
  order also saves it as the **Scene order** setting.

- **DirtyMultiscreen 1.0.18 and DirtyPlugins 1.0.11:** the DirtyMultiscreen
  settings tab is grouped into Grid, Scenes, Playback and Navigation, with
  shorter descriptions. **Spread performers and studios** is greyed out while
  **Keep the list order** is selected, where it has no effect. Saved settings
  keep their values.

- **DirtyMultiscreen 1.0.17 and DirtyPlugins 1.0.10:** **Scene order** replaces
  the **Random scenes** switch with seven orders: Random, Fewer repeats, Favour
  unwatched scenes, Favour high ratings and O counts, Favour recently added
  scenes, Mix favourites with unwatched scenes, and Keep the list order. The new
  **Spread performers and studios** setting, enabled by default, keeps scenes
  that share a performer or studio apart in a pane and across split panes.
  Random stays the default.

- **DirtyStats 1.0.10, DirtyMultiscreen 1.0.16 and DirtyPlugins 1.0.9:** the
  DirtyStats and DirtyMultiscreen tabs of the Dirty Plugins settings can hide
  their buttons from the Stash header. A button disappears or returns as soon
  as the setting changes, and its pages stay reachable by URL. A hidden
  DirtyMultiscreen button no longer counts scenes in the background.

- **DirtyPlugins 1.0.8:** a settings button with the suite's navigation colors
  opens the Dirty Plugins settings from the Stash header. It always follows the
  other Dirty plugin buttons and can be hidden in **General**.

- **DirtyPlugins 1.0.7:** autosaved settings no longer leave **Unsaved
  changes** showing after a successful save.

- **DirtyTasks 1.0.0, DirtyPlugins 1.0.6:** DirtyTidy and DirtyCompactor are now one
  plugin with organization, encoding and tag updates. Resize/Reencode add a
  validated alternate file to the existing scene and keep the original primary
  file. Media deletion and output review are removed. Settings migrate once;
  old Delete rules are retired, pending trial outputs are discarded, and a new
  preview is required before enabling automation. Upgrade instructions are in
  [DirtyTasks](../../plugins/DirtyTasks/).

- **DirtyPlugins 1.0.5:** backups use unique names and exclusive creation, preventing
  same-second collisions and accidental replacement of an existing backup.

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
