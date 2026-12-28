# Dirty Plugins UI guide

The default suite style uses graphite surfaces, teal for primary actions and
selection, and warm amber for destructive actions. The shape is rounded and
slightly playful; labels, focus, control height, and status meaning remain
consistent in all eight suite themes. Inherit Stash's font by default. Keep Rank
medals, rating precision, and Stats data series as domain colours rather than
reusing save/error colours.

## Use the shared pieces

| Need | Use | Keep local |
| --- | --- | --- |
| Suite action | `DirtyPlugins.react.Button` or `.dirty-ui-button` on a DOM button | What the action does and whether it needs confirmation |
| Icon action | `IconButton` with an accessible label | The plugin-specific glyph |
| Labelled setting | `Field` and a native input/select/textarea | Parsing, validation, and the user's uncommitted value |
| Boolean setting | `SettingsToggle` | The setting key and help text |
| Settings draft lifecycle | `react.useSettingsDraft` | Serialization, revision/conflict policy, preview/run state |
| Page state | `StateView`, `SaveStatus`, `ui.notify` | Retry operation and data loading |
| Data summary | `Metric`, `Badge`, `Pagination`, `.dirty-ui-table` | Page size, columns, and domain meaning |
| Route action | `NavAction` with a `NavIcon` | Route and label |
| Browser page title | `react.usePageTitle(pluginName, viewTitle)` | Plugin name and current view label |
| Statistic navigation | `StatisticSelector` with `to` on each option, so the items are links | Available statistics and their routes |
| Secondary row actions | `ActionMenu` (⋮ overflow menu); an item with `items` opens them beneath it, and `content` shows a node such as a picker | Which actions are rare enough to hide |
| Modal | `react.Dialog` or `ui.manageDialog` for DOM-created content | Dialog body and data operation |
| Server folder setting | A read-only path with **Browse…** opening `ui.pickFolder` | Title and what the chosen folder saves |

Call `DirtyPlugins.react.usePageTitle("Plugin", "View")` in each route component.
The hub formats the title as `View - Plugin`, keeps native list loading from
replacing it, and releases it when the route unmounts. Pass the current view
label so titles also update when navigating within a plugin. Omit the view
label for a page titled with just the plugin name.

`Button` defaults to `type="button"`. A normal control is 2.5rem high; a
compact action is 2rem. Use `.dirty-ui-control-row` for mixed buttons and
selects. Shared selects have less internal padding than buttons, while their
outside height matches. Text and number fields use the same control height.
Use native Stash buttons inside native Stash components rather than replacing
their internals.

`Field` owns the label/control/help/error relationship. Give it a stable ID,
pass visible error text, and retain an invalid number or path until the user
edits it. `SaveStatus` distinguishes pending, saving, saved, invalid, and error
states. Ordinary settings autosave after a short delay; DirtyTasks' file-moving
workflow still requires preview, confirmation, and an approved plan.

## Tokens and themes

Use `--dirty-ui-accent`, `--dirty-ui-emphasis`, `--dirty-ui-text`,
`--dirty-ui-muted`, `--dirty-ui-border`, `--dirty-ui-surface-raised`,
`--dirty-ui-focus`, `--dirty-ui-success`, `--dirty-ui-warning`, and
`--dirty-ui-danger` for common roles. The CSS file also defines `--dirty-ui-space-*`,
radius, shadow, and control-height tokens. Read effective CSS values with
`DirtyPlugins.theme.readRole(root, property)` when JavaScript must draw chart
chrome; do not inspect `CSSStyleSheet.cssRules`, which can throw for a Stash
theme stylesheet from another origin. Stats' category palettes and ECharts
options stay in Stats. Chart presentation reads CSS roles when options are
built; literal white and black remain available for data outlines and labels.
The General settings tab stores `visualTheme` for all suite-owned surfaces.
`DirtyPlugins.theme.defaultKey` is `destijl-dark` (De Stijl Dark). Without a saved
suite theme, or with an unknown value, the suite displays De Stijl Dark without
rewriting storage. `theme.currentKey` and `theme.subscribe` let chart adapters react to a
change. The selected class sits on the document root, including portals;
only DirtyUI applies it to Stash's own pages.

