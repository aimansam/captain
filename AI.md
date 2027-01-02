# AI Development Guide

This file is the working guide for AI coding agents contributing to Captain. Read it together with
[CONTRIBUTING.md](CONTRIBUTING.md) and [docs/architecture.md](docs/architecture.md).

## What Captain is

Captain is a single-container Docker control panel: a Node.js/Express backend, a React/Vite web
app, SQLite for Captain's own state, and bundled Trivy (scanning) and copa (image patching).
There is no external database, agent, or build service.

The demo backend (`server/src/demo.js`) serves fake data without Docker and is used by the test
suite. The production backend (`server/src/docker.js`) is the real implementation. Both must
expose the same backend namespace and behavior.

## Ground rules

- Keep it small and dependency-light. Prefer existing helpers and a few lines of code over a new
  package. Do not add a dependency without a clear reason.
- Anything destructive (removing containers, volumes, images) must be explicit, previewed, and
  refused when it would touch something in use.
- Every state-changing operation must be refused in `READ_ONLY` mode. The same rule applies to
  background jobs, scheduled actions, work done or resumed when Captain starts (`docker.js` runs
  `backfillBackups` and `resumeChecks`), and operations the web UI offers. `core/docker-guard.js`
  refuses every Docker request but reads in that mode, as the last line of defence; code that
  would write still has to check first, so it says why and leaves its own records right. The docker
  CLI (`spawn`/`execFile`) doesn't go through it.
- Any operation that replaces an image must record what it replaced so it can be reverted. A
  patch keeps the previous image under `<tag>-original` and switches to `<tag>-patched`. A
  `-original` tag (`isBackupTag` in `patching/refs.js`) is never an image's name to patch, check
  or switch, with or without a switch record: naming a patch after one backed it up again on each
  round (`app:1-original-original-…`). Cleanup never offers or removes the originals or the
  patched copies of active switches (`keptForPatches`): a copy whose containers weren't recreated
  looks unused but is still needed. When a switched tag is gone altogether, `targets.js` puts the
  original back on it before forgetting the switch.
- Servers must never log or expose secrets (passwords and their hashes, `SESSION_SECRET`, cookies, Docker
  credentials). Never commit `.env`. Child processes get a minimal environment built for them
  (`childEnv()` in `deploy/rebuild.js` for compose, `scanEnv()` for Trivy, an explicit `env` for
  copa), never Captain's own `process.env`. The same goes for the helper containers, which run
  from Captain's image: its `dc` runs compose under `env -i`, because the image's
  `CAPTAIN_VERSION` would otherwise beat the tag in install.sh's `.env` and pin every update to the
  running version.
- The Content-Security-Policy (`app.js`) allows scripts and styles from Captain itself only: no
  inline `<script>` or `<style>` in `web/index.html` (what runs before the first paint is
  `web/public/theme.js`), and nothing loaded from another site.
- `/healthz` is public: only whether Captain, Docker and the scanner work, no versions.
- Keep the demo backend in sync. Add or change API behavior in the real backend and mirror it in
  `server/src/demo.js` when the demo/tests should support it.
- Put shared logic in pure modules (`security/remedy.js`, `security/score.js`, `security/engines.js`, `security/scanner.js`
  helpers, `patching/patch.js`, `patching/refs.js`, `containers/cleanup-rules.js`,
  `containers/states.js`, etc.) so the
  real backend, demo backend, and tests can all use it.
- A container that is up is `isActive()` (`containers/states.js`, `web/src/containerState.js`):
  running, restarting or paused. Stop, Stop all, the Running filter and "is it in use" checks use
  it, since a crash-looping container is `restarting` between attempts and never stops on its own.
  Keep `state === 'running'` only for live stats and reachable ports.
- Match surrounding style. There is no formatter; run ESLint.
- Add a line under `## Unreleased` in `CHANGELOG.md` for user-visible changes (create the heading
  at the top if the last release removed it). Update the docs when behavior, API,
  configuration, or workflows change. The README is kept compact (one-line features, three
  screenshots, quick start, keeping it safe, a one-line docs index); details go in the page for their area: `docs/install.md`
  (install script, mounts, updating Captain), `docs/features.md` (dashboard, containers, ports,
  cleanup, system), `docs/security.md`, `docs/patching.md`, `docs/compose.md`, `docs/settings.md`
  (the Settings page and every variable), `docs/ci-cd.md`, `docs/comparison.md` (Captain next to
  other tools; keep its licenses and claims checked). A new page also goes in the index in
  `docs/README.md` and the README's docs line, and in `nav` in `mkdocs.yml`.
- The headline is **Ship secure Docker containers**, followed by "vulnerable packages and risky
  settings in the containers you build and run". It is in `README.md`, `landing/index.html` (also
  `og:title` and `og:description`), the `Dockerfile` label, `scripts/screenshots.py` (the link
  preview picture) and the GitHub repo's description: change them together. Page titles and
  descriptions keep "Docker security dashboard", which is what people search for. Don't claim that
  Captain scans source code, lockfiles or pull requests: it doesn't.
- The website https://captain.aimansam.my/ (the repo's homepage; a custom domain set in the repo's
  Pages settings) is built by `scripts/build-site.sh`, run by `.github/workflows/docs.yml`: the
  landing page (`landing/index.html`, static HTML styled with Tailwind CSS and daisyUI, nothing
  loaded from another site) at the root, and the docs under `/docs/`, built from
  `docs/` with Zensical (Material for MkDocs' successor, pinned in `.github/docs/requirements.txt`,
  reading `mkdocs.yml`). The landing page's packages (`landing/package.json`, `npm ci
  --ignore-scripts --prefix landing`) only build its CSS: `landing/site.css` takes the app's
  colours from `web/src/theme.css` and becomes `site.css` with just the classes `index.html` uses.
  Its font is the app's Inter, cut down by `scripts/site-font.py` to the characters the page uses. Its images are WebP copies `scripts/site-images.py` makes of the
  screenshots in `docs/` at build time, each with a light one (`patch.png`, `patch-light.png`), so
  keep their names. The theme button overrides the system's theme through `data-theme` and the
  `<source data-light>` of each picture. Text there that quotes the score's percentages has to follow
  `docs/security.md`. Each docs page also gets a redirect at its old address (`/install/` ->
  `/docs/install/`), so a landing page path must never take a docs page's name. Pull requests build
  it with `--strict`, so a broken link or anchor fails. The same Markdown is read on GitHub: link within `docs/` with
  relative paths, and outside it with absolute `https://github.com/aimansam/captain/...` URLs.
  Local preview: `pip install -r .github/docs/requirements.txt && zensical serve` for the docs alone,
  or, after the `npm ci` above, `sh scripts/build-site.sh && python3 -m http.server -d _site` for the
  whole site as published (`ZENSICAL=` and `PYTHON=` point it at ones outside `PATH`, the Python with
  Pillow); `site/` and `_site/` are ignored.
