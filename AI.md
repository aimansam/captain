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
  background jobs, scheduled actions, and operations the web UI offers.
- Any operation that replaces an image must record what it replaced so it can be reverted. A
  patch keeps the previous image under `<tag>-original` and switches to `<tag>-patched`.
- Servers must never log or expose secrets (`ADMIN_PASSWORD`, `SESSION_SECRET`, cookies, Docker
  credentials). Never commit `.env`.
- Keep the demo backend in sync. Add or change API behavior in the real backend and mirror it in
  `server/src/demo.js` when the demo/tests should support it.
- Put shared logic in pure modules (`security/remedy.js`, `security/score.js`, `security/scanner.js`
  helpers, `patching/patch.js`, `patching/refs.js`, `containers/cleanup-rules.js`, etc.) so the
  real backend, demo backend, and tests can all use it.
- Match surrounding style. There is no formatter; run ESLint.
- Add a line under `## Unreleased` in `CHANGELOG.md` for user-visible changes. Update README/docs
  when behavior, API, configuration, or workflows change.
- Do not commit `.kilo/`, `.env`, `web/dist`, `node_modules`, local logs, or
  `docker-compose.override.yml`; they are local tooling/runtime files or git-ignored.

## Local setup

Node 22+ is required. Docker is optional for demo mode.

```bash
# Demo backend, no Docker needed (http://localhost:8787)
cd server && npm install
DEMO=true ADMIN_PASSWORD=demo npm start

# Web dev server with hot reload (http://localhost:5173, proxies /api to :8787)
cd web && npm install && npm run dev
```

Real backend without Docker Compose:

```bash
cd server && ADMIN_PASSWORD=change-me npm start
```

## Verification before handing work back

Run the same checks as CI:

```bash
cd server && npm test && npm run lint
cd web && npm test && npm run lint && npm run build
```

- Server tests use `node:test` against `demo.js` and pure modules. Add regression tests for every
  bug fix and new API behavior. Tests must pass without a Docker daemon.
- Web tests use `node:test` for pure browser helpers; UI changes should still be tested through
  lint and a production build, and checked in a browser for layout/responsive behavior.
- If a change affects what the README screenshots show, regenerate them with
  `scripts/screenshots.py` (see its header).
- If testing the local Docker deployment, rebuild and restart:
  `docker compose build captain && docker compose up -d captain`, then check `/healthz`. Do not
  assume the running container has the current source tree.

## Code map

Server (`server/src/`): modular monolith with `docker.js` as composition root over a shared `ctx`.

- `http/routes.js`, `http/auth.js`: HTTP routes, auth middleware, request validation.
- `core/`: shared stores and helpers: `db.js` (SQLite), `actions.js` (history/jobs), `backup.js`,
  locks, notifications, policy, job errors.
- `containers/`: container listing/actions, ports, cleanup rules and cleanup execution.
- `deploy/`: deployment records, deploy/rebuild, compose paths, jobs, environments, templates,
  the compose editor (`compose-editor.js`) and its pure text edits (`compose-text.js`).
- `security/`: Trivy scanner and parsing, config checks, security score, image detail/list
  assembly, findings/remedies, update checks, patch targets.
- `patching/`: patch state and plans, copa system patch, app-library patch builds, retag/switch/
  revert/apply, tag helpers.
- `catalog/`: project catalog/promote/rollback and catalog audit.

Web (`web/src/`): React app grouped by feature.

- `api.js`: all fetch calls and auth/error handling. `router.js`: hash routing.
- `hooks/`: polling/security/patch-all/focus-trap hooks. Use `usePolling` for intervals; do not
  add another raw `setInterval` in a component.
- `components/layout/`: shell, sidebar, theme toggle, icons, login.
- `components/containers/`, `deploy/`, `security/`, `cleanup/`: feature UI.
- `styles.css`: global design tokens and component styles. Use CSS variables so light, dark, and
  system themes work. Keep layouts usable on mobile (the shell collapses under 860px).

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

### App patch commands

- `security/remedy.js` generates copyable upgrade commands for app libraries. These commands are
  stored in scan results and also used to build `<tag>-patched` images.
- If you change command generation/format, update tests and bump `SCAN_VERSION` in
  `security/scanner.js`; otherwise existing scan caches keep issuing old commands.
- npm patch commands must handle direct dependencies and existing `overrides` safely: to avoid
  npm `EOVERRIDE`, use `"$pkg"` for direct dependencies and remove stale overrides otherwise.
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

### Updates and deployment

- Update checks are advisory. Do not reintroduce **Update all**, automatic/scheduled updates,
  approval flows, or automatic compose `image:`/`:latest` rewriting. Users update through CI/CD or
  compose; Captain shows newer builds/versions (including `latest` candidates), comparisons, and
  copyable commands.
- Manual project rebuild remains available. Keep compose path safety checks and read-only guards.
- Never change compose files without the person reviewing the change. The compose editor
  (`deploy/compose-editor.js`) writes only on an explicit save of text the person has seen as a
  diff, behind `COMPOSE_EDIT=true`, admin-only, refused in `READ_ONLY` mode, validated with
  `docker compose config`, refused on a stale `baseHash`, and recorded in history so it can be
  restored. Proposals (`deploy/compose-text.js`) only prefill the editor; they never save. A
  rollback restores the file only if it still matches the edit (`hashAfter`). Keep these guards.
- The Deploy catalog panel and `GET /api/security/catalog` were removed; project promote/rollback
  backend endpoints remain. Recent actions live on the **Changes** page, not Updates.

## Adding features

- New API endpoint: handler in `http/routes.js`, domain function in the matching module, wiring in
  `docker.js`, and demo parity in `demo.js` when applicable. Enforce auth, validation, and
  `READ_ONLY` before mutating.
- New security check/finding: extend `security/security.js` or `security/scanner.js` and its pure
  helper; update scoring if needed; add server tests.
- New UI view/panel: component under `components/<feature>/`; reuse hooks and design tokens; keep
  desktop and mobile layouts and dark/light themes usable.
- New persisted state or job: follow the state/action rules above and add a migration/compatibility
  path for existing installs.

## Releases

Releases are cut by maintainers from `main`: rename `## Unreleased` in `CHANGELOG.md` to the
version, commit, and push a `vX.Y.Z` tag. The GitHub workflow builds and pushes the multi-arch
image to `ghcr.io/aimansam/captain` and publishes release notes from that CHANGELOG section.
