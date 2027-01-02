# DirtyMultiscreen release notes

Newest first. Each GitHub Release of DirtyMultiscreen uses the entry that names its version.

- **DirtyMultiscreen 1.2.6:** switching whether screens move without edit mode no longer reloads
  the scenes that play.

- **DirtyMultiscreen 1.2.5:** pause every screen at once, and arrange the buttons your way.
  - A new button at the top right pauses every screen, then starts them all.
  - In the Navigation settings, drag the buttons on every screen into the order you like. The buttons at the top right
    have a row of their own there, to hide, show and order them too.
  - A new button moves a screen to the next scene from the same studio. It shows the studio's logo and is off by default.
    Drag it to another screen to play all the studio's scenes there.
  - **Keep one audio on**, in the Playback settings and menu, mutes the other screens when you turn one screen's sound on.
    It is off by default.
  - A screen's buttons no longer change before its next video is ready.

- **DirtyMultiscreen 1.2.4:** videos with sound no longer start paused, and a double-click evens out two screens.
  - After a refresh, a browser that blocks sound left your screens with sound paused. They now start muted, with a **Turn
    on sound** button for five seconds. A click or key press later turns the sound on too.
  - The **?** beside that button explains the browser setting that lets your screens always start with sound.
  - Double-click the edge between two screens to give both the same size. On a corner, it does so for both edges.
  - **Next** and **Previous** are off while a screen's video loads, so extra clicks no longer skip videos.

- **DirtyMultiscreen 1.2.3:** play scene lists that use another plugin's filters.
  - A Scenes page filtered or sorted by another plugin, such as Stash Curator's **Curator Lane** and **Curator Appeal**,
    now opens in DirtyMultiscreen, and the header button counts its scenes. Before, it failed with "Stash returned HTTP
    400".
  - With **Scene order** on **List order**, the screens play the plugin's own order.
  - These filters do not work yet in a screen's search or in a link dropped on a screen.

- **DirtyMultiscreen 1.2.2:** drag a performer from one screen to another.
  - Drag a performer button at the top of a screen onto any screen to play all that performer's scenes there. The arrows
    open them on a new screen, as with a card from another Stash tab.

- **DirtyMultiscreen 1.2.1:** screens keep their places when a scene changes.
  - With **Fit videos** on, a screen that plays a video of another shape changes size but stays where it is. Before,
    a small difference in shape could move several screens.
  - The grid still rearranges when another arrangement fits clearly better or gives much more even screens.
  - Opening, closing or moving a screen, and resizing the window, pick the best arrangement as before.

- **DirtyMultiscreen 1.2.0:** drag scenes, performers and whole screens onto your screens, change videos without a black
  gap, present in full screen, and no Python needed.
  - Drag a scene, performer, studio, tag, group or marker from another Stash tab onto a screen: hold it over the
    Multiscreen tab until the browser shows it, then drop it. An arrow opens it on a new screen, and the play icon plays
    it on the screen under the pointer.
  - A performer, studio, tag or group brings all its scenes as the screen's queue. A scene brings the list you dragged it
    from, so Previous and Next follow that list.
  - Drag a screen's picture, or its scene button, to a Multiscreen in another tab or window to move the whole screen
    there with its queue, position, crop and rotation. The swap icon trades the two screens, and **Ctrl** (**Option** on a
    Mac) copies instead of moving. A small picture with the title follows the pointer.
  - **Ctrl+Z** and **Ctrl+Y** cover drops, and **Ctrl+Z** cancels a card that is still loading.
  - Each tab keeps its own screens and grid size when you reload it. Before, two open Multiscreens overwrote each other's
    session. A new tab continues the session saved last, in that session's grid size.
  - When you open Stash over HTTP/2 or HTTP/3, a screen keeps its video until the next one can play, with a small spinner
    meanwhile. After five seconds it changes anyway: **Longest wait for the next video** in the Playback settings sets
    that time, and 0 changes videos at once. Plain HTTP works as before, because its few connections are needed for the
    videos on show.
  - **Presentation mode** in the player's menu goes full screen and hides the buttons, the player controls and a resting
    mouse pointer. **Esc** leaves it.
  - Holding a finger on a screen for half a second opens its options on phones and tablets, with the setting now called
    **Right-click or long-press a screen for its edit options**. A screen too small for the list shows only the icons.
  - Python is no longer needed. DirtyPlugins now includes the program that does the
    server work, for Windows, Linux and macOS.
  - For this update, install the new version of DirtyPlugins and of every other
    Dirty plugin you use, then hard-refresh Stash (Ctrl+F5).
  - Saved grids, autosaves and layouts use DirtyPlugins directly and keep their existing data.
  - If DirtyPlugins is missing or disabled, one notice explains how to restore it.

