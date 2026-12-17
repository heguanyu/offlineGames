# offlineGames — repo notes for Claude

PWA hub of offline games for airplane-mode iPad play, plus online multiplayer (麻将 + 斗地主). The same
Node process (`server/index.js`) serves BOTH the static site AND the WebSocket lobby/game
backend, on Azure App Service. **Deployment is LOCAL-ONLY** (2026-07-09): run
`tools/deploy-azure.ps1` (az CLI zip-deploy; Kudu/Oryx builds deps server-side on the Azure Linux
runtime). There is NO CI/CD — both GitHub workflows (Pages mirror + Azure deploy) were
decommissioned and the Pages site disabled; the `github.io` entry stays in the server CORS
allowlist only as a safety net for stragglers on the old origin. A push does NOT deploy —
pushing and deploying are separate, deliberate steps.

## Online server endpoint — single source of truth
The WebSocket backend host is defined in ONE place: `games/mahjong-common-online/server-url.js`
(`ONLINE_SERVER` + `serverUrl()`). Every online client imports `serverUrl()` from it — the lobby
(`mahjong-common-online/lobby.js`) and each game page (`mahjong-tianjin/main.js`,
`guobiao/main.js`, `doudizhu/main.js`). **Do NOT hardcode the backend host (`wss://…azurewebsites.net`) anywhere else.**
The production socket uses `ONLINE_SERVER` + `ONLINE_PATH`, including clients on the old host. The server's matching CORS
allowlist is `ALLOWED` in `server/index.js` (env `OFFLINEGAMES_ALLOWED_ORIGINS`, or `ALLOWED_ORIGINS` when standalone).

Current backend: `panoply.azurewebsites.net/offline-games/` (Azure App Service, West Central US,
resource group `panoplyRg`). Panoply stages this checkout under `offline-games/` and mounts its
HTTP + WebSocket handlers inside the existing Panoply Node process. Games keep their own persistent
`/home/data/mahjong.db`; Panoply auth remains in `/home/data/panoply.db`. The old hostname remains
allowed for compatibility. `tools/deploy-azure.ps1` delegates to the sibling Panoply deployment;
`-PrepareOnly` builds the combined archive without publishing. Both checkouts are required.

**Keep the Azure runtime pinned to `NODE|22-lts`.** `better-sqlite3@11` ships NO
prebuilt for Node 24 (ABI 137), so on Node 24 Oryx recompiles it from C++ (node-gyp) on EVERY deploy
— slow and it wedges Kudu on the B1 instance. Node 22 (ABI 127) has a prebuilt → `npm install` just
downloads it → fast, reliable deploys. SQLite's file format is version-independent so the DB carries
over. Don't bump the App Service to Node 24. (Same gotcha bit the sibling `panoply` project.)

## Online is multi-game — seat count + table driver are per-game
`server/index.js` hosts one table per game in the `GAMES` registry; each entry declares `kind`,
`seats`, `label`, `page` (mahjong: `ruleset`). The lobby/reconnect/score plumbing is seat-count
agnostic (no hard-coded 4). Two table drivers share the `{ type:'game', ev, view }` protocol:
- **mahjong** (`kind:'mahjong'`, 4 seats) → `server/table.js` + a `server/rulesets/*.js`.
- **斗地主** (`kind:'poker'`, 3 seats) → `server/poker-table.js`, which runs `games/doudizhu/`'s
  engine + AI **directly** (no DOM). A 锅 ends the hand AFTER any player first reaches `DOU_POT_TARGET`
  (default 100) points.

The server pushes ABSOLUTE-seat redacted views; the client rotates so the receiving human is seat 0.
For 斗地主 that lives in `games/doudizhu/backend.js` `RemoteBackend` (`buildView`/`mapEvent`) — its
`buildView` rebuilds a Game-like view exposing `validatePlay`/`roleOf` so `main.js` + the local
auto-select AI render online identically to offline. Same lobby page (`mahjong-common-online`,
`?game=doudizhu`); the 3-seat triangle layout is selected by `SEATING` in `lobby.js`.

## Navigation — ALWAYS `location.replace`, never push a history entry
The hub, lobby, and each game/tool are separate pages. On iPad/iOS the edge-swipe just walks
the browser history, so any pushed entry becomes an accidental "go back/forward" mid-game. The
rule, repo-wide:
- **Every page loads `app-nav.js`** (`<script src="…/app-nav.js"></script>` in `<head>`, path
  relative to the page). It intercepts same-origin `<a>` clicks and converts them to
  `location.replace` (leaving `#` anchors, `target="_blank"`, downloads, and external/`tel:` links
  alone). A new page → add the script tag, or its links push history.
- **Never assign `location.href = …` / `window.location = …` / `location.assign(…)`** for
  in-app jumps. Use `location.replace(url)`. On-screen back buttons use
  `onclick="event.preventDefault(); location.replace('../')"` (see `fileshare`) so
  they work even before `app-nav.js` runs.
There should be **zero** `location.href=`/`window.location=` assignments in the repo (grep before
adding one). `app-nav.js` itself is the only allowed place that calls `location.replace` on clicks.

## Before every push
Bump the `CACHE` patch version in `sw.js` (it busts the offline asset cache). When adding a new
static file that a cached page imports/loads, also add it to the `ASSETS` list in `sw.js` — or to
**`MEDIA`** if it is artwork/audio/a big vendor lib (see the next section) — or offline play breaks
on a missing module. To ship: push, then run `tools/deploy-azure.ps1` (pushing alone deploys nothing).

