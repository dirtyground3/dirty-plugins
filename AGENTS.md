# AGENTS.md

Guidance for working in this repository. See `README.md` for user-facing
documentation; this file covers architecture and the conventions to follow.

## What this project is

A collection of integrated plugins for [Stash](https://stashapp.cc/). Each
plugin ships as a self-contained directory under `plugins/`, and all of them
depend on the shared **DirtyPlugins** hub runtime.

## Repository layout

```text
plugins/
├── DirtyCaptions/       # embedded text subtitles via in-memory WebVTT tracks
├── DirtyPlugins/        # shared runtime: GraphQL, settings, React components, server program
├── DirtyFileExtractor/  # selection UI
├── DirtyMultiscreen/    # multiscreen playback UI
├── DirtyRank/           # battle/leaderboard UI
├── DirtyStats/          # statistics/visualization UI
├── DirtyTasks/          # file organization, additive encoding and tag updates
└── DirtyUI/             # theme, cards, menu bar and filter bar for Stash's own pages (AGPL-3.0)
native/dirtyplugins/     # Go module of the one server program, dirty-plugins-hub
tests/                   # Node test suites and opt-in Stash fixtures
scripts/                 # staged build, settings generator and plugin registry
schemas/                 # authored settings metadata, one <pluginId>.settings.json each
types/                   # the only global TypeScript declarations
.build/plugins/          # ignored installable output, never authored source
build_site.sh            # packages staged plugins for GitHub Pages
.github/workflows/       # deploy.yml publishes main and prerelease; release.yml releases prerelease;
                         # go-hub-install.yml, run by hand, checks the Go hub install on macOS and Linux;
                         # codeql.yml scans the code for security problems; scorecard.yml
                         # publishes the score behind the README badge
.github/dependabot.yml   # monthly dependency updates, as pull requests to prerelease
osv-scanner.toml         # known vulnerabilities that do not affect the plugins, with the reason
docs/images/             # censored screenshots used by the README
docs/*.md                # help pages the plugins link to, served from GitHub's main branch
docs/changelog/          # release notes, one <plugin directory>.md per plugin
```

Each plugin directory contains: `<manifest>.yml`, the JS/CSS assets it names,
`README.md`, and `LICENSE`.
Keep directory names stable — Stash installs by directory.

## Shared runtime (DirtyPlugins)

Everything common lives in `plugins/DirtyPlugins/`. Do not duplicate it in
plugins. Before writing new UI or data access, check `src/index.tsx` and the
typed public contract in `src/types.ts` for an
existing primitive:

- `DirtyPlugins.graphql` / `hubApi.graphql` — the only GraphQL client. Plugins
  must not call `fetch("/graphql")` directly.
- `hubApi.runPluginOperation`, `hubApi.getPluginSettings`,
  `hubApi.configurePlugin`, `hubApi.ui` — data and helpers.
- DirtyStats capacity and StashDB questions and DirtyMultiscreen persistence run as operations of
  `dirtyPlugins`. Those two plugin packages contain their UI and settings metadata.
- `hubApi.registerPlugin(pluginId, setup)` — the one registration entry point
  (see the conventions below).
- `DirtyPlugins.react` — shared components: `SettingsCard`,
  `SettingsSection`, `SettingsToggle`, `IconButton`, `StateView`, and other
  settings primitives. Prefer these over bespoke markup.
- `DirtyPlugins.react.useSettingsDraft` — typed loading, validation, dirty
  reporting and serialized autosave. Keep revision/conflict policy and workflow
  state local.
- `hubApi.registerSettingsPanel(pluginId, component)` — mounts a plugin's
  settings UI inside the shared hub.
- CSS custom properties prefixed `--dirty-ui-*` (tokens, radius, shadow, etc.)
  are the shared visual language.
- `plugins/DirtyPlugins/src/shared/` — the typed host binding (`host.ts`:
  `PluginApi`, `hub`, `React`, `ui`) and pure value helpers (`values.ts`). It is
  the only hub source compiled into the other bundles. Put only stateless code
  there; anything that must exist once (GraphQL client, settings, React
  components, debug log) stays on the hub object.

The typed contract in `src/types.ts` is enforced by `npm run typecheck`: `Host`
is the single description of the Stash plugin API and `HubApi` of the hub. The
build enforces the architecture rules (`SOURCE_RULES` and the boundary plugin in
`scripts/build.mjs`). Add a rule there rather than a test that matches source
text.

Every plugin manifest must declare the hub as a UI dependency:

```yaml
ui:
  requires:
    - dirtyPlugins
```

## UI and UX conventions

- Keep the interface homogeneous across plugins. Reuse the shared components,
  class-name prefixes, layout, spacing, and `--dirty-ui-*` tokens. A new plugin
  should feel like the others.
- Keep text out of the interface unless someone needs it to decide or to understand a state. Plugins and
  settings sections have no subtitles; explanations go in the README.
- Match established naming: CSS classes are prefixed per plugin (for example
  `ms-`, `dirty-rank-`, `dirty-tasks-`).
- Standard settings save automatically after a short debounce. Only DirtyTasks file organization
  keeps an explicit preview/confirm workflow because its strategy moves and
  renames files. Preserve that exception.
- Mark unsaved or invalid values visibly and protect against leaving with
  unsaved changes.
- Support the documentation-capture mode (`?docsCapture=1`) mechanics already
  used to blur private paths and adult media in screenshots.

## JavaScript and TypeScript conventions

- Run `npm run build` to stage all eight plugins under `.build/plugins/`. The
  build stages into `.build/staging`, renames the previous output to a backup,
  and promotes staging. Failed promotion restores the previous output; if a
  file lock also prevents restoration, `.build/plugins.previous` retains it
  and the next build recovers it. Builds never overwrite
  source or installed plugins.
- Install files are derived from the manifest: the manifest itself, its
  `ui.javascript` and `ui.css` entries, the registry's `chunks` and `extraFiles`,
  the hub's Windows program, launcher, program version and license list, the generated
  `settings-definition.json` for manifests with settings, `README.md` and
  `LICENSE`. `scripts/plugin-registry.json` holds only what cannot be derived
  (`directory`, `id`, `entry`, `chunks`, `generatedImports`,
  `bundledPackages`, `extraFiles`, `runtimeDirectories`). Never place runtime data, source tooling,
  or tests where they would be installed.
- `npm run build` stages minified release bundles without source maps for
  tests, packages and installs; property names are never mangled and
  `keepNames` preserves function/component names. `npm run build:dev` and
  `npm run build:watch` stage readable bundles with inline maps for debugging;
  never package or install a development build.
- Every plugin authors `src/index.ts` or `src/index.tsx` with internal imports,
  colocated types, and small TSX components, and compiles to one browser IIFE
  with the existing entry filename; its manifest's `ui.javascript` lists only
  that entry. Source manifests keep host metadata (identity, version, exec, tasks,
  hooks, dependencies, asset mappings).
- Stash loads every plugin's entry on every page. Code that only some pages
  need may be a registry `chunk` (source -> output under a `ui.assets`
  directory): the build compiles it as a separate ES module and turns the
  entry's `import("./module")` into an import of its served
  `/plugin/<id>/assets/...` URL; a static import of a chunk fails the build.
  Stash serves assets without Cache-Control, so that URL carries the chunk's
  content hash (`?v=`) and an updated entry never runs with a stale chunk.
  Stats keeps its pages in `assets/dirtyStatsPages.js` and ECharts with the world map in
  `assets/dirtyStatsCharts.js`; its entry holds only the routes, the header button and the
  `/stats` redirect, and loads both when a Stats page opens. Show such a component through
  `lazyComponent` (`shared/lazy.tsx`), which keeps it and offers a retry. Tasks keeps its settings
  panel in `assets/dirtyTasksPanel.js`; its entry holds only the monitors and
  the patch every page runs. The hub's backup import window is `assets/dirtyPluginsImport.js`.
  Values both files use (window events, keys) live
  in a module each imports, never in module state, since each file has its own copy.
- Write plain ES modules with named exports. Do not wrap a plugin's modules in
  `createX(dependencies)` factories; tests compile the modules they need on
  demand and replace an import where a fake is required
  (`tests/plugin_paths.js`).
- Selected settings metadata (keys, labels, descriptions, defaults, bounds,
  options and their optional descriptions, headed `sections`, `disabledWhen` rules, placeholders for numbers
  that may stay empty and `hidden` for a setting its plugin edits in its own
  interface, which stays out of the manifest and the settings page) and constants shared by
  TS and Go live only in
  `schemas/<pluginId>.settings.json`. The build generates `@generated/<id>.settings`
  TS modules in `.build/generated/`, the staged manifest's `settings:` section,
  each package's form definition, and the Go constants (`internal/*/*_gen.go`),
  which are committed: commit them with the schema change. The hub reads
  installed form definitions from the package folders beside its own on settings load.
  A bundle may import only the modules in its registry `generatedImports`.
  Never put `settings:`
  back into a source manifest that has a schema. Keep normalization, coercion,
  migrations and algorithms handwritten in each language.
- An entry is `hub?.registerPlugin(ID, () => { ... })`. The hub runs each
  plugin's setup once, attributes its debug log lines, and logs a failed
  registration once without retrying or undoing it. Imported modules must not
  install routes, patches, or listeners at load; do that inside the setup
  callback. Stash cannot unregister routes or patches, so plugins have no
  `destroy()` handles or instance keys; clean up only what a React effect owns.
  `window.DirtyPlugins` is the hub's own guard.
- Source is strict TypeScript (`tsconfig.json`). Run `npm ci` and
  `npm run typecheck`, which generates `.build/generated/` first; esbuild does
  not replace checking and TypeScript is never shipped to Stash. The only global
  declarations are in `types/stash-globals.d.ts`; use `import type` for hub types.
- Access the host through the shared binding: each plugin's `runtime.ts`
  re-exports `React`, `PluginApi`, `hub` and `ui` from
  `plugins/DirtyPlugins/src/shared/host`. Output stays classic
  `React.createElement`/`React.Fragment`. Never bundle
  React/ReactDOM or another plugin's implementation; type-only imports and the
  `shared/` folder are the only cross-plugin imports. Shared runtime APIs remain
  on DirtyPlugins; the hub exposes only members that a plugin uses.
- `npm run format` (Prettier, 120 columns) formats the TypeScript sources,
  `scripts/` and the JavaScript tests; `npm test` checks it. Run only that
  script: CSS, Markdown, vendor files and fixtures are not formatted.
  `.gitattributes` keeps every text file LF.
- Versions before 1.0.0 were developer builds. Do not keep compatibility with
  their APIs, URLs, file layouts or hub versions. Code that reads older stored
  data is removed only after a read-only check shows real data no longer needs it.
- Bundles target ES2020. Check browser behavior with the opt-in isolated Stash
  fixtures (synthetic media); `tests/library_copy_fixture.py` adds read-only
  checks against a path-redirected copy of the local library.
- Use `useMemo`/`useCallback` where existing code does; keep components small.

## Go conventions

- `native/dirtyplugins/` builds one program, `dirty-plugins-hub`. DirtyPlugins ships
  the Windows one and a launcher; every other system's is a package without a
  manifest, `program-dirtyPlugins-<os>-<arch>` (`PROGRAM_PACKAGES` in
  `scripts/build-lib.cjs`), staged beside the plugins. The launcher names the one it
  lacks or has too old and `src/program.ts` has Stash install it. Stash stops a
  download after 10 seconds, so keep every ZIP small. DirtyPlugins' manifest runs `./dirty-plugins-hub`; every other
  manifest with a backend runs `../dirtyPlugins/dirty-plugins-hub`, both with
  `interface: raw`. The build rejects any other command. Nothing on the server
  may need an installed runtime.
- `server_connection.PluginDir` identifies the calling plugin and selects its
  package (`internal/hub`, `tasks`, `rank`, `extractor`, `captions`) in
  `cmd/dirty-plugins-hub/main.go`. `args.pluginId` only names a settings owner.
- No process stays running between Stash calls: a resident one would block
  updates on Windows and need an autostart.
- Decode arguments and stored JSON into typed values at the boundary. Keep
  shared storage in `internal/storage` and child processes in `internal/media`;
  plugins use the same SQLite database rather than creating their own.
- Every call goes through `internal/protocol`: it reads the payload, logs
  started/finished/failed with the mode and duration and writes one JSON
  envelope. Backends the browser polls (Captions, DirtyTasks) log only failures.
  Never expose private paths in an error the browser shows.
- `scripts/build-hub.mjs` holds only the Go build. It, `scripts/zip_package.py` and the
  Go module without its launcher decide the date of the program packages, so nothing
  else offers them again.
- `CGO_ENABLED=0` for all five targets. A new module needs the same case as any
  dependency (see Dependencies); the build lists its license automatically.
- The `hubprobe` build tag adds operations only `tests/go_hub_install_probe.py` uses.
- Every build compiles the program for all five targets. Start the `Go hub install check`
  workflow by hand only after changing the launcher, the packaging or how the program is
  installed; no release waits for it otherwise.
- Python runs only the opt-in Stash checks and the packaging scripts, never plugin code. Write new
  tests in Go or JavaScript.

## DirtyUI conventions

- Change Stash's parts only through `patch.before` and `patch.after`, never
  `patch.instead`: the pages stay Stash's. Options switch styles on Stash's own
  elements through `data-dui` on the root; render only what Stash does not show.
- `inView.ts` turns on Bootstrap's `flip` for every label and small window. Do not move single ones with styles.
- A style rule exists only for a value that differs from Stash's own look. No
  `:has()` in rules for cards, and no rule for any element after another in any
  plugin's CSS: both make the browser restyle whole lists.
- A setting's name starts with its tab (`card`, `scene`, `performer`, `menu`,
  `filter` or `page`), or its section never shows.