- **DirtyMultiscreen 1.1.7:** undo a screen that grew the grid.
  - **Ctrl+Z** takes back **Add a screen** when it grew the grid, and a layout that grew it, as one step: the grid shrinks back while the other screens keep playing. **Ctrl+Y** grows it again, with the new screen's video.
  - Growing the grid no longer clears the undo history. Choosing another grid size in the menu still does, as do reloading and opening a saved grid.

- **DirtyMultiscreen 1.1.6:** save and reuse screen layouts, undo screen changes, take a screenshot of every screen and get a warning when Stash stops responding with many screens open.
  - **Saved grids → Layouts** saves screen positions and sizes separately from the videos. Apply a layout while your videos keep playing. The player asks before adding or closing screens. You can search, rename, overwrite and delete layouts.
  - **Ctrl+Z** undoes a screen change. **Ctrl+Y** or **Ctrl+Shift+Z** redoes it. You can undo applying a layout if it did not grow the grid.
  - It covers swapping, moving or docking a screen, resizing, closing a screen or opening one again, returning a custom grid to its preset, and a screen's flip, rotation, loop, fill, zoom and crop.
  - Each drag of a divider, corner or picture is a change of its own. The notches of one turn of the wheel are one zoom.
  - A flip, rotation or crop of a video the screen no longer plays is passed over, and text fields keep their own undo.
  - Changing or growing the grid clears the undo history, as does reloading or opening a saved grid.
  - With more than five screens open over HTTP/1.x, the player checks whether Stash responds. If the check times out, a dismissible warning links to the [HTTP/2 setup guide](../multiscreen-connection-limit.md).
  - The player autosaves at most once every 30 seconds during playback and immediately when you hide the tab or close the player. With DirtyPlugins 1.0.26, only failed autosaves appear in the Stash log.
  - **Screenshot** in the player's menu downloads one JPEG of every screen's current frame, each where and as the screen shows it, with its crop, zoom, rotation and flips. Controls and captions are left out, and a screen still loading stays black.
  - Each address you open Stash at, such as a reverse proxy and `localhost`, keeps its own grid size. Choosing 4 x 4 at one address no longer spreads the other address's layout over 16 screens. A session saved under another grid size keeps its queue but opens every screen in its own place.
  - With the player open in two tabs, a setting changed in one no longer stops the other from saving its own changes until it reloads.