- The landing page repeats the README's claims (the six features, one container, amd64 and arm64,
  HTTPS by default, MIT, the install and demo commands): change it with them, and check it in a
  browser in light, dark and phone widths. Its links into the docs are relative (`docs/install/`)
  and must name pages that exist; the build doesn't check the landing page's links.
- The domain: a `captain` CNAME to `aimansam.github.io` in Cloudflare, **DNS only** (the proxy would
  stop GitHub renewing its Let's Encrypt certificate), with Enforce HTTPS on. The domain lives in the
  Pages settings, not a `CNAME` file (Actions deploys ignore one). GitHub forwards the old
  `aimansam.github.io/captain/...` addresses to it. If the certificate stays unissued, removing the
  domain and adding it back starts the request again (`gh api -X PUT repos/aimansam/captain/pages`
  with `cname`).
- Also the ones that drift quietly: the
  code map in `docs/architecture.md` (a new module or component folder),
  `docs/troubleshooting.md` (a new error a user can hit, under its area) and `docs/backup.md`
  (new state, and whether backups include it). Plans go in `roadmap.md`, not the README.
- All code is MIT and no paid edition is planned: the earlier Captain Teams plan was dropped, and the
  maintainer may look at one again after 100,000 downloads. Don't add paid features, license keys or
  a waitlist, and no feature that exists may later move behind a paywall.
- Update this guide in the same change whenever development changes what it describes: a new
  module, page, script, workflow, convention or verification step, or a rule that no longer holds.
  Work isn't finished until `AI.md` matches the code.
- A new setting goes everywhere a user sets it: `.env.example`, the `environment:` list in
  `docker-compose.yml`, the generated compose file in `scripts/install.sh` and its copy in
  `installCompose()` (`core/captain-config.js`), and the configuration reference in
  `docs/settings.md`. In both compose files a new setting is a bare `KEY:` line, so it is passed
  on only when set in `.env` and Captain's own default applies otherwise;
  `test/captain-config.test.js` fails when a key from `SETTINGS`, `HOST_SETTINGS` or
  `.env.example` is missing from either. Do not leave settings that no longer do anything. If
  Captain can apply it while running, also add it to `SETTINGS` in `core/settings.js` (so it shows
  on the Settings page) and read it from `process.env` when it's used, not once at startup; if it
  is set up once (a timer, a cache), redo that in `settingsChanged` in `docker.js`.
- Commits and pull requests carry no AI co-author trailers or "generated by" lines.
- Do not commit `.kilo/`, `.env`, `web/dist`, `node_modules`, local logs, or
  `docker-compose.override.yml`; they are local tooling/runtime files or git-ignored.

## Local setup

Node 22+ is required. Docker is optional for demo mode.

```bash
# Demo backend, no Docker needed (http://localhost:8787)
cd server && npm install
# Sign in as admin, sam (operator) or kim (viewer), password demo (DEMO_USERS in demo.js)
DEMO=true npm start

# Web dev server with hot reload (http://localhost:5173, proxies /api to :8787)
cd web && npm install && npm run dev
```

Real backend without Docker Compose:

```bash
cd server && DATA_DIR=/tmp/captain-dev npm start   # the setup code is in its output
```

## Verification before handing work back

Run the same checks as CI:

```bash
cd server && npm test && npm run lint
cd web && npm test && npm run lint && npm run build
```

A server test that imports `src/docker.js` imports `./temp-data.js` first: that module opens its data
folder on load, which is the machine's own `/data` otherwise.

- Server tests use `node:test` against `demo.js` and pure modules. Add regression tests for every
  bug fix and new API behavior. Tests must pass without a Docker daemon.
- Web tests use `node:test` for pure browser helpers; UI changes should still be tested through
  lint and a production build, and checked in a browser for layout/responsive behavior.
- Shell scripts are checked with `shellcheck -s sh scripts/install.sh scripts/uninstall.sh scripts/scan-image.sh scripts/ghcr-cleanup.sh scripts/build-go-tool.sh scripts/build-site.sh`
  in CI; keep them POSIX `sh`.
- CI builds the image and runs `scripts/scan-image.sh captain:ci`, which scans it with the Trivy
  it bundles and fails on fixable high or critical findings in its Alpine and Node packages
  (findings in the bundled trivy and copa binaries are listed, not failed). Run it locally after
  Dockerfile or dependency changes.
- For browser checks, run the demo against the built web app
  (`DEMO=true WEB_DIR=../web/dist npm start` in `server/`). Restart it after
  server changes and rebuild the web app after UI changes; a running demo keeps the old code.
- If a change affects what the screenshots in the README or docs show, regenerate them with
  `scripts/screenshots.py` (see its header). Run it against a freshly started demo (it saves a
  compose change and creates a project, so a second run on the same demo fails), look at every
  image before committing, and move the mouse off the rail before a shot so no tooltip shows. The
  demo reports Captain's version as the newest release in `CHANGELOG.md`, so the System screenshot
  stays current without edits. `screenshots.py social docs` makes only `social-preview.png` (the
  website's link preview) from `security-score.png`; GitHub's copy is uploaded by hand in the
  repository settings.
- After changing `docs/`, `landing/`, `mkdocs.yml` or `scripts/build-site.sh`, run
  `sh scripts/build-site.sh` (the docs build is `--strict`) and look at the result.
- If testing the local Docker deployment, rebuild and restart:
  `docker compose build captain && docker compose up -d captain`, then check `/healthz`. Do not
  assume the running container has the current source tree.

## Code map

Server (`server/src/`): modular monolith with `docker.js` as composition root over a shared `ctx`.

- `app.js`: Express setup, origin/host checks, JSON body limits (10 KB by default; compose saves
  get 1 MB), `READ_ONLY` blocking, and signing in with an API token or single sign-on.
- `http/roles.js`: what each role may do (`refusal`), the API tokens and the limit on guessing them.
  Viewers are read-only; compose files (reading included), settings, restoring a backup, starting a
  self-update, its pinned-version edit (reading included) and its settings are admin only, for
  accounts, tokens and SSO alike. Put a new admin-only route in `ADMIN_ALWAYS` or
  `ADMIN_WRITES` there. API routers must stay `caseSensitive` and `strict`: Express otherwise answers
  `/Settings/` too, which path rules miss. `test/roles-hardening.test.js` tries other spellings of
  every route.
- `http/sso.js`: the single sign-on user of a request. The header counts only on a connection from an
  address `TRUST_PROXY` names; a hop count or `true` fits every address, so it's refused (logged once).
- `http/auth.js`: signing in, always with a username and password, and sessions. A cookie is
  `expiry.id.signature`, signed with a key made from that account's password hash, so a new password
  ends only that person's sessions. The account is looked up on every request, so a role change,
  turning it off or removing it works at once. Signing out keeps the session's hash in the
  `signed-out` state doc until it would have run out. Wrong passwords are counted per address with
  the (hashed) username tried; signing in takes back only that username's. Never clear them all, or
  anyone with an account can guess another's password without end.
- `http/routes.js`: HTTP routes and request validation. Errors with a
  `line` (compose validation) pass it through to the client. `http/settings-routes.js`: the
  Settings page's API (`/api/settings…`), admin-only through `http/roles.js`; users are `/api/settings/users`. Changing one's own password is
  `POST /api/account/password` in `app.js`, the one change a viewer may make.
- `core/users.js`: the accounts (state doc `users`): username, role, scrypt hash. They are the only way
  in for a person: no built-in, default or environment password. `list()` never returns the salt or
  hash, and the last active admin can't be removed, turned off or demoted. While there is no admin, `POST /api/setup`
  makes the first one (`/api/me` says how in `setup`): with the setup code (`'code'`), or on an install
  from before accounts with a username they choose and the password it had (`'password'`; `oldPassword`
  in `core/settings.js`: the old `auth-password` doc, else `ADMIN_PASSWORD`). Keep `ADMIN_PASSWORD` in
  both compose files for that.
- `core/actor.js`: who asked, in an `AsyncLocalStorage`: `actionLog.add` stores `currentActor()` as
  `by`. `null` is Captain itself: wrap what Captain starts by itself inside someone's request
  (automatic rollbacks, timers) in `asActor(null, …)`, and queued work in the actor who queued it.
- `core/own-labels.js`: Docker copies an image's labels onto its containers. `docker.js` wraps its
  client with `withOwnLabels`, so every `listContainers` and container `inspect` leaves out
  `captain.*` and `com.docker.compose.*` labels that only came with the image (else an image could
  accept its own risks or point a project at its own compose file). Images Compose *builds* carry
  the project and service labels, so those stay when the container has a `config-hash` or `image`
  label of its own. Always use that client, never a second bare one; an image's labels are read
  from the image.
- `core/`: shared stores and helpers: `db.js` (SQLite), `actions.js` (history/jobs), `backup.js`,
  locks, notifications, policy, job errors (`jobError.js`: the line a failed job's summary quotes is
  the last that matches its error patterns, so keep them whole words: build output such as pip's
  "conflicting behaviour" warning must not win over Compose's own error), `system-info.js` (the System page's data; it reports
  only allow-listed settings, and secrets only as set or not set), `self-update.js` (pure parts of
  updating Captain itself: version and tag comparison, the update plan, the helper's shell
  scripts, the pinned-version edit, reading the helper's result, the automatic update's timing),
  `settings.js` (settings saved on the Settings page, password hashing, the first-setup flag), `captain-config.js` (pure parts of changing Captain's own container settings: install.sh's
  `.env` and compose file, the write and folder scripts), `first-run.js` (the session key kept in
  `/data` when `SESSION_SECRET` isn't set, and the one-time setup code of an install with no
  admin), `tls.js` (HTTPS: Captain's own certificate authority in `/data/tls`, name-constrained
  to private ranges and local suffixes plus the names it was made for, the server certificate it
  signs and renews, and checking a certificate of the user's own; it runs the `openssl` CLI, which
  the image has for this).
- `http/listen.js`: the one listener. With HTTPS it peeks at each connection's first byte and hands
  TLS to the https server and the rest to an http server that serves loopback (the image's
  healthcheck, `install.sh`'s probes and the update helper run `fetch('http://127.0.0.1:8787/…')`
  inside the container, so keep loopback http working) and redirects everyone else with a 308.
  `setCertificate` swaps a renewed certificate in without a restart.
  Those two servers never listen themselves, so `listen.js` emits `listening` on them: that starts
  Node's timeouts, without which an unfinished request stays open for good (a test checks it).
- `containers/`: container listing/actions, ports, cleanup rules and cleanup execution.
  `danglingImages` (cleanup-rules.js) offers only dangling images no container uses; the rest go out
  as `images.inUse` with their containers. The dialog (`web/src/cleanup.js`) counts one in again when
  all of its containers are ticked, since the run removes containers before images.
- `deploy/`: deployment records, deploy/rebuild, compose paths, jobs, environments, templates,
  the compose editor (`compose-editor.js`), its pure text edits (`compose-text.js`), and the
  Compose tab's project list, create, delete and adopt (`compose-projects.js`; the compose file an
  adopted project gets is written by the pure `adopt.js` from `docker inspect` output; whether files
  Captain can't see are still on the host comes from `host-files.js`), and updating Captain
  itself (`self-update.js`: the GitHub and registry checks, the helper containers, the automatic
  update timer), and Captain's own container settings (`captain-config.js`: read, preview, apply
  through the helper, confirm or go back).
- `reset-password.js`: run with `docker exec captain node src/reset-password.js [username]` to give
  someone a new, printed password from the host (then restart Captain, which keeps accounts in memory).
- `security/`: Trivy scanner and parsing, config checks, security score, image detail/list
  assembly, findings/remedies, update checks, patch targets. Rules for config checks
  (`security.js`, pure): a check that can find several things on one container (ports, paths,
  devices, capabilities) belongs in `ITEM_CHECKS`, so accepting one item (`check:item` in
  `captain.security.ignore`) and the Changes tab don't cover the next; a fix in `remedy.js` must
  remove the risk, never only the finding; paths are chosen to leave out an app's own folders, so
  add a test for both what is caught and what isn't. Only running containers count in the summary
  and score. The score (`score.js`) must not move while a scan or update check runs, and
  `SCORE_VERSION` goes up when a change moves scores by itself, so its days aren't compared with
  earlier ones. Every problem takes a percentage
  of what is left (`computeScore`): no fixed budget per part, no cap on the grade, no share of
  healthy containers (that hides one bad one). Problems of a kind go through `lessEach`, which must
  stay monotone: adding a problem never raises the score. `refresh.js` scans and checks for updates again by the
  age of each image's last look, never by a timer since start: Captain restarts often. Both are
  daily by default; compose files from before 0.19 pass `SCAN_INTERVAL_HOURS=0` on, which counts as
  the user's choice. A new setting goes in the compose files as a bare `KEY:`, never with a
  default (`${KEY:-x}`): that default can't be changed later for existing installs.
  `finding-alerts.js` sends new high findings to the webhook, each once.
- `patching/`: patch state and plans, copa system patch, app-library patch builds, retag/switch/
  revert/apply, tag helpers.
- `catalog/`: project catalog/promote/rollback and catalog audit.

Web (`web/src/`): React app grouped by feature.

- `api.js`: all fetch calls and auth/error handling; errors carry `status` and `line`.
  `router.js`: hash routing; build links with its helpers (`composeHref` for
  `#/projects/<name>/compose[/fix/...|/image/...]`) rather than by hand. A link can open a page on
  a tab, filter or panel: `#/patch/<view>`, `#/ports/<filter>`, `#/dashboard/resources`,
  `#/system/captain` (`#/system/updates` is its Updates panel), `#/system/activity/<group>`,
  `#/compose/new/<template>`; the page takes it as a prop. Dashboard items link to the most
  specific of these.
- `lineDiff.js`: pure line diff and hunks used to review compose changes.
- `search.js`: the search palette's index and ranking (pure); `days.js`: grouping by day for timelines.
- `dashboard.js`: pure helpers for the Dashboard, the landing page (`#/`, `#/dashboard`): container
  health from Docker's status line, the ranked **Needs attention** list (each item links to its
  fix), compose project states, the busiest containers and the trend lines. A new kind of problem
  Captain can detect belongs in `attentionItems`, with a test.