- `stash-colors.css` is generated from Stash's stylesheet by
  `generate-colors.mjs`. That is why DirtyUI is AGPL-3.0; do not copy its code
  into the MIT plugins.

## Settings and data

- DirtyTasks is one plugin. Organization, encoding, tags, performers and backup
  share its registration, settings owner and task entry point. Keep Go code
  together in `internal/tasks`. Use legacy plugin identifiers only for imports
  and persisted keys that existing installations still read.

- `dirty_plugins.sqlite3` (WAL mode) in the DirtyPlugins directory is the
  authoritative store for settings and high-frequency data (for example
  DirtyRank rating pools and verdicts). It lives outside Stash entity
  hooks by design.
- Staged manifests declare typed `settings:` entries (generated from `schemas/`)
  so the hub can render controls, but plugins read/write values through the hub,
  not Stash config.
- Writes are debounced and serialized so an older request cannot overwrite a
  newer value. Keep that guarantee.
- Never force-add runtime artifacts (`.sqlite*`, WAL, backups, `__pycache__`)
  to the repository; `build_site.sh` also excludes them from packages.

## Dependencies

Prefer libraries already available through Stash `PluginApi`, the shared
DirtyPlugins code, and small plain implementations. DirtyStats has one existing
exception: modular ECharts 5.6.0 (with ZRender and tslib, pinned npm development
dependencies declared as `bundledPackages`) and Natural Earth map data, with
licenses under `plugins/DirtyStats/vendor/`. Register only the chart types and
components Stats uses in `src/echarts.ts`, the on-demand chart chunk. Keep these local to Stats; the other
plugins and the hub must not load a chart library. A new dependency needs a
clear use case, license inventory, offline packaging, and no equivalent shared
or native Stash capability. See `plugins/DirtyPlugins/STYLE.md` for the UI
component and theme conventions.