- **DirtyMultiscreen 1.1.5:** choose which buttons every screen shows, skip videos another screen has already played, and resize from corners.
  - **Buttons on every screen** in the Navigation settings shows the scene page, performer, search and O buttons as they look on a screen. Click one to hide or show it on every screen. It replaces **Show performer next-scene buttons**, and your choice there carries over.
  - **Show the O button for every screen** in the Navigation settings hides or shows the drops button at the top right.
  - **Skip videos already seen on another screen**, on by default and also **Skip seen videos** in the Playback menu: Next, the end of a video and TV mode skip every video another screen has played in this session. Previous returns to the videos the screen itself played, and a screen that reaches the end of its list starts over. A reload keeps what each screen has seen and where it started over.
  - Drag a screen's corner to move both edges that meet there at once.
  - **Add screen** in the right-click menu opens the new screen on the side of the clicked screen nearest the pointer, shown by an arrow, instead of always to its right.
  - Performer buttons and search results move the screen to the chosen scene's own place in its queue, so Previous and Next play the videos around it there.
  - **Fit videos** is its own option in the player's menu, after Grid, instead of inside the Grid submenu.
  - The header button plays a list that any plugin announces. The **Lists from other plugins** setting and the Advanced section are gone.
  - The **Scene order** setting describes the order you have chosen.

- **DirtyMultiscreen 1.1.4:** the right-click screen menu adds a screen beside the one you clicked, and Fill works on single screens under Fit videos.
  - **Add screen**, above **Close screen**, opens the screen **Add a screen** would open, always to the right of the clicked screen, which it splits in half. The grid becomes Custom.
  - TV mode left the right-click menu. It stays in the Playback menu and settings.
  - Fill can be turned off on one screen while Fit videos is on, so that screen shows its whole picture.
  - Like Loop scenes, Fit videos shows a dash while only some screens fill. Choosing it when off or mixed makes every screen fill, and choosing it when on stops every screen filling.

- **DirtyMultiscreen 1.1.3:** in TV mode each video plays up to 10% shorter or longer than the TV mode duration, so the screens do not all change together.

- **DirtyMultiscreen 1.1.2:** TV mode advances each screen after a set amount of playback time.
  - The player menu brings together grid and screen controls, saved grids, reshuffling, and playback settings.
  - Toggle it in Playback settings, the player's Playback menu, or the screen's right-click menu.
  - Set the duration in Playback settings. It defaults to 30 seconds and accepts 10 to 600 seconds.
  - **Start a new queue** in a screen's search lets it use its own catalog results, including when the grid was launched from a selection or markers.
  - Scene search keeps a fixed dialog height and adds **Shuffle** and **Random scene** for matches across pages.
  - DirtyMultiscreen ships the definition for its settings tab, including its defaults and bounds.

- **DirtyMultiscreen 1.1.1:** saved A/B loops, a usable saved-filter menu in
  search, and launches from DirtyRank battles.
  - **A/B loops are saved.** An A/B loop set with the player's own controls or
    its L key stays with the scene the screen is playing, in the session,
    autosaves and saved grids, and returns when they open. Like the position,
    it is forgotten when the screen moves to another scene.
  - **Saved filters in search.** Stash's saved-filter menu opens above the
    scene search instead of behind its shade, also with themes such as Refract.
  - **Clearer search help.** The search says that its filter narrows the
    results only: the scene you choose plays on that screen, which then
    continues its own queue.
  - **Launch from DirtyRank battles.** The header button opens scenes from
    current DirtyRank battle previews in left-to-right order. DirtyRank is
    accepted under the default **Known plugins only** setting.

- **DirtyMultiscreen 1.1.0:** wheel zoom on cropped pictures, Fit videos
  without margins, and a see-through Saved grids with a search.
  - **Zoom with the wheel.** When Fill or Fit videos crops a picture, scroll
    over it to zoom in toward the pointer, up to 8×, and back out. The
    middle-button drag moves the zoomed picture, and a middle click shows the
    whole centre again. The zoom belongs to the video, like the crop, and is
    kept in the session and saved grids.
  - **Fit videos fills the window.** The packed screens always cover the whole
    window, each picture cropped to its screen, so dragging a divider no longer
    makes the screens jump out to the edges.
  - **Search saved grids.** With more than five saved grids, a search field
    below the autosaves shows those whose name holds every word you type, in
    any order. Only the saved grids scroll, so the search stays in view.
  - **See-through Saved grids.** The dialog lets the screens show behind it
    under a lighter shade, blurred where the theme allows it.