- `system.js`: pure helpers for the System page (activity filters, disk bar, restore preview).
- `settings.js`: pure helpers for the Settings page and the setup wizard (which edited fields to
  save, tokens, the container settings form, the address after a change).
- `access.js` with `hooks/useAccess.js`: what the signed-in role may do, following `http/roles.js`:
  `admin` (compose files, settings), `act` (change something), `scan` (scan, check, review: allowed in
  `READ_ONLY`, not for viewers) and `blocked` (why an admin's button is off). `readOnly` props are
  `!access.act`. A new button or link has to ask it, or some role gets a control the server refuses.
- `selfUpdate.js`: pure helpers for the System page's Updates panel (what it says and offers, the
  phase of an update in progress through Captain's restart, result lines).
- `patching.js`: pure grouping of images into the Patch page sections and each image's Best fix.
- `updates.js`: which group an image's update check puts it in, and what the number of updates
  covers. The Updates page and the Dashboard's figure both use it, so they can't disagree. A new
  major version alone is never counted as an update.
- `hooks/`: polling/security/security-counts/focus-trap/row-nav hooks (`useRowNav` gives every list
  Up/Down row navigation; new table rows should use one of the row classes in its `ROW` selector). Use `usePolling` for intervals; do not
  add another raw `setInterval` in a component.
- Links take the accent colour from one rule in `base.css` (`:where(a)`, which any class
  overrides), so a new link needs no colour of its own.
- `components/layout/`: navigation rail (wide with labels unless the user narrowed it, kept in `localStorage` `captain-nav`), top bar (search, the account menu with theme, text size, password and log out, and the tabs of Dashboard, Security, System and Settings, all through `PageTabs`: a tab is a route in `*_PAGES` in `router.js`, never local state, and the Security ones keep the order Overview, Vulnerabilities, Updates, Config checks, Changes), side drawer, row ⋯ menu, filter chips, search palette, text size and theme toggles, icons, login. `CopyButton.jsx` is the one way to copy text: it says whether it worked and falls back where the browser has no clipboard (plain http).
  Summary figures use `StatStrip` (in `TopBar.jsx`): inside a `panel strip-panel` they are equal columns across
  the full width. Use it rather than adding rows of stat cards.
- `components/dashboard/`: the Dashboard page: Overview (figures, Needs attention, score, recent
  activity) and Resources (busiest containers, compose projects). It reuses what the shell already polls (containers,
  stats, security counts, Captain's update status) and fetches only disk space and activity itself;
  the shell keeps the CPU and memory samples for its trend lines. Needs attention is grouped Now,
  Soon and When you have time.
- `components/containers/`, `deploy/`, `security/`, `patch/`, `system/`, `cleanup/`: feature UI.
- `components/settings/`: the Settings page (`#/settings[/<tab>]`, admins only), as tabs:
  General, Patching, Access (HTTPS, proxy, tokens), Users (`UsersPanel`, saved at once, not part of the
  draft), Notifications and Container (Captain's container,
  host-only settings). `SETTINGS_TABS` in `settings.js` says which server setting group each tab
  shows (a group no tab names shows on General, so a new one is never hidden); keep it and
  `SETTINGS_PAGES` in `router.js` in step. Live settings share one draft across the tabs, owned by
  `SettingsPage`, with one save bar (there only when something changed) and a dot on each tab with unsaved changes. The first-setup wizard (`Onboarding`, opened by the
  shell when `GET /api/settings` says `onboarding.show`, or by **Run setup again**) and the banner
  asking to keep a new address (`ConfirmBanner`, shown by the shell). `components/layout/Dialog.jsx`
  is the frame of every window (title, ✕, Escape, click outside, buttons in `foot`): don't build another; mark the field to start in with `data-autofocus`, not `autoFocus`.
- `components/compose/`: the Compose tab (`ComposeProjects`: list, new project, delete dialog) and
  the compose editor (plain textarea with gutter, review diff, history and restore). No editor library: keep native undo working by inserting text with
  `execCommand('insertText')`.
- `theme.css`: every colour, for the app and the website alike. The palette is **Ink**: white (or
  near-black) pages, black menu, plain greys, no gradients or tinted backgrounds, cards outlined by
  one thin line (`--shadow`, so a card with it needs no border). Blue (`--accent`) is for links and
  what is selected, `--primary` (black, white in the dark theme) for main buttons, and green, orange
  and red only for what they say. Pills and notices all lie on the same grey (`--idle-bg`)
  with coloured words; only a critical count is solid red. `.ink` gives its contents the colours for the black ground (menu,
  sign-in side, top of the website). Never write a colour elsewhere.
- `app.css` is the stylesheet's entry: Tailwind CSS 4 with daisyUI 5 (both only at build time; its
  classes start with `d-`), in the layers `theme, base, components, utilities`. Components use
  Tailwind classes with the names set there (`bg-card`, `text-quiet`, `shadow-card`…) or a rule in
  the file of their page. `base.css` is what elements start from (fonts, text sizes, links, a bare
  button) and the words for text (`.muted`, `.small`, `.err-text`), a layer below, so any class
  wins over it; it takes the place of Tailwind's reset, which is left out. `controls.css` holds what every page shares: `.btn` (outlined; `.btn-main` for the
  one thing to do next, `.btn-danger` for what deletes or replaces, `.btn-icon`, `.btn-sm` in rows;
  a button always gets one of these, or a class of its own), fields, tick boxes and switches, rows of
  tables, pills, notices, the ⋯ menu, windows and side panels. It builds on daisyUI with `@apply`,
  whose own variables are prefixed too (`--d-btn-bg`). `shell.css` holds the menu, the top bar and the containers table, which are easier as rules.
  `security.css` holds Security and Patch: a panel with a heading is `layout/Section.jsx` (title,
  count, one line of explanation, buttons), groups in it `.group-head`, things to do `.todo`. An image
  in a list is always `ImageName` (`security/ImageBits.jsx`): the name alone on its line, then its
  containers, size and who can reach it as plain words; don't put pills beside the name. The score's
  ring, trend and words are in `security/Score.jsx`, for the Dashboard and the Overview alike.
  `compose.css` holds Compose (projects, templates, editor, diffs), Ports and Cleanup; the diff styles
  also serve Security's fixes and the update preview. In the editor the line numbers and the text must
  keep the same font size and line height in `rem`, or they drift apart. State is a dot plus a word:
  green for running, grey for stopped or never started; red and orange are kept for what is wrong.
  A side panel's buttons go in `Drawer`'s `foot`, a row in Cleanup is `Item` (`cleanup/CleanupBits.jsx`).
  `system.css` holds System, Settings and the setup wizard, `auth.css` the sign-in page. Every setting,
  in Settings and in the wizard, is a `Field` (`settings/Field.jsx`: name, what it does, its `.env` key,
  the control); on or off is always `layout/Switch.jsx`, and a tick box only picks from a list. Names
  with their values are `.facts`. An action in a list is `Action` (`deploy/UpdateHistory.jsx`), its kind
  put in words by `actionLabel` (`system.js`): add new kinds there when the name alone isn't clear.
  Within `components` the later file wins, and then the more specific rule: change the rule that is
  there rather than add one over it, and don't use `!important`. `.inline` is ours, so Tailwind's is
  switched off with `@source not inline`. Lists of rows (`.crow`, `.irow`, `.prow`, `.cprow`) and the top bar adapt to their own width in
  `rem` (container queries), so large text counts as less room.
