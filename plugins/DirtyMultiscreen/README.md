# DirtyMultiscreen

DirtyMultiscreen adds an immersive multiscreen playback grid to Stash. It can launch from Stash scene, marker, performer, studio, tag, and group contexts while preserving the active list order when appropriate, and from lists other plugins announce, such as Cherry Pick's For you and DirtyRank's open battle previews.

## Features

- A grid of up to 6 x 6 screens, chosen in edit mode. Every cell plays.
- Random or ordered scene playback.
- Optional scene splitting across panes.
- Contextual playback continues through independently loaded pages of at most 240 items per pane.
  A pending page is shared between panes, and the current video remains visible if loading fails.
  Explicit selections include items selected on other native pages. Random playback permutes
  each bounded page independently per pane; split assignments remain stable between page requests.
- Another plugin's page can announce the scenes or markers it shows through a
  `stash-scenes:context` event (see [For plugin authors](../../README.md#for-plugin-authors)).
  The header button then counts that list and plays it, in the plugin's own
  order when it asks for one; scenes load 240 at a time, and search and the
  performer buttons stay inside the list. Any plugin's list is accepted.
- Stash's Scenes page also opens with a filter or sort another plugin added to it, such as
  Stash Curator's lanes. A screen's search and dropped links do not take those filters.
- Random starting positions, looping, and start-muted behavior.
  Each native player has its own identity, keeping durations and streaming
  controls independent between screens.
  Starting positions are applied once the native source is playable, including
  after transcoding fallback, and do not race Stash's saved resume position.
  An A/B loop set with Stash's own controls or its **L** key stays with the
  scene the screen is playing, in the session and in saved grids.
- Marker playback with a configurable fallback duration.
  Seeking past a marker's end continues from the chosen time. Seeking back
  before its end restores normal looping or advancement at that boundary.
- Optional pause when the browser tab is hidden.
- Seek preview thumbnails are disabled in the grid to keep smaller panes clear.
- The source/settings menu opens to the left of its button so it stays visible in right-hand panes, including with themes that override the native menu width.
- With Refract, every pane uses the same native source menu and its own speed and projection controls. Refract's single-player replacement panel is hidden inside the grid; its ordinary player styling is preserved.
- The player always takes its screen's shape, so its control bar sits at the
  screen's bottom even where Refract gives smaller windows a 16:9 player. In a
  narrow screen the bar uses slimmer buttons and wraps onto more rows, so no
  control is hidden.
- Search each screen's session with Stash's own search box, saved filters,
  Filter dialog and sort, without interrupting the others. Results stay inside
  the session: selections and lists keep only their own videos, and every
  other session, including one opened without a list, searches its whole
  scope, continues through later queue pages and preserves all launch filters.
  Choosing a result moves that screen to its position in the session queue, so
  Previous/Next follows from there, including across pages. The filter narrows
  the results only; it does not change what the screen plays next.
  Turn on **Start a new queue** to search the whole catalog and use those
  results as the queue for that screen alone.
- Drag cards onto a screen from any other Stash tab: hold the card over the Multiscreen
  tab until the browser shows it, then drop it on a screen. The other screens keep playing.
  - The same docking guide appears as when you move a screen. An **arrow** opens a new screen on that side of the one
    under the pointer, or along the window's edge, and plays the card there. The **play icon**, or anywhere else on a
    screen, plays it on that screen. A full 6 x 6 grid has no arrows.
  - A **performer, studio, tag or group** gives the screen a queue of all its scenes, in the **Scene order**
    setting's order. A link to a filtered scene list does the same.
  - A **scene** plays at once and brings the list it was shown in as the screen's queue, so
    Previous/Next follow that list. A scene without a list plays in the screen's current queue, or
    in the session's queue on a new screen, and a **marker** starts its scene at the marker.
  - A screen's **performer and studio buttons** can be dragged to another screen too, for all their scenes.
  - Any link to these works, not only cards. Both tabs must open Stash at the same address.
  - Drag a card by its picture or title. While cards are selected, dragging over cards selects them, as Stash does.
- Drag a screen's picture with the mouse, or its scene button (at its top left), to a Multiscreen open in
  another tab or window to take the whole screen there: its queue, the video and time it is at, and its crop, rotation
  and other picture options. A small picture of the screen with its title follows the pointer, and the same docking
  guide appears as when you move a screen inside its grid:
  - An **arrow** opens the screen on that side of the one under the pointer, or along the window's edge, and closes it
    where it came from. Taking the last open screen closes the Multiscreen it was in, like its Close button.
  - The **swap icon** trades the two screens between the Multiscreens, each with its queue. A full 6 x 6 grid offers
    only this.
  - Hold **Ctrl** (**Option** on a Mac) while dropping to copy instead: the first Multiscreen stays as it is, and the
    middle icon replaces the screen under the pointer. This also copies a screen inside its own grid.
  - Previous/Next go on through the same queue in the same order. Release between targets to cancel.
- The menu button in the top-right corner holds **Edit screens**,
  **Grid**, **Add a screen**, **Saved grids**, **Screenshot**, **Presentation mode**,
  **Reshuffle** and **Playback**. Grid, Reshuffle and Playback open submenus in a shaded panel beneath them, where a
  check in the icon column marks what is on. Reshuffle's lists the scene orders, the current one checked. Choosing
  an order reshuffles every screen: the current order loads a new random sample, and another order
  reshuffles with that order and saves it as the **Scene order** setting. A list launched in its plugin's own order
  shows **List order** checked until you choose another.
- **Playback** in the menu switches **Start muted**, **Keep one audio on**, **Random start**, **Loop scenes**, **Skip seen videos**,
  **Pause when hidden** and **TV mode**, checked while on. Each saves its setting and applies to the playing screens without reshuffling them. Loop
  scenes shows a dash while some screens loop on their own; choosing it when off or mixed makes every screen
  loop, and choosing it when on stops every screen looping.
- **Keep one audio on** (off by default) lets one screen play sound at a time: turning on a screen's sound mutes the
  others.
- When Stash is opened over HTTP/2 or HTTP/3, a screen keeps its current video until the next one can play, so it does not go
  black in between. A small spinner shows while it loads, and after five seconds the next video shows anyway;
  **Longest wait for the next video** in the settings changes that time. Over plain HTTP the next video replaces the
  current one at once, because loading both could use up the browser's [connections to Stash](#plain-http-plays-five-screens).
  A screen's buttons stay those of the last video until the next one can play.
- **Next** and **Previous** are dimmed and do nothing while a screen's video loads. They work again once it can play, or
  after the **Longest wait for the next video**.
- **Skip seen videos** makes each screen skip what the other screens have already played in the session when it moves
  to its next video. It is on by default; see [Skipping seen videos](#skipping-seen-videos).
- **TV mode** advances each screen through its own queue after 30 seconds of playback by default. Each video plays up
  to 10% shorter or longer, so the screens do not all change together. Pausing or buffering stops the countdown until
  playback resumes. Adjust the interval in Playback settings.
- **Edit screens** in the menu turns edit mode on and off, with a check while it is on. Videos
  keep playing, and every screen shows buttons to move, flip horizontally,
  flip vertically, rotate, loop, fill, remove the screen (a red minus), and
  finish editing (the small X at the group's upper-right corner). A flip mirrors the picture
  only, not the controls or captions, and belongs to its video: it leaves when
  the screen moves to another scene and returns if you go back. Loop and fill stay with the
  screen. Loop starts from the **Loop scenes** setting and overrides it for that
  screen. Fill crops the picture to cover the screen instead of fitting inside
  it, including under themes that force the player to fit, such as Refract.
  Fill likewise starts from **Fit videos**, which fills every screen: turn it
  off on one screen to show that screen's whole picture while the others fill.
- When Fill or **Fit videos** crops a picture, drag it with the middle mouse
  button to choose the part on show, and scroll over it to zoom in toward the
  pointer, up to 8×, and back out. A middle click shows the whole centre again.
  This works in and out of edit mode, belongs to the video like a flip, and is
  kept with the session and saved grids.
- Rotate turns the picture 90° clockwise each time: 90°, 180°, 270°, then back
  to normal. It belongs to the video like a flip, keeps playback running, and
  leaves controls and captions upright. At 90° and 270° its width and height
  swap, so **Fit videos** resizes a preset's screens for the turned picture's shape.
  In a custom layout it fills the same pane with the turned picture. Flips
  work along the displayed horizontal and vertical axes.
- Drag a screen's move button over another screen to show its docking guide.
  Drop on the swap icon to trade places, or on an arrow to dock beside that
  screen; an arrow that would only trade places is left out. Drop on an arrow
  at the window's edge to create a row or column along it.
  The preview shows where the screen will land, and a label at the top of the
  screen you are dropping on names the action. Release
  between targets to cancel. Clicking two move buttons still swaps their screens.
- Drag a divider between screens to resize the two parts it separates.
  A divider spanning several screens moves them together, and shorter
  dividers resize parts within a row or column. Dividers work with **Fit
  videos** on or off and snap at eighths of their split, including the
  quarter and halfway points. A snapped divider takes a longer pull to leave
  its mark. Hold **Shift** to resize freely, or turn **Snap edges when
  resizing** off in the Grid settings.
- Double-click a divider to give the two parts beside it the same size. A
  double-click on a corner does so for both of its dividers.
- Drag a screen's corner to change its width and height together. Every corner
  where two dividers meet can be dragged, and moves both. They snap at the same
  eighths, but only when close to one, and let go at once. In a 2 x 2 grid, a
  top screen's inner corner leaves the widths of the bottom screens alone.
- Resizing or docking makes the grid **Custom**. Each screen keeps playing
  with its scene, queue, position, audio and picture. Custom layouts stay
  through reloads and saved grids. Click the current grid's square to
  restore its preset with the same screens playing.
- With **Move and resize screens without edit mode** on, dividers, corners and screens
  drag outside edit mode too. Drag a screen's picture to show the same docking
  guide; a plain click still reaches the player, and the player's controls and
  the screen's top buttons never start a drag. Dividers and corners show no line
  or grip: only the pointer changes over them.
- With **Right-click or long-press a screen for its edit options** on,
  right-clicking a screen, or holding a finger on it for half a second on a
  phone or tablet, opens a menu there with its flip, rotate, loop and fill
  options, **Add screen** and **Close screen**, without opening edit mode.
  Add screen opens the same screen as **Add a screen**, but on the side of the
  screen you clicked: left, right, above or below, whichever edge is nearest
  the pointer. An arrow in the menu shows the side. The clicked screen gives it
  half its room, and the grid becomes **Custom**. Ticks mark the options that are
  on, and Rotate shows the current angle. Choosing an option closes the menu,
  like the browser's own; click elsewhere or press Escape to close it without
  choosing, and that click never reaches the player. Move stays in edit mode.
  A screen too small for the list shows only the icons. Links and the search
  field keep the browser's menu, and with the setting off
  right-click works as before.
- Close stops a screen and removes it from the grid, so a 2 x 2 grid can play
  three screens. The other screens keep playing and close up in place order,
  and **Fit videos** repacks a preset around them. The last open screen
  cannot close. Closed screens stay closed through reshuffles, reloads and
  saved grids; choosing another grid opens every screen.
- **Add a screen** in the menu adds a screen, in or out of edit mode. It first
  brings back the screen closed last, in its place and with the scene and
  position it had. When every screen is open it grows the grid by a column, or
  by a row once the grid is wider than tall, and opens one new screen at the
  end; the rest of a new row or column waits as closed screens for the next **Add a screen**.
  The playing screens go on undisturbed: the queue is not dealt again, and new
  screens take further lanes of it. The grown grid becomes the default for
  later sessions. At 6 x 6 with every screen open, **Add a screen** is unavailable.
- In edit mode, a click on a video or on empty space finishes editing, so edit
  mode opened by mistake takes one click to leave. Clicks on the edit buttons,
  the dividers and corners, the menu or a player's controls keep editing.
- **Ctrl+Z** takes back the last change to the screens, and **Ctrl+Y** or
  **Ctrl+Shift+Z** makes it again: swapping, moving or docking a screen,
  resizing, closing a screen or opening one again, returning a custom grid to
  its preset, and a screen's flip, rotation, loop, fill, zoom and crop. Each
  drag of a divider, corner or picture is a change of its own; the notches of one
  turn of the wheel are one zoom. A flip, rotation or crop of a video the screen
  no longer plays is passed over. Text fields keep their own undo.
  A drop is a change too: **Ctrl+Z** gives a screen back the video, time and queue that a card or another screen
  replaced, takes away a screen that was dropped in, and cancels a card that is still loading its new screen. After a
  move or swap between two Multiscreens, each takes back its own side.
  Growing the grid with **Add a screen** or a layout is a change too: **Ctrl+Z**
  shrinks the grid back while the other screens play on, and **Ctrl+Y** grows it
  again. Choosing another grid in the menu starts over, and so does reshuffling, reloading or
  opening a saved grid.
- **Grid** in the menu shows the current size, or reads **Custom grid** after
  resizing or docking, and opens a square for every grid size.
  Click a square, or press and drag to it, to choose that many columns and rows;
  the current grid's square returns a custom grid to it without restarting.
  Another grid deals a new queue, so every screen restarts: a dialog asks first.
  The chosen grid is saved as the default for later sessions.
- **Fit videos**, the menu option after Grid, packs a preset into rows or columns
  based on the videos' shapes. It uses 16:9 until a video's size is known.
  The screens always fill the window without margins: it picks the rows or
  columns whose shapes match the window best, and each picture is cropped to
  cover its screen. When a screen plays another video, the screens keep their
  places and only change size, unless another arrangement fits clearly better.
  Opening, closing or moving a screen, or resizing the window, picks the best
  arrangement again. In a custom
  grid, Fit videos keeps your pane positions and sizes and fills each pane,
  cropping when needed without stretching. A screen whose Fill you turned off
  keeps its whole picture. Like **Loop scenes**, Fit videos shows a check
  while every screen fills, a dash while only some do, and nothing while none
  do. Choosing it when off or mixed makes every screen fill, and choosing it
  when on stops every screen filling. It is on by default and also updates the
  **Fit screens to videos** setting.
- **Saved grids** in the menu opens a compact dialog with two tabs, **Grids**
  and **Layouts**, each a list with one line per entry: its name, its grid size
  or number of screens, and its date. It is see-through, so
  the screens show behind it, blurred. Only the saved grids scroll; with more
  than five, a search field above them, below the autosaves, shows only those
  whose name holds every word you type, in any order. Name the
  current screens to save them: the grid, the closed screens, and every
  screen's place, custom row, scene, position, A/B loop, sound, flip, rotation, crop, loop and fill, plus
  the Fit videos mode. Older saved grids keep your current Fit videos choice.
  A name already in the list replaces that grid after asking, and so does the
  overwrite button on a saved grid, which keeps its name. Click a saved grid to open it in place of the current
  screens; Next then continues through the list it was saved from. Opening a
  grid also makes its rows, columns, scene order, spreading, duplicate avoidance
  and splitting the current settings, because they deal its queue. If a saved
  scene has left the library, that screen starts from its queue instead. Saved
  grids can be renamed and deleted there, and are kept in the shared Dirty
  Plugins database, so they follow you to another browser or device.
- **Saved grids** also lists your **Autosaves**, numbered newest first:
  Autosave 1 is the grid you played last. Every launch becomes one, saved at
  most every 30 seconds while it plays and at once when you hide the tab or
  close the player. Reloading or opening an autosave goes on updating it; a new
  launch starts another, and the oldest goes once there are more than
  **Autosaves to keep** (5 by default, 0 turns autosave off). The bookmark
  button on an autosave keeps it under a name of your own, as a saved grid that
  is never overwritten automatically.
- The **Layouts** tab of Saved grids keeps only where the open screens are and
  their sizes, without their scenes. Name the current layout to save it, and
  rename, overwrite, delete and search layouts as you would grids. Click a
  layout to put the playing screens in it: they take its places in reading
  order and go on playing, so nothing restarts and the grid becomes **Custom**.
  When the layout has fewer places than there are open screens, a question asks
  first and then closes the last screens in reading order; **Add a screen**
  brings them back beside the last place. When it has more, the question asks
  to add screens: closed screens open first, then the grid grows as with **Add
  a screen**, without dealing the queue again. **Ctrl+Z** takes back a layout,
  and the grid it grew. Layouts are kept in the shared Dirty Plugins
  database with the saved grids, and the dialog opens on the tab shown last.
- **Screenshot** in the menu downloads one JPEG of every screen's current
  frame, each where and as the screen shows it: crop, zoom, rotation and flips
  included, controls and captions left out. A screen still loading stays black.
  The picture keeps the sharpest screen's own detail, up to 7680 pixels on its
  longest side.
- **Presentation mode** in the menu goes full screen and hides every button and
  player control, and the mouse pointer once it rests for two seconds. Videos
  keep playing and changing as before. Press **Esc** to leave.
- Closing the tab keeps the session. Reloading, reopening the plugin page or
  clicking the header button on a page without a list returns every screen to
  its place, scene, position, A/B loop, audio and picture. The header button on a scene, marker, performer,
  studio, tag or group list, on a performer, studio, tag or group page, or on a page another
  plugin announced a list for, starts a new session, and so does
  reshuffling; either replaces the saved one. An announced empty list shows its
  message, such as "No scenes in For you", and keeps the saved session. A tag list or
  page plays the scenes tagged with those tags themselves, not their sub-tags, and a
  group list or page plays the groups' own scenes, not their sub-groups'. With
  **List order**, one group plays in its own scene order. Changing the scene
  order, spreading, duplicate avoidance, splitting or the number of screens keeps
  the launch scope but deals a new queue. If the library changed, a screen whose
  scene left its page starts at the top of that page. A browser that blocks sound
  until you click the page starts those screens muted and offers **Turn on sound** for
  five seconds, on the screen itself when only one lost its sound. A click or key press
  later turns it on too. To always start with sound, [allow it once in the
  browser](../../docs/multiscreen-sound.md). Each tab keeps its own session and
  grid size, so reloading one returns its own screens whatever another tab plays;
  a new tab continues the session saved last, in that session's grid. Sessions stay in the browser and do
  not follow you to another device. Each address you open Stash at, such
  as a reverse proxy and `localhost`, has its own session there, so it also
  keeps its own grid size in the shared Dirty Plugins database: choosing 4 x 4
  at one address leaves the other's grid and layout as they were. An address
  opened for the first time starts with the grid chosen last at any address, and
  a new session starts with the grid chosen last at its own.
- Each screen's buttons form one group at its top left: the scene link, the
  performer portraits, the studio, search (a magnifying glass), then, after a thin
  separator, the scene's O button. The window's top-right corner is left to the
  main buttons. The link opens the scene page in a new tab (the scene title is
  its tooltip). The buttons and portraits
  share the same circular size and use translucent backgrounds over the video.
  Like the main buttons, the group shows while the mouse is near it and hides
  three seconds after it moves away, leaves the window, or after the player
  opens. Keyboard focus keeps them, a touch shows them for three seconds, and
  edit mode keeps them visible. **Buttons on every screen** in the Navigation
  settings draws these buttons: click one to hide it on every screen, and again
  to show it. Drag one, or press the left and right arrow keys on it, to change
  their order.
- Each performer has a small round portrait button with a Next badge on its
  corner. Click a portrait to move to another scene featuring that
  performer anywhere in its cast. When the scene list was filtered by performer,
  the portrait switches the performer for that lookup and keeps the other
  filters. Selections of specific scenes or markers, lists from other plugins and
  scene lists with another plugin's filter or sort stay within their items. Missing
  or broken photos use initials.
  The screen moves to the performer's next scene in its queue, however far ahead,
  and wraps at the end. The queue and the other screens stay as they are: Previous
  and Next then play the videos before and after that scene in the queue. A
  co-performer's scenes that a performer filter keeps out of the queue have no
  place in it, so they play right after the current video. Other markers from the
  current scene are skipped, and marker choices retain their original ranges. These
  explicit choices can play a scene already on another screen, like search
  results. Scenes without performers show no portrait buttons; no-match results
  preserve playback with a message that clears after a second. Documentation capture loads no portraits.
- The studio button, off by default, shows the studio's logo with the same Next
  badge and moves the screen to the next scene from that studio, as a portrait
  does for a performer. A studio without a logo shows a video icon, and a scene
  without a studio shows no button.
- A screen's O button adds one O to the scene it is playing, and only that
  scene; each press adds another and briefly shows the new count.
- The O-counter button at the top right, drawn as several drops, adds one O to
  every visible scene and fades away after one click per playback session.
  Failed saves can be retried without incrementing scenes that already succeeded.
- The pause button at the top right pauses every screen. Once none plays, it
  starts them all. A video still loading at the pause stays paused too, until you
  use its screen or start them all.
- The main buttons stand in a row in the top-right corner: the O counter, the
  menu, pause, and Close in the corner. **Buttons at the top right** in the
  Navigation settings hides, shows and orders them like the buttons on every
  screen. Without Close, the browser's Back button leaves the player. They show while
  the mouse is near them, and hide three seconds after it moves away, leaves
  the window, or after the player opens; moving the mouse elsewhere does not
  show them. Keyboard focus and an open menu keep them; a touch shows
  them for three seconds. In edit mode they stay visible; finishing editing
  starts a fresh three-second delay before they can hide again.
- Runs inside Stash and uses its existing scene and marker data.

## Screenshots

### Playback grid

![DirtyMultiscreen four-pane playback grid with video frames blurred and controls visible](../../docs/images/dirty-multiscreen-grid-censored.png)

![DirtyMultiscreen nine-pane playback grid with video frames blurred and controls visible](../../docs/images/dirty-multiscreen-grid-3x3-censored.png)

Real edge-to-edge 2x2 and 3x3 sessions with the players paused. The video frames
are blurred for the public repository; the controls, search buttons and
performer buttons stay sharp.

### Settings

![DirtyMultiscreen playback and grid settings](../../docs/images/dirty-multiscreen-settings.png)

Settings are grouped into Grid, Scenes, Playback, Navigation and Saved grids: grid
geometry, scene order and sharing between panes, starting, looping, muting,
marker length and hidden-tab pausing, the buttons on every screen, at the top
right and in the Stash header, and how many autosaves to keep.

## Installation

1. Install the published `multiscreen.zip`, or run `npm ci` and `npm run build` from the repository root and copy `.build/plugins/DirtyMultiscreen/` into Stash's `plugins/multiscreen/` directory.
2. Install the compatible **DirtyPlugins** package, or copy its staged `.build/plugins/DirtyPlugins/` files into `plugins/dirtyPlugins/`.
3. In Stash, open **Settings > Plugins** and select **Reload Plugins**.
4. Expand **DirtyMultiscreen** and follow its settings link.
5. Use the DirtyMultiscreen action in Stash to open the playback grid.

In the grid, click a screen's magnifying glass, search or filter with Stash's
own controls, and choose a result. Search results come ten to a page, follow the
sort you choose and are limited to the session's playable videos. Only the
results scroll, so the filter and the page buttons always stay in view. When the session
was itself launched with a search term, the text you type matches titles, since
Stash keeps one search term per query. During marker playback, results keep the
original marker ranges. The chosen result plays at once, and the screen moves to its
place in the queue: Previous and Next then play the videos before and after it there.

**Start a new queue** is off each time you open search. Turn it on to search
all scenes, even from a grid launched with a filter, selection or marker list.
Choosing a result starts this screen's own queue in the chosen sort, and
Next, Previous and performer navigation follow its search and filters.
Each screen can use a different queue. The queues are kept with the session
and saved grids.

**Shuffle** gives all matching results a new order across pages. The shuffle
becomes the playback order when you start a new queue. **Random scene** plays
a match from any page in the current result order and works with either queue mode.

### Plain HTTP plays five screens

Over plain HTTP a browser opens at most six connections to Stash, and every
playing video keeps one, so five screens play at once and a sixth leaves Stash
unable to answer. Stash's own HTTPS is HTTP/1.1 too. When more than five
screens are open over plain HTTP, the player checks whether Stash still answers
and warns if it does not. A reverse proxy that serves HTTPS with HTTP/2 lifts
the limit; [Only five screens play over plain HTTP](../../docs/multiscreen-connection-limit.md)
explains the problem and sets one up with Caddy or nginx.

The authored source directory requires a build before installation. Back up
replaced files, copy runtime files before the manifest, reload plugins, then
hard-refresh the Stash browser tab (Ctrl+F5). Preserve settings, databases,
runtime files and Stash's package-provenance `manifest` during a local update.

## Configuration

Rows and columns are chosen in the player's edit mode, not on the settings
page. The DirtyMultiscreen tab of the Dirty Plugins settings has five groups:

- **Grid:** **Fit screens to videos** (enabled by default), the same choice as
  **Fit videos** in the player's menu, **Move and resize screens without
  edit mode** (disabled by default), **Right-click or long-press a screen for its
  edit options** (disabled by default) and **Snap edges when resizing** (enabled
  by default).
- **Scenes:** scene order, described beneath it as you choose one, **Spread
  performers and studios**, **Split scenes between panes** and **Avoid the same
  scene on several screens**.
- **Playback:** **Start muted**, **Keep one audio on**, **Random start**, **Loop scenes**, **Skip videos
  already seen on another screen**, **Pause when hidden** and **TV mode** (also
  in the player's Playback menu). Set **TV mode duration** in seconds, from 10
  to 600, and **Longest wait for the next video**, from 0 (change at once) to
  60. This group also sets **Marker length without an end time (seconds)**.
- **Navigation:** **Buttons on every screen** draws the scene page, performer,
  studio, search and O buttons as they look on a screen, and **Buttons at the top
  right** the O counter, menu, pause and Close. Click one to hide or show it, and
  drag it to change the order. All show by default except the studio. **Show in
  the Stash header** shows the grid button in Stash's top bar.
- **Saved grids:** **Autosaves to keep**, from 0 to 10 (5 by default).

Up to 10,000 items are taken from another plugin's list.

Spreading, avoiding duplicates, muting, random starts, looping, skipping seen
videos and pausing are enabled by default.

**Avoid the same scene on several screens** applies when scenes are not split
between panes, since split panes never share a scene. Every screen starts on a
different scene, and a screen moving to its next scene skips scenes that another
screen is playing. Going back with Previous never skips, and a search result
always plays, so you can still put the same scene on several screens. With
fewer playable scenes than screens, screens repeat a scene rather than stay
empty, and when every other scene is already on a screen, Next moves to the
next scene in the list anyway.

### Skipping seen videos

**Skip videos already seen on another screen**, **Skip seen videos** in the
player's Playback menu, goes further than avoiding duplicates: Next, the end of
a video and TV mode skip every video another screen has played in this session,
not only those playing now. A screen you add also starts on a video no other
screen has played. A video counts as seen as soon as it starts.

- Previous returns to the videos the screen itself played, passing over those it
  skipped. With the option off, Previous steps through the whole list.
- A screen that reaches the end of its list starts over. From then on it skips
  only what the other screens are playing or play next, so a short list never
  runs out.
- Search results and performer buttons always play the video you choose, seen or
  not.
- Reloading the page keeps what has been seen. A new launch, reshuffling,
  choosing another grid size or opening a saved grid starts with nothing seen.
- Switching the option on counts everything played since the session began.

### Scene order

Each pane gets its own playback list. **Scene order** decides how it is built:

| Order | How it works |
| --- | --- |
| Random (default) | A uniform shuffle of the session's scenes. |
| Fewer repeats | Like Spotify's Fewer Repeats shuffle: draws up to 16 shuffles and keeps the one that plays recently watched scenes last. A play counts half as much after each week. |
| Unwatched | A weighted shuffle that favours unwatched scenes. A scene played once comes early 8 times less often than an unwatched one, twice 27 times less often. |
| Favourites | A weighted shuffle that favours high ratings and O counts. Every 20 rating points multiply the weight by about 2.7, unrated scenes count as 50, and each O count adds the base weight once more. |
| Recently added | Loads the newest scenes first, then shuffles them with a weight that halves every 30 days since a scene was added. |
| Smart mix | Like a smart shuffle: two scenes from the Favourites order, then one from the Unwatched order, never repeating a scene. |
| List order | The launching list's own sort, a single group's own scene order, or title order when launched without a list. |

Every order except Recently added and List order loads
the launching list (or the whole library) in a random order, one page at a time,
and weights each page as it arrives; playback continues through every page. Weighted shuffles use the Efraimidis-Spirakis
method: a scene with weight w leads w times as often as a scene with weight 1.

**Spread performers and studios** keeps scenes that share a performer or studio
apart. Random and Fewer repeats use Spotify's original artist spreading: each
performer's scenes (or a studio's, for scenes without performers) are placed at
evenly spaced positions with a random start
and up to 20% jitter. The weighted orders keep their priority but pull forward
the nearest scene that shares nothing with the previous one, or with the scenes
the other panes play alongside it when **Split scenes between panes** is on.

**Show in the Stash header** (enabled by default) hides or
restores the grid button without a reload. While it is hidden, the button
counts no scenes and the player stays reachable at `/plugins/multiscreen`.

## Source

Strict TypeScript domains and services live under `src/`; focused TSX components
use Stash's React instance and the DirtyPlugins public API. The build stages one
browser IIFE, `multiscreen.js`, as the manifest's sole frontend script. Release
builds carry no source map; `npm run build:dev` adds an inline map that travels
with `/plugin/multiscreen/javascript`. No React or hub
implementation is bundled into this plugin.

The entry registers its route, patches and `stash-scenes:context` listener once
through the hub's `registerPlugin`. A reloaded bundle is ignored, including after a partial
native registration failure, which is logged once. Unmounting components clear
their timers, listeners and observers, ignore late responses and release the
native players.
DirtyPlugins serves saved grids, autosaves, grid sizes and layouts through its
own operations. The hub uses the existing `dirty_multiscreen_grids` and
`dirty_multiscreen_layouts` tables in the shared database, where a `recent`
flag marks autosaves. A grid's session and a layout's tree are stored as the
JSON text the browser sent. The row limits come from the Multiscreen settings schema.
Domain tests compile modules on demand; UI tests execute the final browser bundle;
Go tests cover how the server checks, saves and trims grids and layouts.
An opt-in isolated Stash fixture uses synthetic media only:

```powershell
npm run build
python -B tests/test_dirty_multiscreen_stash_integration.py --binary /path/to/stash --serve --stop-file .build/multiscreen-review-stop
```

Add `--transcode` to use synthetic FFV1 files and exercise native source fallback
and full-scene time offsets during browser review.

Close the review tab and create the named stop file to remove the temporary
fixture. The remaining browser/manual limits are listed in the repository's
`TODO.md`.

The UI consumes DirtyPlugins' shared GraphQL client, value helpers, React
icon/state components, and visual tokens so its controls remain consistent with
the other plugins in this repository.
The navigation action is one focusable link, and overlay controls become fully
visible on keyboard focus. Native ScenePlayer remains the playback component.
With `?docsCapture=1`, video frames and posters are blurred,
captions are hidden and performer portraits show a placeholder, while the player
controls stay sharp.

## License

DirtyMultiscreen is distributed under the [MIT License](LICENSE).