- **DirtyMultiscreen 1.0.30:** a right-click menu of screen options, search
  choices that play at once, screen headers that hide like the main buttons,
  and launches from groups.
  - **Right-click a screen for its edit options.** Enable this Grid setting
    to open a menu of one screen's picture options at the pointer during
    playback: flip, rotate, loop, fill and close, each with its icon and name.
  - **Search choices play at once.** A chosen result plays right after the
    screen's current scene, like a performer's next scene, instead of being
    looked up in the session page by page. That lookup could stay on "Finding
    scene in session…" while the other screens' videos held the browser's
    connections to Stash. Next and Previous then continue the screen's own
    queue.
  - **Screen headers hide like the main buttons.** Search and the performer
    portraits, and the scene link and O button, each show while the mouse is
    near them and hide three seconds after it leaves. Keyboard focus and edit
    mode keep them, and a touch shows them for three seconds.
  - **Groups.** The header button launches from a group page, the groups list
    and selected groups, and plays the groups' own scenes. With **Keep the
    list order**, one group plays in its own scene order.

- **DirtyMultiscreen 1.0.29:** dividers, a docking guide, moving screens
  without edit mode, cropped pictures you can move, and controls that always
  fit their screen.
  - **Dividers.** Drag the line between screens to resize the two parts it
    separates. Long dividers move several screens together, and the line snaps
    at eighths of its split; once snapped it takes a longer pull to leave.
    **Shift** resizes freely, and the new Grid setting **Snap edges when
    resizing** turns snapping off.
  - **Docking guide.** Dragging a screen shows a swap icon and arrows on the
    screen under the pointer and at the window's edges. Drop on the swap icon
    to trade places, or on an arrow to dock beside a screen or along an edge.
    A preview shows where the screen lands, and arrows that would only trade
    places are left out. The edit controls make way while a screen is carried.
  - **Move and resize screens without edit mode.** A new Grid setting lets
    you drag a screen's picture and the edges between screens at any time.
    Only the pointer changes over an edge, and a plain click still reaches the
    player.
  - **Fit videos** keeps a custom layout's panes and fills each one, cropping
    without stretching.
  - **Move a cropped picture.** When Fill or Fit videos crops a picture, drag
    it with the middle mouse button to choose the part on show; a middle click
    centres it again. The choice belongs to the video and is kept in the
    session and saved grids.
  - **Controls stay visible.** The player always takes its screen's shape, so
    the control bar no longer slips below wide screens where Refract gives
    smaller windows a 16:9 player. Narrow screens get slimmer buttons, and the
    bar wraps onto another row only when the buttons do not fit.
  - **Saved grids** is a compact list with one line per grid: its name, size
    and date.
  - **Untitled scenes** are named by their file, as in Stash, in the search
    and on each screen.
  - Setting descriptions no longer say whether a toggle is enabled or disabled
    by default.

- **DirtyMultiscreen 1.0.28:** the X at the upper-right corner of each screen's
  edit controls is smaller.

- **DirtyMultiscreen 1.0.27:** resizable grids and fixes for marker and performer navigation.
  - **Custom layouts.** Drag a shared edge to resize a screen or span several
    rows or columns. The layout survives reloads and saved grids. Fit videos
    keeps the video shapes and shows only handles that can move screens.
  - **Add or remove screens.** The red minus closes a screen while the others
    keep playing. The plus restores the last closed screen and its playback
    position, or adds a screen when none are closed.
  - **Screen controls.** The scene link and O counter sit on the right.
    Overlay buttons and performer portraits share one circular size, and
    reshuffle has a matching border. The X sits at the upper-right corner of
    each screen's edit controls. The main toolbar stays visible in edit mode.
  - **Marker seeking.** Scrubbing past a marker's end keeps playing from the
    chosen time. Returning before the end restores normal marker playback.
    Saved positions beyond the end resume there too.
  - **Performer navigation.** Clicking a co-performer in a performer-filtered
    scene list finds shared and solo scenes while keeping other filters.
  - **Search dialog.** The native toolbar wraps inside the dialog under themes
    such as Refract. This uses the shared fix in DirtyPlugins 1.0.21.