## Two cache tiers — `ASSETS` (per version) and `MEDIA` (per content) — v1.1.0
`CACHE` is named for the app version, so **everything in `ASSETS` re-downloads on every deploy**.
That was fine when the list was code; it was not fine at 16.6 MB, ~15 MB of which was voice sprites
and tile/card artwork that had not changed in months — a one-line fix cost every user sixteen
megabytes, and on a weak link the update never finished. So `sw.js` now has **two** lists:

- **`ASSETS`** — code, CSS, HTML, small icons (~1.2 MB). Version-keyed, re-fetched every release.
- **`MEDIA`** — voice sprites, tile/card images, oversized vendor libs (~15.3 MB). Hashed by
  **content** into **`assets.json`** by `tools/build-asset-manifest.mjs`, and cached in
  **`MEDIA_CACHE` (`offline-games-media`)**, which `activate` deliberately does **not** delete.

These are equally **required** — a mahjong table with no tile images is not a game — so the install
still guarantees them: it is all-or-nothing across both phases, and a media file that will not
download fails the update exactly like a missing module. It simply fetches only the entries whose
hash differs from the `__media-versions` record the bucket already holds, which for a normal release
is **none**. Modules (`voice` / `image` / `lib`) group the manifest for legibility; the download unit
is the individual file. The bucket is **shared with every sub-hub**, so `mahjong-common`'s voice —
listed by both `sw.js` and `sw-mj.js` — is stored and fetched once. `gen-subhub.js` filters `MEDIA`
by the same profile prefixes as `ASSETS`, and `/assets.json` is never served from cache (a cached copy
would carry the previous build's hashes and skip a real change).

`assets.json` is **git-ignored and rebuilt on every deploy**, after `pack-voice.js` (it hashes that
output) and before staging. Packing is deterministic — verified by `test/asset-manifest-test.mjs` —
so regenerating the sprites does not by itself change any hash. Guarded by
`node test/asset-manifest-test.mjs` (no browser needed): manifest accuracy, tier disjointness, and a
fake-worker install proving an unchanged release re-downloads nothing.

## Theming — shared token layer, never hardcode colors
Colors live in ONE place: `shared/theme.css` defines a semantic token vocabulary
(`--bg/--bg-alt/--panel/--panel-2/--fg/--sub/--muted/--accent/--accent-dim/--on-accent/--good/--bad/--warn/--border/--quote/--emote-plate/--scrim/--shadow`)
across 4 palettes selected by `html[data-theme=…]`: **mocha** (dark default), **latte** (light),
**midnight** (the old hub/fileshare blue), **sepia** (warm reading). `shared/theme.js` is a PLAIN
(non-module) `<head>` script that applies the theme before first paint (no flash), persists the
choice **per page** (key `og-theme:<scope>`), and syncs `<meta name="theme-color">`. Both files are
in the `sw.js` ASSETS precache — keep them there.

A themed page:
- sets `<html data-theme-scope="…">` (its persistence bucket) and optionally
  `data-theme-default="midnight"` (out-of-box palette; defaults `mocha`);
- loads `<script src="…/shared/theme.js"></script>` in `<head>` and
  `<link rel="stylesheet" href="…/shared/theme.css">` BEFORE its own stylesheet;
- **styles only with the tokens above — no hardcoded hex** (the one exception: intrinsic overlays
  like a media lightbox or the QR white plate, which stay fixed regardless of theme);
- mounts a picker with `window.Theme.buildPicker()` (see `reader/main.js`, `nga/main.js`).

Currently wired: reader, nga, fileshare, hub (`index.html`). **Games are intentionally NOT themed**
— board/pool/card CSS keep their tuned dark look (felt/tiles/cards + canvas surfaces). If that ever
changes, do chrome-only token conversion (menus/buttons/HUD/scoreboards) and keep game surfaces
fixed. To add a palette: add one `html[data-theme="id"]{…}` block filling every token, then add the
id to the `THEMES` list in `theme.js`.

## Sub-hubs — shareable, scoped entries (e.g. /mj/)
A sub-hub exposes a SUBSET of the site to share with someone (e.g. `/mj/` = 天津麻将 only,
offline + 联机 on the same server/tables; not linked from the main hub). Because everything is
plain ES modules, code is already split per game — only the hub page and the SW precache span
the whole site. So a sub-hub is: a committed landing page (`mj/index.html`, plants the
`hub-home` sessionStorage marker so 返回大厅 comes back to it — see `shared/hub-home.js`) + a
GENERATED service worker `sw-<name>.js` (git-ignored; `tools/gen-subhub.js`, run by the deploy
script) — sw.js verbatim with a filtered ASSETS list + its own cache name, version inherited
from sw.js. Profiles in `tools/subhubs.json`: a new partial hub = one profile entry (path
prefixes) + one landing folder. `test/subhub-test.mjs` guards the subset + navigation loop.

## Voice clips — packed "sprites" (generated, not committed)
The raw per-clip voice WAVs (`games/**/voice/<set>/*.wav`, ~291 files) are the **source of
truth** and stay in the repo. `tools/pack-voice.js` concatenates each voice set into one
`games/**/voice/packed/<set>.wav` "audio sprite" + a `packed/manifest.json`
(`slug → {offset, duration}` seconds); the runtime decodes one buffer per set and plays each
clip as a slice. This is what the SW caches (~7 files, not ~291) — the per-file count was what
made a full offline update crawl. The `packed/` output is **git-ignored and regenerated on every
deploy** (`tools/deploy-azure.ps1` runs `node tools/pack-voice.js` before
staging). **Run it locally (`node tools/pack-voice.js`, zero deps) after changing any raw clip**,
or the served/cached sprites go stale. The loaders (`mahjong-tianjin/sound.js`,
`doudizhu/sound.js`) fall back to per-file fetches if `packed/manifest.json` is absent (e.g.
unpacked local dev).