- In all of them: use the CSS variables so light, dark, and
  system themes work. Keep layouts usable on mobile (the shell collapses under 860px).
  Font sizes and grid column widths are in `rem`, and icons in `em`, so the account menu's text size
  setting (`data-text` on `<html>`, 14/16/18/20px root) scales everything: don't add `px` font sizes.
  The Inter font is bundled in `web/src/assets/fonts/` with its OFL license; don't load fonts from a CDN.

## High-risk areas and conventions

### Scanner and actionable fixes

- `security/scanner.js` runs Trivy, parses JSON, caches results, and classifies findings as
  actionable (`actionable: true/false`) versus merely fixable in metadata. The UI's `fixable`
  counts must count only actionable findings.
- Trivy scans are serialized and retried on transient cache-lock errors. Preserve this behavior.
- Scanner cache entries are versioned with `SCAN_VERSION`. Bump it whenever scan output semantics
  or stored package commands change, so old cached scans are discarded and regenerated.
- Stored patches and image details use the scan's full package list, not a capped vulnerability
  list. Do not reintroduce capped-list recomputation.
- `refineReport()` checks each fixable app finding against the image's runtime after parsing: a
  Python fix needs a PyPI release whose `requires_python` allows the image's Python, an npm fix a
  fixed version whose `engines.node` (from the npm registry; ranges read by the pure
  `security/engines.js`) allows the image's Node (`NODE_VERSION`). Otherwise it is not actionable,
  with a note. Lookups are cached for an hour; a failed lookup or an unreadable range leaves the
  fix alone. Images on Node older than 20 also stay refused outright in `parseTrivy`, since many
  packages declare no engines.