- **DirtyMultiscreen 1.0.26:** a slimmer screen header and Stash's own search.
  - **Scene link:** an icon opens the scene page in a new tab instead of the
    scene title, which is now its tooltip.
  - **Search:** each screen's search uses Stash's own search box, saved
    filters, Filter dialog and sort, limited to the session. Lists and
    selections follow the chosen sort too.
  - **O per scene:** a drop button after the performers adds one O to that
    screen's scene only.
  - **Performer buttons:** smaller round portraits with the Next mark on their
    corner.
  - **Top right:** the button that adds an O to every visible scene shows
    several drops, and the top-right buttons fade after three seconds without
    mouse movement unless hovered.

- **DirtyMultiscreen 1.0.25:** edit mode, saved grids and autosaves.
  - **Edit mode:** the grid button opens it. Each screen can be flipped,
    rotated, looped or filled, and screens swap places by click or drag
    without stopping playback.
  - **Grid picker:** squares under the main buttons choose a grid of up to
    6 x 6, and every cell plays.
  - **Fit videos:** shapes each screen to its video and packs the screens into
    the window. It's on by default and is in the settings as **Fit screens to
    videos**.
  - **Saved grids:** keeps named grids with every screen's scene, position,
    sound and picture in the shared database, so they work from any browser.
  - **Autosaves:** your last grids are saved automatically as Autosave 1, 2 and
    so on, newest first. **Autosaves to keep** sets how many (5 by default);
    naming one keeps it for good.
  - **Changed:** rows, columns and **Total screens** are no longer on the
    settings page; edit mode chooses the grid instead.
  - **Fixed:** themes no longer draw a border around each screen.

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

- **DirtyMultiscreen 1.0.22:** each performer has a portrait button with a Next
  icon beside the screen's title and search. Click a portrait to move to another
  scene featuring that performer in the screen's session queue, including across
  pages and wrapping at the end. Tooltips explain the action; missing photos use
  initials. Other screens keep playing, and no-match results preserve playback.

- **DirtyPlugins 1.0.15, DirtyStats 1.0.13, DirtyRank 1.0.10 and DirtyMultiscreen
  1.0.21:** the new **StockStash** suite theme makes the suite look like Stash
  itself, with its slate surfaces, flat blue and red buttons, sunken fields and
  underlined tabs. Every suite theme now has its own navigation icons: De Stijl
  Dark keeps the previous ones and De Stijl uses light versions of them. A Stash
  theme that sizes navbar icons itself keeps that size. In DirtyStats, **Age at
  scene** now counts scenes instead of performers and shows native scene cards.

- **DirtyMultiscreen 1.0.20 and DirtyPlugins 1.0.12:** the new **Avoid the same
  scene on several screens** setting, enabled by default, starts every screen on
  a different scene and skips scenes already playing on another screen when a
  screen moves forward. Going back and search results never skip, so the same
  scene can still play on several screens on purpose. It is greyed out while
  **Split scenes between panes** is on, where screens never share a scene. A
  shuffle button beside the close button reshuffles every screen: its menu
  lists the scene orders with the current one checked, and choosing another
  order also saves it as the **Scene order** setting.

- **DirtyMultiscreen 1.0.19:** opening DirtyMultiscreen without a list (for
  example from the header on the home page) now plays through the whole library
  page by page instead of stopping after the first page, and scene search finds
  any playable scene in the library instead of only the loaded page.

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

- **DirtyMultiscreen 1.0.15:** use consistent native source menus in every pane
  with Refract, restoring each player's speed and projection controls while
  retaining the theme's ordinary styling. The normal scene page is unaffected.