Dependabot's pull requests target `prerelease` and run no checks of their own, and
merging one publishes a candidate. Take the update into a branch, run `npm test` and
follow the release flow instead. Pin actions to a commit, with the version in a comment.
An entry in `osv-scanner.toml` holds only while its reason does: remove the ECharts one
before Stats uses the Lines series.

## Testing

Run the suite from the repository root, with Node and Go on PATH:

```powershell
npm ci
npm test
```

`npm test` builds once, then runs typecheck, the format check, `go vet` and
`go test`, and every `tests/test_*.js` suite through `node --test`.
Focused npm test commands also prepare staging. Running a test file directly
requires `npm run build` first, and again after changing source: a
missing build fails clearly, a stale one is not detected. Runtime tests use
staged path helpers; module tests compile authored source on demand. See
`tests/README.md` for details.

Add or update tests with behavior changes. Test behavior, not source text: the
build and the type checker enforce that plugins use the shared GraphQL client,
the hub's capture mode and its typed API.

## Build and release

Two branches publish Stash package sources on GitHub Pages:

| Branch | Package source | Versions |
| --- | --- | --- |
| `main` | `https://dirtyground3.github.io/dirty-plugins/main/index.yml` | Releases only: `X.Y.Z` |
| `prerelease` | `https://dirtyground3.github.io/dirty-plugins/prerelease/index.yml` | The next release candidate: `X.Y.Z-rc` for changed plugins |