### App patch commands

- `security/remedy.js` generates copyable upgrade commands for app libraries. These commands are
  stored in scan results and also used to build `<tag>-patched` images.
- If you change command generation/format, update tests and bump `SCAN_VERSION` in
  `security/scanner.js`; otherwise existing scan caches keep issuing old commands.
- Package names, versions and folders come from files inside the image, and a command becomes a
  Dockerfile line: `appUpgrade` returns a note and no command unless they match `SAFE_NAME`,
  `SAFE_VERSION` and `SAFE_DIR`. Saved scans get their commands written again when they are loaded.
- npm patch commands must handle direct dependencies and existing `overrides` safely: to avoid
  npm `EOVERRIDE`, use `"$pkg"` for direct dependencies and remove stale overrides otherwise.
- npm patch commands add `--omit=dev` (worked out in the image by a `node -e` check) when the app has
  devDependencies declared but none installed, because `npm install <pkg>` installs them
  otherwise. Never pass it unconditionally: it would remove devDependencies an app ships with.
- App patching must not claim to fix Go binaries, pnpm-only trees, npm's bundled packages, or
  packages whose declared fixed version is unavailable/incompatible (for example PyPI release or
  Python version requirements). Mark them non-actionable or blocked with a clear reason.
- An app patch on an image with an incompatible runtime (for example Node < 20 for node-package
  upgrades) must be blocked with an explicit reason rather than producing a broken build.