The hub uses a few `#root`-scoped `!important` declarations for suite-owned
buttons, fields, and settings tabs. They counter later Stash theme rules so
Paper Picnic remains readable and expressive theme shapes remain consistent;
they do not target native cards or players.

The authored Stats base, panel, and alternate-panel surfaces keep body, muted,
primary, and accent-text roles at or above 4.5:1 contrast in all eight themes;
`tests/test_dirty_stats_contrast.js` measures those pairs. Paper Picnic uses a
darker amber only for calendar count text, leaving its decorative amber intact.
Other chart colours and translucent overlays still need rendered review.
Tag DNA cells choose light or dark labels from each cell's fill colour; the
shared Stats contrast test covers the gradient endpoints in every theme.

**De Stijl** (`destijl`) uses the supplied reference palette: coral `#dc5e5f`,
blue `#5b9acf`, grey `#dcdcdc`, and charcoal `#282828`. Square corners, solid
offset shadows, dark construction lines, and small asymmetric colour accents define
the theme. Page headers omit decorative strips to keep their height compact.
Main statistic/category selectors use solid blue fills, bold uppercase labels,
a narrow coral edge, and a modest offset shadow. Small text uses darker blue/red ink variants for contrast; coral
button labels use near-black. Its block fills use the hub's `--dirty-ui-icon-*`
tokens; there is no yellow in this palette.

**De Stijl Dark** (`destijl-dark`) shares the same geometry and artwork, with
charcoal surfaces and grey text. Its lighter blue and coral ink variants keep
text readable; filled blue controls retain charcoal labels in both variants.
Keep shared geometry in the combined De Stijl selectors and differences in
the palette tokens, including the select arrow and solid shadow.

**StockStash** (`stockstash`) copies Stash's own stylesheet: slate surfaces
`#202b33`/`#30404d`/`#394b59`, flat `#137cbd` primary and `#db3737` danger
buttons at regular weight, sunken text fields, underlined tabs, black setting
dividers, one-pixel card rings, and monochrome navigation icons. Only the
primary text role leaves the stock value: `#4fb2f1` instead of the link colour
`#48aff0`, which measures 4.4:1 on a card. The values are fixed, so a third-party
Stash theme does not recolour it. Rank's King of the Hill keeps its gold game-mode
palette here too. Its rules use `:is(#root, body)` so one selector covers body
portals and still outranks the hub's `#root` rules.

## Navigation icons

`react.NavIcon` draws the header icons `hub`, `stats`, `multiscreen`, `battles`,
and `leaderboards`, with one set for each suite theme, and follows a theme
change. The artwork lives in `components/NavIcon.tsx`, so a plugin only names its
icon and a new theme adds a complete set there. Colours are literal because
Stash's navbar keeps the host theme: check them against that navbar, not the suite
surfaces. De Stijl's icons have no border and no ground of their own, so their
lines take the bar's text colour. The drawing helpers and palettes are in
`src/shared/iconArt.tsx`, which DirtyUI's icons for Stash's menu pages use too.
Every icon sits in a 20px box. Retro Arcade sprites draw at 16px so their pixels
stay at a whole-number scale. A Stash theme that sizes navbar icons itself, as
Refract does at 14px, wins: do not override it.

## Dialogs and native content

`react.Dialog` renders in `document.body`; give it an accessible label or
labelled-by heading. `ui.manageDialog` applies the same initial focus, Tab
loop, Escape handling, stacked scroll lock, and focus return to DOM-created
dialogs such as FileExtractor's folder picker. Both APIs accept
`allowNativePopup` when Stash filters open a nested modal outside the dialog.
Wrap Stash's filtered list in `.dirty-ui-native-filter` when a dialog uses it only
for its filter: that keeps the search, saved filters and filter button and hides
the list's other tools. Add `.dirty-ui-native-filter-sort` where the order counts.
Give the list an `extraCriteria` key that starts with `dirty`, so DirtyUI does not
read on in it. `.dirty-ui-native-filter-overlay` and
`.dirty-ui-native-filter-dialog` are the window for it.
The integrated Stats dialogs use the `--dirty-ui-layer-integrated-dialog`
levels (1030/1040) so native popups can rise above them. The standalone picker
uses `--dirty-ui-layer-standalone-dialog` (12000); toast messages use 12050.
Do not assign the standalone layer to a dialog that contains native filters.