Work reaches `main` only through `prerelease`. Never push work to `main`
directly:

1. Commit on a branch started from `main`, or from `prerelease` to continue an
   unreleased candidate.
2. Give each plugin whose runtime files change (bundle, manifest content,
   styles, backends) its next version with `-rc`, once per release: `1.0.23`
   becomes `1.0.24-rc`. Update the README version table and add the release
   note at the top of `docs/changelog/<Directory>.md`, both with the final
   version, `1.0.24`; a note shared by several plugins goes in each of their
   changelogs. README-only, changelog-only and staging-only changes keep
   versions. Every plugin's first TS/TSX release was `1.0.0`.
3. Optionally install the staged build locally (see Local install below).
4. Run `node scripts/release.mjs check prerelease`, then
   `git push origin HEAD:prerelease`. Add `--force` only to replace an
   unreleased candidate. `.github/workflows/deploy.yml` runs `npm test` and
   publishes `prerelease/index.yml`.
5. `.github/workflows/release.yml` then waits for approval in the `release`
   environment. Approval belongs to the user, after trying the candidate; never
   approve it yourself. Approving commits "Release …" without `-rc`,
   fast-forwards `main` and `prerelease` to that commit, publishes both
   sources and creates a GitHub Release per released plugin version
   (`node scripts/release.mjs github`: tag `<id>-v<version>`, text from the
   plugin's changelog entry plus a Full changelog link to the previous tag, only
   Releases that are missing). Write each release note as one
   `- **Plugin X.Y.Z:**` item with nested items for the details. A newer push to
   `prerelease` replaces a release that is still waiting.
