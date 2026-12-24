# DirtyStats

The frontend uses strict TypeScript and focused TSX components with React supplied
by Stash and the DirtyPlugins public API. Run `npm run build` from the repository
root and install `.build/plugins/DirtyStats/`; raw source is not installable.
The staged plugin serves the small `dirtyStats.js` on every Stash page. The Stats
pages are in `assets/dirtyStatsPages.js`, and the ECharts 5.6.0 modules they use
and the world map data are in `assets/dirtyStatsCharts.js`; both load only when a
Stats page opens. Stash users need no Node or TypeScript tooling.

Explore Stash statistics from the **bubble chart icon** (red, blue, and white
circles) in the utility navigation. **Show DirtyStats in the Stash header** in
the DirtyStats tab of the Dirty Plugins settings hides or restores it without a
reload; Stats pages stay reachable by URL. **Options** on the dashboard opens that
tab. **Replace default stats page**, off by default,
sends the Stash statistics button and `/stats` to the dashboard. **Hide widget
titles**, also off by default, removes the title bar above every dashboard widget;
its full-view link then appears when you point at or focus the widget, and stays
visible on touch screens. Titles stay editable while editing the dashboard.
The icon opens a customizable **Dashboard** at
`/plugins/dirty-stats/dashboard`. Choose **Edit dashboard** to add or remove any available statistic,
reorder widgets by dragging their edit-mode handle or using arrow keys on it,
edit each widget's title in its header, change its size with a dropdown,
edit statistic-specific options, choose native scene
or performer filters, and select a **Small**,
**Medium**, **Wide**, or **Large** presentation. Wide shows what Large does in
three quarters of the row, which leaves room for two small widgets beside it.
**Use default dashboard** replaces your widgets with the default ones, after
asking. The responsive twelve-column layout
collapses to wider cards on tablets and one column on phones. Dashboard layout
and widget options save automatically through the shared DirtyPlugins settings
store and are restored on the next visit.
Leave a widget's title blank to use its default name. In edit mode, the header
shows the reorder handle and a compact remove button; the full-view link appears
only outside edit mode.
Widget settings share responsive columns: labeled controls and filters align
together, with checkboxes on separate aligned rows. Small widgets wrap the
same layout into fewer columns.

The suite has eight visual themes. **Midnight** is the fresh-install default;
**Retro Arcade**, **Candy Pop**, **Tropical Punch**, light **Paper Picnic**, **De Stijl**, **De Stijl Dark**, and **StockStash**
give DirtyStats pages, dashboard cards, controls, calendars, Tag DNA, and charts
their own colors and character. Select the theme in the **General** tab of
DirtyPlugins settings. It applies to all Dirty plugins and saves automatically.
Unknown values display Midnight.

Filter selection opens in a dedicated responsive dialog so native filter
dropdowns have room to expand. The dialog becomes full-screen on narrow
displays and can be closed with Escape, its close button, or the backdrop.
Full views show the filter bar where filtering helps. Default stats, Play
activity, Highlights, Skim or stay, Upgrade list, What you’re missing, Career
timeline and Discover performers cover the whole library on their pages. The
widgets of Play activity, Highlights, Skim or stay and Upgrade list still take
filters.
Full-view filters and search save automatically for each statistic and return
when you revisit or refresh it. Age at scene also remembers its separate
performer filters. Opening a link with explicit filters uses that selection.

The dashboard uses the styled statistic selector as its page heading, with no
repeated title or subtitle. Widgets occupy fixed height steps so rows align:
small widgets use one step, wide widgets two, and medium and large widgets one to
three according to their content. Longer content scrolls inside its widget.

Click a bar, dot, country, tag, studio or performer in a widget's chart, or a day
in **Play activity**, to see the scenes or performers behind it without leaving
the dashboard.

**Play activity** shows how much you played on each day, from the play history
Stash keeps: up to a year at Large, 26 weeks at Medium and 13 at Small. Stronger
colors are days with more plays. Large also shows the hours of the day you watch.
The page goes back up to ten years and adds the days of the week; click a day to
see its scenes. Days follow your browser's time zone.