- **DirtyMultiscreen 1.0.14:** keep the source/settings menu visible in right-hand
  video panes, including themes that collapse the native menu width.

- **DirtyMultiscreen 1.0.13:** disabled seek preview thumbnails inside the
  smaller video panes, while retaining the seek bar and time display.

- **DirtyMultiscreen 1.0.12:** native players have independent IDs, preventing
  another screen's duration from appearing on the timebar or affecting streaming
  playback and seeking.

- **DirtyMultiscreen 1.0.11:** restored translucent backgrounds behind each
  screen's scene title and search button, including hover and keyboard focus.

- **DirtyMultiscreen 1.0.10:** choosing a search result moves that screen to the
  scene's position in the session queue. Previous/Next follows its neighbors
  across pages while the other screens keep their positions.

- **DirtyMultiscreen 1.0.9:** title search matches the complete phrase, ignoring
  case and treating punctuation literally, instead of matching individual words.

- **DirtyMultiscreen 1.0.8:** scene search is limited to the current session's
  selection, sampled queue or filters, including later filtered pages. Marker
  results keep their original playback ranges.

- **DirtyMultiscreen 1.0.7:** apply starting positions after the native source is
  playable, avoiding pending seeks during transcoding fallback. Marker boundaries
  use the native full-scene clock, including transcoding offsets.

- **DirtyMultiscreen 1.0.6:** each screen has a scene search. Choose a scene from
  the full library without interrupting other screens; Next/Previous returns to
  that screen's existing queue.

- **DirtyStats 1.0.6, DirtyRank and DirtyMultiscreen 1.0.5:** bounded library work.
  - Constellations display at most 5,000 connections, prioritizing a strongest-first
    spanning forest and then strongest remaining links. Counts include hidden links.
  - Rank loads its complete reference population in 500-row pages, coalesces compatible
    requests, and separates settings refreshes from library refreshes. Preferred playback
    uses bounded queries and retains the earliest marker across best-rated scene ties.
  - Multiscreen contextual queues continue in independent pages capped at 240 items.
    Panes share pending requests; explicit selections stay complete; random playback
    uses bounded page permutations. Failed loads retain the current video and can retry.

- **DirtyStats and DirtyCaptions 1.0.6, DirtyRank and DirtyMultiscreen 1.0.5:** frontend responsiveness.
  - Dashboard charts retain their instances and zoom/pan while options change.
    Origin also retains zoom/pan on country, label and theme changes and registers its map once.
    Unrelated edits reuse widget aggregates. Only added or changed datasets load;
    removed requests are cancelled and their data is released. Growth widgets share
    capacity discovery, and full-view forecast selections reuse daily aggregation.
  - Rank reuses category entries and confidence estimates until their population,
    settings, or rating pool changes. Score rebuilds evaluate each rating pair once,
    preserving tied scores and the existing formula.
    Accepted votes retain comparison sums and replace only changed performers'
    contributions; larger updates and snapshots rebuild the affected scores.
    Cold comparisons reuse one shifted weight per rating and yield between bounded
    batches. Overall leaderboards and native sorting wait for complete scores;
    changes cancel obsolete calculations, and ordering calculates each overall value once.
  - Advancing a Multiscreen pane retains other panes' marker and audio subscriptions.
    Embedded captions load silently in every native player, including Multiscreen panes.
    Slow caption status polls remain visible without overlapping requests, and successful
    polling clears recovered errors.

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

- **1.0.1 for all plugins, DirtyStats 1.0.2:** minified release bundles without
  inline source maps, and DirtyStats loads only the ECharts modules it uses.
  Served plugin JavaScript fell from about 8.8 MB to 1.5 MB.

- **1.0.0 for all plugins:** frontends rewritten in TypeScript/TSX, each
  compiled to one bundle that uses Stash's React. Settings, stored data and
  behavior are unchanged.