6. After every push, check the runs with
   `gh run list --repo dirtyground3/dirty-plugins --limit 4`. A failed deploy
   leaves the previous packages published.

Rules behind the flow:

- `scripts/release.mjs` enforces the versions: `main` refuses `-rc`, each `-rc`
  must be newer than the version on `main`, and `prerelease` must contain every
  commit on `main`, so a release only moves `main` forward. If `main` ever gets
  a commit of its own, merge `main` into your branch before the next push to
  `prerelease`.
- Stash offers an update when a package's date is newer, not its version. The
  date is that of the last commit touching the plugin, the schemas it uses, or shared build inputs,
  so the release commit is what moves candidate installs to the final version.
- The workflow token may not push `.github/workflows` changes. Release such a
  candidate by hand with the commands in README, Releases.
- Repository rulesets block deleting or force-pushing `main`, deleting
  `prerelease` (force-push stays allowed to replace a candidate), and moving or
  deleting `*-v*` release tags. GitHub does not let a personal repository's
  ruleset exempt the workflow token, so `main` cannot also refuse direct pushes.
- GitHub Pages replaces the whole site on every deploy, so each deploy builds
  its own branch's source and copies the other one as published
  (`scripts/fetch-channel.mjs`). When both branches are at one commit, its deploy
  publishes both sources, so only a push to `prerelease` starts one. After a push
  to `main` alone, run `gh workflow run deploy.yml --ref main`.
- CodeQL scans each push to `prerelease`. `main` has only the weekly CodeQL and
  Scorecard runs.
- Local package build (needs Node dependencies, Go, Bash and Python):
  `./build_site.sh _site/main`. The package script builds staging and limits
  output cleanup to `_site/`. Package update identities include plugin source
  and shared build inputs. Do not commit generated `_site/` output.

## Local install (this machine)

Stash runs on port `9999` with `plugins_path: C:\Users\FABIO\.stash\plugins`.
Installed directories are the plugin IDs (not the repo directory names):
`DirtyPlugins`→`dirtyPlugins`, `DirtyFileExtractor`→`extractScenes`,
`DirtyMultiscreen`→`multiscreen`, `DirtyRank`→`dirtyRank`,
`DirtyStats`→`dirtyStats`, `DirtyTasks`→`dirtyTasks`,
`DirtyCaptions`→`dirtyCaptions`, `DirtyUI`→`dirtyUI`.


