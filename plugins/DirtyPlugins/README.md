# DirtyPlugins

DirtyPlugins provides the shared runtime and settings used by plugins in
this repository. It is installed automatically as a dependency when a Dirty
plugin is installed from the package source; on its own it adds only a section
to Stash's **Settings**.

The hub is written as TypeScript modules and focused TSX components under
`src/`. Contributors must build first and install from
`.build/plugins/DirtyPlugins/`; the raw source directory is not installable.
Stash loads one `dirtyPlugins.js` bundle using its own React instance. Settings
and storage stay compatible. The public API exposes only what the Dirty plugins
use; pre-1.0 developer-build APIs such as the HTM `react.html` tag are gone.

![DirtyPlugins General tab with the suite theme selector and database backup](../../docs/images/dirty-plugins-general.png)

DirtyTasks uses this hub for its rule settings, native scene-filter editor,
run journals, and attachment progress. Encoding refresh scans are
identified through the shared backend so they do not trigger another automatic
organization run. The package also provides the server program every Dirty plugin runs,
`dirty-plugins-hub`, built from the Go module in `native/dirtyplugins/`. It holds the
Windows one; on Linux and macOS the page installs the package for that system. Keep this
folder named `dirtyPlugins`, beside the other plugins, so they can find it.
`THIRD-PARTY-LICENSES.txt` lists the licenses of the code it contains.
For DirtyStats it also asks StashDB, with the API key set in Stash; the
[DirtyStats README](../DirtyStats/README.md#compared-with-stashdb) lists what is sent.

The shared runtime includes the GraphQL client, plugin-configuration helpers,
value coercion, stacked notifications, reusable React settings-card, section,
toggle, icon, and state components, custom settings-panel registration, and
the visual tokens used by the Dirty plugins.

Typed panels can use `DirtyPlugins.react.useSettingsDraft` with callbacks for
loading, normalization, validation, comparison, serialization and saving.
It preserves invalid raw edits, debounces writes, advances the saved baseline
without replacing newer edits, reports dirty state and cancels pending work on
unmount. A failed save blocks further autosaves until explicit retry or reload;
callers own revisions and conflict handling. DirtyTasks lets users reload encoding settings
after a conflict. The hub route owns leave protection through dirty reports.
Ordinary settings on the hub page use the generated limits and options;
specialized editors remain local to their plugins.

## UI contract

The contributor recipes, tokens, dialog layers, native-component boundary,
and capture checklist are in [STYLE.md](STYLE.md).

DirtyRank established the shared visual reference. Use
`DirtyPlugins.react.Button`, `Field`, `IconButton`, `SaveStatus`, `Badge`,
`Metric`, `Pagination`, and `NavAction` for suite-owned controls. Keep content
and interaction details in the plugin. `Field` associates its label, help, and
error with one native input, select, or textarea; use a stable `id` and retain
the user's invalid value until they correct it. `Button` defaults to a
non-submitting button and offers a compact size, a Bootstrap-compatible tone,
and disabled/busy state. `NavAction` renders one link with its accessible name.

The shared CSS owns `--dirty-ui-accent`, `--dirty-ui-emphasis`, status colours,
focus colour, a small spacing scale (`--dirty-ui-space-*`), radii, and the
`.dirty-ui-control`, `.dirty-ui-field`, `.dirty-ui-page-shell`,
`.dirty-ui-table`, and `.dirty-ui-pagination` classes. `.dirty-ui-button`
now owns the rounded shape, regular 2.5rem height, hover movement, and
teal/graphite/amber tones across suite-owned actions. Compact actions are
2rem; mixed toolbars use the regular height. `.dirty-ui-pilot` styles suite-owned
pages. Keep domain colours such as Rank medals and Stats chart
categories separate from save/error status colours. Destructive actions use
warm amber; error messages retain red. Inherit the Stash font.

Use `.dirty-ui-control-row` for a toolbar that places suite-owned selects or
text fields beside buttons. Its controls share `--dirty-ui-control-height`
(2.5rem): selects have compact internal padding and buttons have a larger hit
area. Keep native Stash controls outside this rule, and use the separate compact
number-field treatment where a dense numeric editor needs it.

Use `DirtyPlugins.native.loadComponent(name)` for a lazily exposed Stash
component when the plugin already has a suitable fallback. It shares concurrent
loads and reports unavailable components; it does not replace native performer
cards, scene players, or their theme behaviour. Use
`DirtyPlugins.native.ensureComponents(loadableName, requiredNames)` when one
Stash module registers several components, as the Stats filters do.
`DirtyPlugins.react.Dialog` and `DirtyPlugins.ui.manageDialog` share focus,
Escape, stacked scroll locks, and focus restoration across React and DOM
dialogs. A dialog containing Stash filters uses `allowNativePopup` so a native
popup can take focus. `DirtyPlugins.ui.pickFolder({ title, initialPath, onSelect })`
opens the shared server folder picker over Stash's directory query; a rejected
`onSelect` keeps it open with the error, and capture mode hides folder names. `DirtyPlugins.captureEnabled`
accepts `docsCapture=1`; `captureUrl` carries
capture mode through suite navigation. Capture pages still need opaque covers
for media and private paths before a screenshot is saved.

The suite uses PluginApi React, router, Bootstrap styling and Stash components.
DirtyStats alone bundles ECharts and map data for charts; no chart library is
loaded by the hub or DirtyRank. New shared code has no build step or additional
package dependency. The synthetic `tests/fixtures/dirty_rank_harmony.html` and
`tests/fixtures/dirty_suite_harmony.html` pages compare Rank and suite-wide
controls without loading private data or media.

The **General** tab selects one theme for suite-owned UI across all Dirty
plugins and provides a **Create backup** action for the shared database. The
backup goes to the **Backup folder**: the one you choose with **Browse…**, or
Stash's own backup folder (the database's folder unless **Backup directory path**
is set). While it is Stash's folder, a warning suggests another one, ideally on
an external disk, so a backup survives the loss of Stash's drive. DirtyTasks, if
you have it, saves its backups in the same folder.