**Highlights** shows scenes and performers with their pictures. The widget has
your top scene and performer, a scene rated 8/10 or higher that you have not
played for 60 days, the best rated new scene and your all-time favorite. Its
**Period** can be the last week, month or year. The page covers the last 30 days:
your top scenes, the performers of the month, forgotten favorites one at a time,
the best new arrivals and your all-time top ten. Rankings use plays and the O
count, and one O counts as ten plays.

**Rewind** looks back at your year in a few full-screen cards, such as your top
scenes, performers and themes and the kind of viewer you are. It opens once a year,
the first time you visit DirtyStats between December 15 and the end of January.
Use the arrow keys, click or tap to move, and Escape to close it. **Highlights**
has a button to see it again. The rewind is made in your browser from the play
history in Stash.

**Skim or stay** compares how long you watch with how long scenes last. It groups
scenes from a **Glance** (under 10 seconds per play) to **Settle in** (over 5
minutes), lists the tags and performers that make you stay or that you skim, and
shows where in a scene you usually stop. Click a group to see its scenes. It uses
the watch time Stash records, so scenes without any are left out.

**Upgrade list** shows the scenes that probably exist in better quality, your
favorites first. No database lists resolutions, so it goes by your own library: an
older scene by the same studio in Full HD or 4K means the studio already released
in that quality. Each scene says how many of those you have; the more, the safer
the guess. **Check** on the page opens the scene's web page from its links in Stash,
so you can see what is offered. Scenes need a date and a studio to be listed, and
the widget compares only the scenes its filter matches. Its **Scenes** choice can
leave out what you already have in Full HD.

### Compared with StashDB