### Patching and switching

- A single **Patch** builds copa system updates and app-library updates on top of each other into
  one `<tag>-patched` image. App-only images build an app patch without copa.
- A switch retags/recreates containers and records replacement state. Retagging must be safe with
  containerd's image store (do not blindly overwrite an existing tag). Preserve backup/revert
  semantics and stale-failure cleanup.
- Applied-patch matching must normalize refs (`repo`/`repo:latest`) so implicit `latest` tags work.
- Patch handlers return clear errors (including blocked reasons) and reject no-op/self-image cases.
- Every switch with a recreate job is followed by `watchSwitch` (`patching/apply.js`): the job must
  finish and the recreated services must pass `settleHealth` (`deploy/deploy.js`: no exit, restart
  or unhealthy for `SETTLE_MS`, healthchecks done within `DEPLOY_HEALTH_TIMEOUT_SEC`), or the
  original tags are restored and the services recreated under the project lock. The record's
  `check` survives restarts (`resumeChecks`). Batch patches `awaitSwitch()` before the next image.
- Reverted or rolled-back copies are `decline`d in patch state (`declined-patches.json`); the
  automatic app-patch switch in `docker.js` must skip them. A deliberate switch `undecline`s.
- App-only patches build `FROM` the tag, so they are refused when the tag no longer points to the
  image the containers run.

### Persistence and actions

- Captain state lives in `DATA_DIR` (`/data`). SQLite (`captain.db`, built-in `node:sqlite`) holds
  `state_docs` JSON documents and the `actions` table. Legacy JSON files are imported once on
  startup; backups retain the same JSON export/import format.
- New persisted state should use `createStateDoc(dataDir, name)` from `core/db.js`.
- Action history must tolerate corrupt rows and database I/O failures by skipping bad entries or
  falling back to memory rather than dropping the whole list. Preserve this robustness.
- New repeatable actions should pass a stable `key` to `actionLog.add` or
  `trackedJob({ actionKey })`; duplicate active keys are rejected and mapped to HTTP 409.
- `auto-update.json` is no longer part of backup state; updates are advisory only.
- The `self-update` state doc (release check, automatic-update settings, the running update and
  its last result) is not part of backups.
- Neither are `users` (names, roles and password hashes), `settings` (values saved on the Settings page, tokens among them), `auth-password`
  (the scrypt hash from before accounts, kept so that going back to 0.15 still works) and `captain-config` (a container settings change in
  progress or waiting for its confirm), nor `onboarding`, `session-secret` (the kept session key),
  `setup-code` and `signed-out`. Keep secrets out of backups.

### Settings

- `core/settings.js` puts saved values into `process.env` before the backend is imported
  (`index.js`), so code reads `process.env` as before. A saved value replaces the `.env` one;
  resetting goes back to it. Secrets are write-only: the API says only whether they are set.
- `READ_ONLY`, `POLICY_REQUIRE_HEALTH_CHECK` and the SSO settings stay host-only (`HOST_SETTINGS`):
  changing them from the page would undo their point. `SECURE_COOKIE` can only be turned on from a
  page opened over HTTPS, or nobody could sign in again. With `HTTPS=true` the cookie is secure
  whatever it says, so the page and the first setup show it as on and fixed (`alwaysOn` in
  `web/src/settings.js`).
- `HTTPS` is a container setting (`CONFIG_KEYS`): switching it changes Captain's address, so it
  goes through the reviewed apply and the 3-minute confirm like the port. The certificate's names
  (`HTTPS_HOSTS`) only ever grow: `install.sh` adds the LAN address, `hostname` and `BIND` on every
  run, and the Settings page adds `BIND` and the host the browser has Captain open at
  (`browserHost`), since inside its container Captain can't see the host's addresses. New
  `install.sh` installs get `HTTPS='true'`; an `.env` without `HTTPS` is http, and must not show up
  as a change to review. `GET /api/https/ca.crt` is public (it is a certificate, not a secret), so a
  phone can fetch it before signing in. The CA key never leaves `/data/tls` (0600, folder 0700).
- Changing one's own password needs the current one (rate limited like sign-in).
- No `.env` is needed. While there is no admin account, Captain is unclaimed: nothing is signed in, `/api/me` says `setup: true`, and the start log prints a
  one-time setup code (kept in the `setup-code` doc until used). `POST /api/setup {code, name, password}`
  makes the first admin, clears the code and signs in; it is refused once there is an admin. Each
  code takes `MAX_WRONG` (5) wrong tries in all, from any address and counted across restarts;
  the last one replaces it and logs the new code (no lockout per address, so a typo can't lock
  out the owner). Logging this code is on purpose (only who can read the log can claim
  Captain); never log the password or the session key. Without `SESSION_SECRET`, `first-run.js`
  makes a key and keeps it in `/data`, so sessions survive restarts. `install.sh` writes only
  container settings to `.env`; keep its
  `environment:` pass-through list so older `.env` files keep working, and don't switch it to
  `env_file:` (it would pass `PORT` into the container).
- The first setup is shown once, after an account signs in to an install with no actions yet;
  never to API tokens or SSO, never in `READ_ONLY` mode. Skip marks it done.

### Updates and deployment

- Update checks for the user's projects are advisory. Do not reintroduce **Update all**,
  automatic/scheduled updates, approval flows, or automatic compose `image:`/`:latest` rewriting.
  Users update through CI/CD or compose; Captain shows newer builds/versions (including `latest`
  candidates), comparisons, and copyable commands.