**Import a backup…** brings plugins back to how they were in a backup. It lists
the backups in that folder by date, those of DirtyTasks included. **Other
folder…** looks elsewhere, for example in the installed DirtyPlugins folder,
where earlier versions saved their copies. Tick the plugins you want, or
**Everything**. For each one, the settings in the backup replace the current ones:

- DirtyRank also gets its battles back. Battles from before DirtyRank 1.1.4 are
  stored in another way; then only its settings are imported.
- DirtyMultiscreen also gets its saved grids and layouts back.
- DirtyTasks file organization needs your approval again before it runs by itself.
  Encoding runs stay as they are.

The current database is copied to the backup folder first, so you can undo an
import by importing that copy, even for a plugin that had no data yet. If the folder is not available, the copy goes to
the installed DirtyPlugins folder. The backup itself is only read, and Stash's
own data is not part of an import.

Stash's own pages keep the host theme unless DirtyUI is installed.
`DirtyPlugins.theme.defaultKey` is `destijl-dark` (De Stijl Dark). An existing DirtyStats
theme remains effective until a suite theme is saved; unknown values display
De Stijl Dark without rewriting storage. `DirtyPlugins.theme.subscribe` signals
changes to Stats charts, and `currentKey` exposes the resolved choice.
`DirtyPlugins.theme.readRole(root, property)` reads effective CSS variables
without inspecting stylesheet rules, so external Stash theme stylesheets are
safe to use. Stats charts consume these roles for semantic chrome while their
categorical palettes remain Stats-specific.

Choose **De Stijl** in **General → Suite theme** for a geometric light theme
with coral and blue blocks, grey surfaces, charcoal dividers, square controls,
and solid offset shadows.

**De Stijl Dark** keeps the same geometry with charcoal surfaces and light
text. Both variants are available in the shared Suite theme selector.

Choose **StockStash** to make the suite look like Stash itself: the same slate
surfaces, flat blue and red buttons, sunken fields, underlined tabs and
monochrome navigation icons as Stash's default interface.

Every suite theme has its own navigation icons for DirtyPlugins, DirtyStats,
DirtyMultiscreen and DirtyRank.

DirtyPlugins also owns `dirty_plugins.sqlite3`, the shared WAL-enabled database
for high-frequency plugin data that should not trigger Stash entity-update
hooks. Runtime database and WAL files are excluded from plugin packages and
remain in the installed DirtyPlugins directory across ordinary updates.

The database is also the authoritative settings store for DirtyFileExtractor,
DirtyMultiscreen, DirtyTasks, DirtyRank, DirtyStats, DirtyCaptions, and DirtyUI.
The Stash manifests retain setting definitions so the shared hub can render
typed controls, but Stash's plugin
configuration values are not read or written by Dirty plugins.

Managed settings tabs include General, DirtyFileExtractor, DirtyMultiscreen,
DirtyTasks, DirtyRank, DirtyStats, DirtyCaptions, and DirtyUI. DirtyRank uses
a custom hub panel for its boxes, categories, Glicko-2 parameters, and guarded data
tools; DirtyTasks uses one for its rules, previews, and runs, and DirtyUI one for its
looks and card previews.