Three statistics compare your library with [StashDB](https://stashdb.org/). They
need the StashDB box in Stash's **Settings → Metadata Providers**, and scenes and
performers linked to it by the Tagger. Your favorites here are the 25 linked
performers you play most, again with one O counting as ten plays. On each page you
can choose all performers, women or men.

- **What you’re missing** shows scenes with your favorites that you don't have:
  new, popular, and with several of them together. Bars show how much you have of
  each favorite and of your largest studios.
- **Career timeline** has a row for each favorite and a column for each of the last
  30 years. Brighter squares are years you have more scenes of, and dark ones are
  years they were active but you have nothing. Click a year to see the scenes you
  are missing and the ones you have.
- **Discover performers** suggests people who worked with your favorites and are in
  none of your scenes, those who worked with the most of them first. A picture opens
  the performer on StashDB.

**What StashDB receives:** the StashDB IDs of those favorites and of your 25
largest studios, and the year you click in Career timeline. DirtyPlugins sends
them from the Stash server with your API key, which never reaches the browser. The
list of performers you already have stays on the server. Pictures load from StashDB
in your browser. Answers are kept for a day in the Dirty Plugins database;
**Refresh** asks again. Nothing is sent until you open one of these pages or add
one of these widgets, and the default dashboard has none of them.

### Widgets and full views

Charts fill the space remaining inside each widget. Every widget with a summary offers a shared
**Show header** setting at every size. It controls the summary metrics above the
chart or the performer card count, saves separately per widget, and is enabled
by default. Widget titles and controls remain available when the summary is
hidden. **Performer origin** uses a world map at every size; Small shows only
the map, and Large also offers **Show map numbers**.

**Age at scene** offers separate toggles for **Show scene count**, **Show mode
age**, **Show median age**, and **Show average age** at every size. Scene count
and mode are enabled by default; median and average are optional. The shared
**Show header** switch hides all summary metrics. Age statistics use the
histogram's counts: each scene counts once per age, however many of its
performers share that age. Tied modes use the lowest age; median and average display up
to one decimal place. Missing age data displays a dash.

**Default stats** shows the figures of Stash's own statistics page, under the
same names and in the same order. It always covers the whole library, so it has
no filters.

Dashboard widgets summarize the selected filter, or the entire library when no
filter is active. Small widgets emphasize key
figures and compact visualizations, medium widgets add chart context, and large
widgets expose the richest dashboard view and relevant controls. Use the open
icon on a widget for detailed selections, scene or
performer cards, and PNG export. A statistic can be added more than once, so
each copy can represent a different filter or presentation.

Every widget keeps a compact title row. Small and medium cards use reduced
type, spacing, and icon sizing so the title consumes as little chart space as
possible.
The dashboard shares compatible performer and scene requests when their filters
match, so widgets do not independently download the same records; a failure
remains isolated to the affected data group and filter.

**Performer cards** shows Stash's native cards for any group selected with the
widget's performer filters. Choose how many to display, from 1 to 500. Each copy
of the widget keeps its own filters and card count, and only the requested cards
are loaded. Small and Medium use one dashboard height step. Cards stretch to
fill the available height and width, including the last row; longer collections
scroll inside the widget.

The statistic selector opens a page for every statistic a widget can show:
**Default stats**, **Play activity**, **Highlights**, **Skim or stay**,
**Upgrade list**, **What you’re missing**, **Career timeline**, **Discover performers**,
**Performer origin**, **Content growth**, **Age at scene**, **Scene ratings**,
**Performer ratings**, **Rating vs scenes**, **Performer vs scene rating**,
**Performer cards**, **Count vs rating**, **Quality efficiency**, **Studio value map**,
**Scenes per studio**, **Tag DNA**, **Cast constellation**, and **Performer birthdays**.
Display choices such as map numbers, rating rounding, growth options, and the
constellation, scatter, and studio limits are saved to the DirtyStats plugin
settings and restored the next time the page is opened.

**Cast constellation** uses native scene filters and their saved defaults to
build a force-directed performer network. Node size represents the number of
matching scenes, while line thickness represents the number of scenes shared by
two performers. Node colors distinguish performer genders, with a compact
legend and a separate color for missing gender information. Hovering highlights a performer and their displayed
collaborators. Click a performer to show their matching scene cards below, or
click a connection to show the pair's shared scenes; clicking the same item
again clears the selection. The graph can be panned, zoomed, and rearranged by
dragging performers.

**Maximum performers** keeps large libraries readable by displaying the most
frequent 50, 100, 200, 500, or 1,000 performers, while **All** removes the
limit; scene cards continue to use the complete filtered scene set. The force layout adapts its spacing, node
size, label count, and edge opacity to the selected graph size. Within a few
seconds the network is fitted to the chart, unless you have already panned or
zoomed it.
**Minimum shared scenes** hides weaker connections.
These settings remain selected when scene filters change and are restored on the
next visit. **Export PNG** saves the displayed constellation.

**Performer ratings** provides the same rating chart for distinct performers,
using native performer filters and their saved defaults. Unrated performers
have a separate bar, and **Rating rounding** adjusts how
many bars there are; scene and performer ratings keep their own
rounding choice. Selecting a bar filters the native
performer cards below, with at most five per row; clicking again clears it.
PNG export is available inside the chart.

**Rating vs scenes** is a scatter plot using native performer filters and their
saved defaults. Each dot shows a performer's rating out of ten on the x-axis and
their scene count on the y-axis. **Minimum rating** and **Maximum scenes** start
at **9+** and **10** scenes. The chart highlights performers who meet both limits,
and the cards below show those performers by default. Set both limits to **Any**
to see all performers in the chart as cards. Click any dot to show that performer,
or click it again to return to the matching performers. Click empty space near the
bottom of the plot to set the minimum rating or near the left to set the maximum
scenes. The guides snap to the options offered by the controls. Unrated performers
and performers without a scene count are omitted and reported. PNG export is
available inside the chart.

**Performer vs scene rating** compares each performer's own rating on the x-axis
with the average rating of their scenes on the y-axis, both out of ten. It uses
native performer filters and their saved defaults. Each distinct rated scene
featuring the performer contributes equally to the average; unrated scenes are
excluded. A dotted diagonal marks equal ratings: performers above it have a
higher scene average than their own rating, and performers below it have a lower
scene average. Performers without a rating or without rated scenes are omitted and
reported. Hover a dot to see both ratings and the rated/unrated scene counts.
Click a dot to show that performer below, or click it again to clear the
selection. The view includes PNG export and is also available as a dashboard widget.

**Count vs rating** is a scatter plot using native scene filters and their saved
defaults. Each dot is a distinct scene: the x-axis is the scene's rating out of
ten and the y-axis is the scene's view count or O count, chosen by the **Count**
control and remembered for next time. Scenes without a rating are omitted and
reported. Click a dot to show that scene below, or click it again to clear the
selection. PNG export is available inside the chart.

**Quality efficiency** is a bubble plot using native scene filters. Each bubble
compares a scene's rating with its storage efficiency in playable minutes per
GiB, while bubble area represents its actual total file size. All scenes use
the same visual treatment. Scenes need a rating, file size, and duration to
participate; omissions are reported. Click a bubble to show that scene below,
and use **Export PNG** to save the chart.

**Studio value map** is a scatter plot using native scene filters and their saved
defaults. Each bubble is a studio: the x-axis is its number of matching scenes,
the y-axis is the average rating out of ten of its rated scenes, and bubble size
represents the total size of its matching files. Each bubble shows the studio's
image, composited into a circular marker; studios without an image keep a plain
marker. Highly rated studios with few
scenes appear near the upper left. **Minimum scenes** hides smaller studios;
scenes without a studio, studios with no rated scene, and files with an
unavailable size are omitted and reported. Click a bubble to show that studio's
scenes below, or click it again to clear the selection. PNG export is available
inside the chart.

**Scenes per studio** is a multi-level pie chart using native scene filters and
their saved defaults. The inner ring holds top-level studios and each ring outward
holds their sub-studios, for up to four levels; scenes of deeper studios count
toward their fourth-level ancestor. A gap in a ring is the share of scenes directly
in the parent studio. Click a segment to zoom into that studio and show its scenes
below, and click the center to go back up. Scenes without a studio are omitted and
reported. PNG export is available inside the chart.

**Tag DNA** shows tags from native scene filters and their saved defaults in one of
three **View** choices:

- **Treemap**: rectangle area represents the number of distinct matching scenes
  carrying the tag.
- **Bar chart**: bar length represents the tag's average scene rating out of ten and
  color represents its number of scenes, with the best rated tags first. Tags without
  a rated scene are left out. Drag the bars or use the slider when there are more
  than 25.
- **Cluster plot**: tags that often appear on the same scenes form a group with its
  own color and position, with the most common tag in the middle, and dot size
  represents scene count. Tags are compared by how much of their scenes they share,
  so a very common tag does not join everything, and tags with no close match are
  collected under **No close tags**. Hover over a tag to see its links, including
  those to other groups, and scroll or drag to zoom and move around. This view shows
  at most 300 tags.

In the treemap, color can represent either the tag's average scene rating or average
views per scene, making common, highly rated, and frequently revisited themes visible
at a glance. Tags without rated scenes remain gray in rating mode. **Maximum tags** keeps large libraries readable by showing the 25, 50,
100, or 200 most common tags, or **All** removes the limit; the summary continues to
report the complete tag and untagged-scene totals. Click a tag to show its scene
cards below, or click it again to clear the selection. The display choices are
remembered, and PNG export is available inside the chart.

**Scene ratings** uses native scene filters and saved defaults to count distinct
scenes by their rating out of ten; unrated scenes are included separately.
**Rating rounding** controls how many bars the chart has: **Exact**
keeps every decimal rating separate, **0.5** (the default) rounds to half
points, and **1** rounds to whole ratings. Scene ratings remember their own
rounding choice, separate from performer ratings. Click a bar to filter the native
scene cards below; click it again or **Show all ratings** to clear the
selection. The chart includes **Export PNG**. Changing filters or rounding clears
the selection.

**Age at scene** is a histogram using native scene filters and their saved
defaults. The x-axis is the performer's completed age on the scene's `date`,
calculated from `birthdate`; the y-axis counts distinct scenes at each age. A
scene counts once per age, so one with performers of different ages appears in
each of their bars. Missing, partial, invalid, or
chronologically inconsistent dates are excluded and reported. Hover for counts,
zoom with the mouse wheel to explore ages, and **Export PNG** to save the plot.
Native scene cards appear below, with 24 per page.
Click an age bar to highlight it and show its scenes. **Show all ages** restores
every scene counted in the histogram. Scene filters determine
the matching scenes. **Performer filters** opens Stash's native performer filter
panel; these filters apply to both the histogram and the cards, together with
the scene filters. Changes apply immediately and remain selected when the panel
is closed. Changing either filter clears the age selection.

**Performer birthdays** shows a year of matching performers' birthdays as a
calendar, using native performer filters and their saved defaults. Each month
is a small grid; days with a birthday are highlighted and show how many
performers share the date, the current month and day are marked, and the
nearest birthdays are listed first above the calendar. Click a highlighted day
to show those performers below, or click it again to clear the selection.
When matching performers have a birthday today, that day and its performers are
selected automatically on first load. Deceased performers use "would have
turned" wording and an **In memoriam** double-border treatment in the upcoming
list and performer cards.
Birthdays recur every year, so only the month and day are used; February 29
falls back to February 28 in non-leap years. Performers with missing, partial,
or invalid birthdates are excluded and reported. The performer filter block
appears at the top of the page and applies to both the calendar and the cards.

**Content growth** reuses Stash's native scene filters and their saved default.
The timeline sums current sizes of all files attached to matching scenes,
grouped by the selected date in UTC, and displays the cumulative total through
today. **Group by** combines additions by day, calendar month, or calendar year
in UTC and preserves the cumulative total. The grouping survives filter changes.
Period selection includes whole months or years when grouped and preserves the
timeline's current zoom window while the selection changes.
**Show forecast** adds a dashed line from today to the date your content would
reach the capacity. Without a selected period it uses your usual growth over the
past 365 days, the middle value of many comparisons, so a single big import does not
change it. With a period selected, it uses the average growth of exactly those
dates. The forecast uses daily data regardless of grouping, always follows the
chosen date basis, and assumes that growth continues at that pace. Other disk usage
is excluded; no growth in the period or
unavailable capacity produces no projected date. Hover **Show forecast** for
the estimate or the reason it is unavailable.
Hover for dates and sizes; zoom or use the range slider to explore a
period. **Export PNG** saves the displayed timeline. Missing dates or sizes
are excluded. Deleted scenes and historical file-size changes
cannot be reconstructed from current scene metadata.

The growth plot includes a dashed **Capacity** line: total filesystem capacity
of volumes containing configured sources enabled for video. Multiple folders
on one volume count once. This is total capacity, not free space, and includes
space occupied by other content. Capacity stays independent of scene filters.
DirtyPlugins reads filesystem capacity on the Stash host.
An inaccessible source can leave a partial line labeled **Known capacity**.
Network shares without a volume identity are counted by resolved share root;
distinct shares on the same physical drive cannot always be deduplicated.
**Refresh** checks capacity again. PNG exports include the capacity line.
**Show capacity** inside the plot controls toggles the line and adjusts the
vertical scale. It is enabled by default and stays selected when filters change;
the choice is restored on the next visit. PNG exports follow the checkbox setting.

Stash's native scene cards appear below the growth timeline, with 24 cards per
page, directly after the chart without explanatory paragraphs, following the
scene filters' sort order and direction. Cards include all
matching scenes, including those missing dates or sizes excluded from the plot.

Click two dates inside the growth plot to select an inclusive period in either
order. The plot highlights it and reports the size added alongside its controls;
scene cards show matching scenes for the selected date basis. In file modification
mode, a scene appears if at least one valid file falls in the period. **Clear
period** restores all matching scenes. Changing filters or date basis clears
the selection. Zoom controls remain available; PNG export includes the highlight.

**Date basis** offers **Created at** (the default, scene `created_at`),
**File modified at** (each file's `mod_time`), or **Scene date** (scene `date`,
the recorded date). Scene dates apply to all attached files; file modification
dates apply separately to each file. Changing the date basis keeps scene filters.

Switching statistics opens a separate URL with the corresponding native
default filters, so performer criteria are never carried into scene filters.
Both URLs support explicit filters and bookmarks.

Stash's native performer cards appear below the map, with 24 cards per page.
Cards follow the native filters' selected sort order and direction, including
when a country is selected. Changing sorting preserves the selected country.
Click a country to show only its performers within the current performer
filters. **Show all countries** clears the map selection. Changing the native
performer filters clears the country selection and updates both map and cards.

The Eckert IV equal-area world map counts each performer once by Stash's `country` field, combining
country codes and recognized country names. Colors use a logarithmic scale to
keep smaller counts distinguishable when one country dominates; the largest
count receives the lightest shade. Hover for exact counts, drag to pan,
scroll to zoom, or enable **Show numbers** inside the map. The map opens with a
closer view and adapts its height to the available width. Native filters appear
first, without a separate page heading.

The page reuses Stash's **native performer filter block**, including search,
the filter editor, every supported performer criterion, and saved filters.
Use the same controls and operators as on the Performers page. Filters are
converted by Stash and applied by the server; DirtyStats does not reimplement
their behavior. The map and exports include **all matching performers**,
regardless of the native list page size. **Refresh** reloads map metadata.
Filter state is stored in the DirtyStats URL and can be bookmarked.
Opening DirtyStats without query parameters applies Stash's saved default
Performers filter. Explicit URL filters override that default, as on the
Performers page.

**Export PNG**, inside the map, saves the displayed map, including its current zoom and labels.
Performers without a country are omitted from the map and reported as **missing
country**; values are never assigned to a guessed country. Country metadata
is interpreted as a single country, not split into guessed multiple origins.

Install DirtyStats and its **DirtyPlugins** dependency from the package source,
or copy both sibling directories to Stash's plugins directory, reload plugins,
and refresh the browser.
The repository's package builder discovers `dirtyStats.yml` automatically.

DirtyStats uses the suite's rounded action/select controls, shared field and
metric components, and visible pending/saving/saved/error feedback for display
settings. Its eight saved visual themes remain available. Charts read their
semantic colours from the effective page CSS, and reduced-motion mode disables
chart animation. Native Stash filters and performer/scene cards remain native.
Both filter dialogs use the shared DirtyPlugins dialog lifecycle; nested Stash
filter popups keep their own keyboard focus and Escape handling.
Common text and accent roles have measured contrast on every solid theme
surface; the small calendar count labels use a dedicated readable accent.
For safe documentation views, open a Stats route with `?docsCapture=1`; native
cards are replaced with placeholders and the capture mode follows suite links.
Dashboard filter dialogs also use a placeholder in capture mode so their
native result lists cannot expose media.

## Screenshots

These captures use `?docsCapture=1` and the De Stijl Dark suite theme; native
performer and scene cards are replaced by placeholders.

### Dashboard

![DirtyStats dashboard with the cast constellation, ratings, studios and ages](../../docs/images/dirty-stats-dashboard.png)

Wide Cast constellation and Performer vs scene rating widgets, each beside two
small ones.

![DirtyStats performer origin, content growth and quality efficiency widgets](../../docs/images/dirty-stats-widgets.png)

Performer origin at Large, above Medium Content growth and Quality efficiency widgets.

### Content growth

![DirtyStats content growth view with capacity line and forecast](../../docs/images/dirty-stats-growth.png)

The full view adds date basis, capacity, forecast, grouping, the range slider and
PNG export, below the native scene filter bar.

### Cast constellation

![DirtyStats cast constellation performer network](../../docs/images/dirty-stats-constellation.png)

The full view with every performer, with gender-coloured nodes sized by matching
scenes.

### Settings

![DirtyStats settings tab with the Stash header button toggle](../../docs/images/dirty-stats-settings.png)

The DirtyStats tab of the Dirty Plugins settings shows or hides the bubble
chart button, replaces Stash's statistics page and hides the widget titles.

## Bundled dependencies

- Apache ECharts **5.6.0**, Apache-2.0: https://echarts.apache.org/
  (`vendor/ECHARTS-LICENSE`, `vendor/ECHARTS-NOTICE`; its d3-derived treemap,
  force and number helpers are BSD-3-Clause, `vendor/ECHARTS-LICENSE-d3`). Only
  the chart types and components Stats uses are bundled. Used for interactive
  maps, charts, and the force-directed constellation; documentation:
  https://echarts.apache.org/en/api.html.
- ZRender **5.6.1** (ECharts' renderer), BSD-3-Clause: `vendor/ZRENDER-LICENSE`.
- tslib **2.3.0**, 0BSD: `vendor/TSLIB-LICENSE`.
- Natural Earth **1:110m Admin 0 Countries**, public domain:
  https://www.naturalearthdata.com/about/terms-of-use/.
  `vendor/world.js` contains simplified properties from
  https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_110m_admin_0_countries.geojson,
  excluding Antarctica. Boundary data reflects that dataset's conventions.

All chart assets are bundled. Only the three statistics under
[Compared with StashDB](#compared-with-stashdb) contact another service; the others
send nothing outside your Stash. Plugin code is MIT licensed; see `LICENSE`.

## Validation

Run `npm run build`, then `node --test tests/test_dirty_stats*.js` from the
repository root.