- The one exception is Captain updating itself (`deploy/self-update.js`, pure parts in
  `core/self-update.js`, the System page's Updates panel), which the owner asked for. Its guards:
  - Captain can't recreate its own container (it would stop halfway), so a helper container
    named `captain-self-update`, labelled `captain.self-update=update` and started from Captain's
    current image ID, runs `docker compose pull` and `up -d --no-deps` for Captain's service, found
    from the compose labels on Captain's container. It mounts the host path of Captain's Docker
    socket and the compose folders read-only at the same paths, and has no network. Values reach
    its script as arguments or environment, never inside the script text. Keep it that way.
  - The helper waits `HEALTH_WAIT_SEC` (90) for the new container to be healthy, and otherwise puts
    the previous image back (retags the old image ID onto the ref; after a pinned-version edit it
    puts the file's copy back instead) and runs `up -d --pull never`. Its lines start with
    `[captain-update]` and its last `result=` line is the outcome; the script is tested with a
    fake `docker` in `test/self-update.test.js`, so change both together.
  - The helper is not auto-removed: whichever Captain runs next (`reconcile()`, on start and every
    15 s) reads its log, updates the action, notifies and removes it.
  - A helper that disappears without a result (removed by hand or a cleanup, Docker restarted) is
    recorded as failed by `reconcile()` once no `update` helper has existed for a minute (`GONE_MS`):
    both `state.running` and any `self-update`-keyed action still running. Without that, the
    action's dedupe key refused every later update and settings change until Captain restarted.
  - A pinned version (`0.8.3`, `0.8` behind a new minor) is changed only after an admin reviewed the
    one changed line (never the whole file: it may be a `.env` with passwords), refused on a stale
    hash, with a copy kept next to the file. Files are read and written by short `read`/`edit`
    helper runs, since Captain's own compose folder isn't mounted into Captain.
  - The release notes come with the release check (`releases` in the state doc, from GitHub's list of
    releases). The status sends only those the update brings (`notes`) or the last one brought
    (`lastResult.notes`). The page draws them as text through `web/src/releaseNotes.js`: never as HTML.
    They're what people read before updating, so write CHANGELOG lines for them.
  - The confirmation dialogs preview what ships (`WhatShips` in `UpdatePanel.jsx`): they run a fresh
    check when they open and keep **Update now** off until it's done, so the preview matches what is
    installed. A rebuild has no notes; it links to its image's comparison under Security → Updates.
  - `noteVersion()` keeps the version that ran last (`seen`) and records an update made on the host
    as the last one (`lastResult.outside`). It waits while a helper exists or `state.running` is
    set: until then the update may be rolled back, or its own result isn't read yet.
  - The automatic update is off by default, runs once a day in its hour, only in `pull` mode (no
    file change), never in `READ_ONLY` mode, and records an action like a manual update.
  - Starting an update, the edit and the settings are admin-only and refused in `READ_ONLY` mode;
    the status and **Check now** are not (checking only asks GitHub and the registry).
- Captain's own container settings (port, address, mounted project folders, stacks folder,
  compose editing; `deploy/captain-config.js`) are changed only for an install made by
  `install.sh` (one `docker-compose.yml` with its header line, the `.captain-install` marker).
  Captain writes exactly what install.sh would (`test/captain-config.test.js` runs install.sh with
  a fake `docker` and compares: change both together), only Captain's own `.env` keys, after the
  admin reviewed the diff, refused on a stale hash, with a copy of both files. The helper then runs
  in its settings mode (`CAPTAIN_MODE=settings`: no pull, health wait, `result=applied`, both
  copies put back on failure). When the port or address changed, the new Captain waits
  `CONFIRM_SEC` (180) for **Keep** at the new address and goes back by itself otherwise. Keep that
  safety net: a wrong address must never lock the owner out.
- Manual project rebuild remains available. Keep compose path safety checks and read-only guards.
  Captain never rebuilds its own project (`isSelf`): it would stop itself mid-job.
- Never change compose files without the person reviewing the change. The compose editor
  (`deploy/compose-editor.js`) writes only on an explicit save of text the person has seen as a
  diff, behind `COMPOSE_EDIT=true`, admin-only, refused in `READ_ONLY` mode, validated with
  `docker compose config`, refused on a stale `baseHash`, and recorded in history so it can be
  restored. Proposals (`deploy/compose-text.js`) only prefill the editor; they never save. A
  rollback restores the file only if it still matches the edit (`hashAfter`). Keep these guards.
  File and process access go through the injected `io` and `validate`, so tests and the demo
  use in-memory files; `compose-text.js` must refuse (with a reason and line) any edit it can't
  make safely rather than guess.
- Adopt into Compose (`deploy/adopt.js`, `adoptPreview`/`adopt` in `compose-projects.js`) is for a
  project whose compose files are gone. It goes through `create` (staging folder, `docker compose
  config`, `COMPOSE_EDIT`, admin-only, refused in `READ_ONLY`), under the project's own name so
  Compose takes over its containers, and is recorded as kind `adopt`. The generator keeps only what
  differs from the image's defaults, keeps volume and network names (a project volume
  `<project>_x` becomes `x`), and puts environment values in `.env`, never in the compose file,
  unless `.env` can't hold a value exactly (`envLine`): new `.env` files are written 0600. Until
  Compose recreates the containers they still name their old folder, so `composeSpec` falls back to
  the adopted copy in `COMPOSE_ROOT` (`setAdoptedSpec`, set by `docker.js`) when the recorded
  folder is gone; keep that, or rebuild, patch and the editor can't find the project.
- A project's `fileState` (`compose-projects.js`) says where its files are: `ok`, `unrecorded`,
  `gone`, `unmounted` (still on the host, folder not mounted in Captain), `unknown` or `self`
  (Captain's own files, which install.sh doesn't mount: Settings changes them; never probed or
  adopted). What Captain sees counts as the host's only inside a folder mounted at the same path
  (`fromHost`, from its own `docker inspect` Mounts): its image has an `/opt`, `/home` and `/app`
  of its own, so seeing `/opt` says nothing about whether `/opt/captain` is gone. Otherwise
  `deploy/host-files.js` asks Docker: it creates (never starts) a container from Captain's own
  image that bind-mounts the file read-only (Docker refuses a missing path), removes it at once,
  and caches the answer for 5 minutes. Probes are labelled `captain.probe`, hidden from the
  container list and removed at startup if left behind. Never offer Adopt for `unmounted`: the fix
  is a mount, and adopting would put a second compose file next to the real one.