DirtyCaptions uses standard autosaving controls for embedded-caption loading,
automatic display, preferred language, caption-index maintenance, and optional
refresh after Scan. Its tab opens directly at
`/plugins/dirty-plugins?plugin=dirtyCaptions`.
The shared database also stores the persistent file-ID map, Stash content hashes,
sizes and modification times, index status, pending checks,
and the index-worker lease. Filterable caption flags are published to three
plugin-owned scene custom fields using partial updates. Subtitle text is extracted on demand
and remains in memory; it is not saved in the shared database or beside media.
Normal refreshes skip known unchanged media before file access. Forced refreshes
bypass the map and retry all files.
`registerSettingsAddon(pluginId, component)` adds controls below standard
settings without replacing the hub's debounced saving or validation. DirtyCaptions
uses it for index progress and refresh/stop actions.
`registerSettingControl(pluginId, settingNames, component)` draws several standard
settings as one control where the first of them would be; its changes save like
the fields they replace. DirtyMultiscreen uses it to show the buttons on its screens.
See the [DirtyCaptions guide](../DirtyCaptions/README.md) for filtering, playback and format
support.

The settings are the **Dirty Plugins** section of Stash's **Settings**. The Dirty
Plugins button in the Stash header opens it too, and so does a managed plugin's
card under **Settings → Plugins**. Each installed
plugin has its own tab, and the link from its card opens that tab directly.
On Stash's main Plugins page, the Dirty plugin setting cards are kept together
in a stable shared-hub-first order without changing other plugins' order.
Standard settings and DirtyRank's custom settings save automatically shortly
after a control changes. Pending or invalid values remain visibly marked and
are protected by confirmation when the page is closed, refreshed, or left
through an in-app link. DirtyTasks deliberately keeps its explicit preview and
confirmation workflow because its strategy can move and rename files.
The direct URL is `/plugins/dirty-plugins`, which leads to the section. Stash
opens only its own sections by address, so this one uses the address of
**Interface** and names the plugin: `/settings?tab=interface&plugin=dirtyPlugins`.

When Nav Hub is active, enable **Group Dirty Plugins in Nav Hub** on the
**General** tab to move visible Dirty Plugins buttons into its **Plugins**
menu. The option is off by default. Use Nav Hub's **Manage** controls to
restore individual buttons to the Stash header. [Nav Hub integration guide](https://github.com/xlxil/stash-plugins/tree/main/plugins/NavHub#integration-api)

## Debug logging

The hub installs a shared browser-side debug log used by every Dirty plugin.
Console logging is off by default. Enable it with
`localStorage.setItem("dirtyPluginsDebug", "1")` and reload the page when
troubleshooting; `window.__dirtyPluginsDebug = true` mirrors new entries to the
console on the current page only.
Console lines are prefixed `[DirtyPlugins]`, and the full log is available at
`window.__dirtyPluginsDebugLog` and through `dirtyPluginsDumpDebugLogs()`. It
always records plugin lifecycle events and shared GraphQL requests. Route and
patch registrations, every patch invocation on ordinary Stash pages and
uncaught page errors are recorded only when debugging was enabled while the
page loaded, so normal browsing is not instrumented. Set
`window.__dirtyPluginsDebug = false` or
`localStorage.setItem("dirtyPluginsDebug", "0")` to silence the console; the
in-memory log keeps collecting. Stash's Troubleshooting mode disables all
plugin JavaScript, so no logs appear while it is active.

Each plugin registers through `DirtyPlugins.registerPlugin(pluginId, setup)`.
The hub runs a plugin's setup once per page, ignores a reloaded bundle and
reports a failed registration once as `[<pluginId>] registration failed` in the
console.

The hub logs through Stash's plugin log protocol as
`[Plugin / DirtyPlugins]`, recording a `started`/`finished` pair (mode and
elapsed milliseconds) for every operation. Set **Settings → General → Log
level** to `Debug` and open **Settings → Logs** to read it. The other plugins
log the same way under their own names.

## Screenshot

![Dirty Plugins shared settings hub showing DirtyMultiscreen settings](../../docs/images/dirty-multiscreen-settings.png)

The hub gives every installed Dirty plugin its own tab and consistent settings
layout. This capture shows DirtyMultiscreen's standard typed settings; DirtyRank,
and DirtyTasks render custom panels in the same page.

For a manual installation, copy the staged directory alongside the other Dirty
plugin directories and reload plugins in Stash.

## License

DirtyPlugins is distributed under the [MIT License](LICENSE).