Use `DirtyPlugins.native.loadComponent` or `ensureComponents` for the Stash
PerformerCard, ScenePlayer, and filter modules. These helpers deduplicate
loading; they do not replace the native component or its theme. Keep voting,
playback, and filter ownership in the plugin. Limit native compatibility CSS
to a plugin-owned wrapper; retain fallbacks where the native component may be
unavailable.

Stats keeps narrowly scoped `!important` overrides around Stash's generated
filter toolbar, dropdowns, native card memorial border, and its Paper/Arcade
theme buttons. These override host or generated component rules that are not
under the suite's markup control. The visually hidden helper also uses one
`!important` to resist host display styles. Do not move these selectors into
global hub CSS. FileExtractor's action `[hidden]` rules likewise override
fixed-position display styling and must remain in its own stylesheet.
Stats' native filter toolbar also removes Stash's 42px maximum height and
clipped overflow so its wrapped controls and dropdown remain visible at 360px.
Rank keeps separate native-card and fallback-card selectors: the native card
retains Stash's layout and theme, while the fallback needs suite-owned card
layout when Stash's component is unavailable. Capture rules cover both paths.

## Capture and review

`?docsCapture=1` is the suite capture mode. Use `captureEnabled` and
`captureUrl` for detection and navigation. Capture stays active during Stash's
in-page filter URL rewrites; `?docsCapture=0` turns it off, and a full reload
without the flag starts a normal page. Replace or cover every performer image,
video, canvas, and private path with an opaque placeholder, including content
inside body portals and content added after initial render. The synthetic
fixtures in `tests/fixtures/` are safe to inspect without Stash data. Check
every real screenshot before committing it; no uncensored adult media belongs
in this repository.

Check keyboard focus, Escape/Tab in dialogs and nested native popups, reduced
motion, 360px width, and all suite themes.
Run the affected Node and Go tests. The shared source
uses PluginApi React and CSS served by Stash. Run `npm run build` to stage
installable files in `.build/plugins/`; each plugin's TS/TSX compiles to one
guarded browser IIFE. Release builds carry
no source map; `npm run build:dev` adds an inline map for debugging. Components
use the same shared primitives and tokens through typed runtime adapters.
Write TSX.
Keep a plugin's one-time route and PluginApi patch registrations inside its
`registerPlugin` setup: Stash cannot unregister those integrations when it
reloads an asset, so the hub runs each setup once. Component effects are
different; disconnect their observers
and remove their listeners or timers when the component unmounts. The
Multiscreen bundle uses this split so a repeated asset load does not stack
navigation links or patches, while player and visibility effects still clean
up with their tiles.

## Dependency inventory

PluginApi supplies React, ReactDOM, router, Bootstrap components, icons, and
Stash component loaders. Stash supplies native cards, filters, player, and
their internal GQL hooks; suite-owned data requests use the hub GraphQL client.
The Go program uses the standard library, `golang.org/x/sys` and `modernc.org/sqlite`; `THIRD-PARTY-LICENSES.txt` in the DirtyPlugins package
lists every module it contains. DirtyStats alone bundles the parts
of Apache ECharts 5.6.0 it uses (Apache-2.0, with d3-derived layout code under
BSD-3-Clause), ZRender 5.6.1 (BSD-3-Clause) and tslib 2.3.0 (0BSD). These are
pinned npm development dependencies that `src/echarts.ts` imports modularly and
the registry declares as `bundledPackages`; their license and notice files ship
under `vendor/`. Natural Earth map data (`vendor/world.js`, public domain) is
also bundled. No other plugin should acquire these assets simply to share a
control or colour token.

Build-only dependencies are pinned in `package-lock.json`: TypeScript 5.9.3
(Apache-2.0), esbuild 0.28.2 (MIT), YAML 2.9.1 (ISC), and React 18 type definitions
18.3.31 (MIT), matching local Stash's React 18.3.1 API. React types depend on
`@types/prop-types` 15.7.15 and `csstype` 3.2.3 (all MIT). esbuild's platform
binary packages are MIT. None of these packages, generators, or type
declarations are installed into Stash.