- Creating and deleting projects only ever happen inside `COMPOSE_ROOT`. Create validates in a
  hidden staging folder and moves it into place only when `docker compose config` accepts it.
  Delete is previewed, needs the name typed back, runs `docker compose down` first (volumes only
  when asked) and keeps the folder if that fails, and refuses Captain's own project and project
  folders that resolve outside `COMPOSE_ROOT` (links). Keep all of these.
- `scripts/install.sh` turns everything on by default: `STACKS=auto` finds the host's compose
  project folders from container labels on every run, plus the build contexts their compose files
  name (`docker compose config --format json`, which keeps a long path on one line; a context like
  `..` is outside the project's folder and Rebuild can't build without it), and mounts them at the
  same path, writable
  with `COMPOSE_EDIT=true`, and creates and mounts the stacks folder (`COMPOSE_ROOT`, default
  `/opt/stacks`). Opt-outs are `--stacks DIR`, `--stacks none`, `--compose-root none` and
  `--no-compose-edit`.
  Paths with `,` `:` `"` `\` or `$` are skipped, since they would break the generated compose file.
  The Settings page finds the same folders: `detected()` in `deploy/captain-config.js` runs
  `CONTEXTS_SCRIPT` in a helper that sees the host at `/host`, mirroring install.sh's
  `build_contexts`; change both together (`test/captain-config.test.js` runs both).
- install.sh runs `compose pull`/`up` through `in_dir`, which unsets every variable the generated
  compose file reads (plus `PORT`, `BIND`, `CAPTAIN_VERSION`) so a value exported in the user's
  shell can't beat `.env`; it doesn't use `env -i`, which would drop `DOCKER_HOST` (rootless
  Docker). The helpers already run compose under `env -i`.
- The Deploy catalog panel and `GET /api/security/catalog` were removed; project promote/rollback
  backend endpoints remain. Recent actions live on the **System** page (Activity), not Updates or Changes.
- `POLICY_REQUIRE_HEALTH_CHECK` is the only remaining policy setting (`core/policy.js`); it keeps
  the health gate on even when `DEPLOY_HEALTH_CHECK=false`.
- The deploy health gate (`healthGateAfter` in `deploy/jobs.js`) and the patch-switch check share
  `settleHealth`: containers created by the job that have restarted count as crash-looping. With
  the gate off it records what runs and never rolls back for health.

## Adding features

- New API endpoint: handler in `http/routes.js`, domain function in the matching module, wiring in
  `docker.js`, and demo parity in `demo.js` when applicable. Enforce auth, validation, and
  `READ_ONLY` before mutating; add it to `ADMIN_ONLY` in `app.js` if it reads or writes data that
  can hold secrets.
- New security check/finding: extend `security/security.js` or `security/scanner.js` and its pure
  helper; update scoring if needed; add server tests.
- New UI view/panel: component under `components/<feature>/`; reuse hooks and design tokens; keep
  desktop and mobile layouts and dark/light themes usable.
- New persisted state or job: follow the state/action rules above and add a migration/compatibility
  path for existing installs.

## Dependencies

- The server uses ESLint 10; the web app stays on ESLint 9 until `eslint-plugin-react` supports
  10. `eslint` and `@eslint/js` only install at matching majors, so bump them together
  (Dependabot groups them).
- GitHub Actions in `.github/workflows` are pinned to a full commit, with the version in a comment
  (`uses: actions/checkout@<commit> # v7.0.1`): a tag can be moved to other code, and the release
  workflow can publish the image. Pin a new action the same way; Dependabot updates both monthly.

## Releases

Releases are cut by maintainers from `main`: rename `## Unreleased` in
`CHANGELOG.md` to the version, commit it as `Release X.Y.Z`, push `main`, then push a lightweight
`vX.Y.Z` tag. The release workflow builds and pushes the multi-arch image to
`ghcr.io/aimansam/captain` and publishes release notes from that CHANGELOG section; check that it
passed before announcing the release.

`main` is protected on GitHub: nobody, admins included, can force-push or delete it. Pushing the
release commit straight to it still works. Undo something already pushed with `git revert`.

The same workflow runs every day at 03:17 UTC (and by hand): it rebuilds the newest release from its tag with
no layer cache and pushes it under the same tags (`X.Y.Z`, `X.Y`, `latest`), so a version tag can
point to a newer build of the same code. It then scans the image and warns when a newer Trivy or
copa is out. After each successful run, the Image cleanup workflow (`scripts/ghcr-cleanup.sh`)
deletes untagged image versions older than 14 days from GHCR. It keeps every tagged version and
every manifest a kept version references: in a multi-arch image only the index is tagged, so never
delete untagged versions without that check. Pull requests that change the cleanup run it with
`--dry-run`.

The Download badge workflow (`badges.yml`, daily at 04:41 UTC and by hand) reads the image's total
downloads from its GHCR package page (the exact number is in the `title` after "Total downloads":
GHCR has no API or shields.io badge for pulls) and commits a shields.io endpoint file,
`downloads.json`, to the orphan `badges` branch, which the README's badge and the website's front page (fetched by the visitor's browser) read. It only commits
when the number changed; never merge the `badges` branch into `main`. The count includes CI's and
the daily rebuild's own pulls.

The image (`Dockerfile`):

- The final stage runs `apk upgrade` and removes npm, npx, corepack and yarn after `npm ci`:
  Captain only runs `trivy`, `copa` and `docker`. Don't add a runtime dependency on npm.
- Trivy and copa are built from source in the `tools` stage (`scripts/build-go-tool.sh`): pinned
  by version and release commit (`TRIVY_COMMIT`, `COPA_COMMIT`), compiled with the stage's Go
  (`golang:1.27-alpine`, so each rebuild takes the newest patch release) and the newest stable
  `golang.org/x` modules (net, crypto, sys, text, oauth2, sync, term, time). When the scan reports a
  fixable finding in another of their modules, add `module@version` to `TRIVY_UPGRADES` or
  `COPA_UPGRADES`. Dependabot can't update the pins. To move to a new release, set the version and
  the commit its tag points to (`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`, then
  `git/tags/<sha>` for an annotated tag), read the release notes for changes to the flags or JSON
  Captain uses, check the ldflags against the tool's goreleaser config, clear `*_UPGRADES` entries
  the release already includes, and update the versions in `demo.js` too.