DirtyCaptions keeps subtitle payloads in memory: its backend converts through
FFmpeg stdout and its frontend uses data URLs accepted by Stash's default CSP.
Register tracks with the native source selector to preserve transcode timing
adjustments, and remove only plugin-owned tracks on cleanup. Do not persist
subtitle text or create sidecars as part of this playback feature.
The caption index stores fingerprints and status through shared storage metadata;
only its three owned scene custom fields are updated with partial GraphQL writes.
Preserve unknown/error results and hook-loop protection. Server hooks queue work;
optional refresh after Scan uses the browser's successful job-completion events. Deduplicate by job ID plus startTime in shared storage and skip
internal scans. Do not add timer-based library checks.
The persistent file-ID map must skip unchanged media before statting or probing
files. Discover changes using Stash's stored size, mod_time, and content hashes;
do not calculate hashes again. Preserve a separate forced reprobe action.
Playback reads the same map first: an unchanged file without subtitle streams
returns no tracks without media access, and a probe that matches the saved
result queues no index work. The player retries a request that got no answer
with a doubled wait and never reports it.
Caption choices belong in one Embedded captions criterion in the native scene
filter dialog. Reuse native enum criterion prototypes and value controls,
preserve unrelated custom fields in either criterion order,
and serialize URLs and saved filters as normal Stash custom-field criteria.

```powershell
# 1. Build and copy changed runtime files from staging.
npm run build
Copy-Item -LiteralPath .build\plugins\DirtyStats\dirtyStats.js `
  -Destination C:\Users\FABIO\.stash\plugins\dirtyStats\dirtyStats.js -Force

# The server program is .build\plugins\DirtyPlugins\dirty-plugins-hub.exe; copy it while no task runs.

# 2. Reload plugins in the running Stash.
Invoke-RestMethod -Uri http://localhost:9999/graphql -Method Post `
  -ContentType application/json -Body (@{query='mutation { reloadPlugins }'} | ConvertTo-Json)

# 3. Verify the loaded version and the served bundle.
$body = @{query='{ plugins { id version enabled } }'} | ConvertTo-Json
Invoke-RestMethod -Uri http://localhost:9999/graphql -Method Post `
  -ContentType application/json -Body $body
Invoke-WebRequest -Uri http://localhost:9999/plugin/dirtyStats/javascript -UseBasicParsing
```

Do not copy `__pycache__/`, `*.pyc`, or SQLite artifacts. Stash aggregates a
plugin's declared JS/CSS into `/plugin/<id>/javascript` and `/plugin/<id>/css`
(the individual source paths 404). Reloading does not refresh the browser: the
user must hard-refresh (Ctrl+F5) the Stash tab.

## Non-goals

These simplifications keep coming up and do not pay off.

- Another save framework. The shared save controller and `useSettingsDraft`
  exist; Rank's revisions, Stats' key merging and blocked encoding autosaves after a
  failed save are different policies, and Tasks organization keeps preview/confirm.
- One chart definition for Stats pages and dashboard widgets, or one table of
  Stats defaults. They share aggregates and leaf helpers; presentation,
  defaults and persistence keys differ on purpose.
- One filter representation or editor for the hub, Stats and Rank.
- One subprocess runner. Captions bounds in-memory output with a timeout,
  DirtyTasks encoding journals progress and cancellation, Extractor produces marker
  clips; only child containment is shared.
- Collapsing file organization, encoding and extraction into one workflow. Their
  plans, reservations, approvals and journals are different contracts.
- Removing caption caches, leases, unknown/error states or hook-loop
  protection, or adding timer-based library checks.
- Replacing rules mirrored in TypeScript and Go with one language. Browser
  previews need fast local math and the server must validate; parity fixtures
  keep them in step.

## Content safety

Never commit uncensored adult media. Any screenshot in the repository must
fully blur, pixelate, or cover every performer image, thumbnail, video frame,
and potentially explicit region before it is committed. Cropping alone is not
sufficient. Keep uncensored captures outside the repository and its history.
