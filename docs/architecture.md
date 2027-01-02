# Architecture

Captain is a **modular monolith**: one Node.js process and one React bundle, split into
well-bounded internal modules that depend on each other through a shared context object.

## Server (`server/src/`)

`index.js` picks the backend (`demo.js` when `DEMO=true`, otherwise the real Docker backend in
`docker.js`) and `app.js` serves the HTTP API through `http/routes.js`. Both backends expose the
same `backend` namespace; `demo.js` stays a parallel in-memory implementation used by the tests.

`docker.js` is the **composition root**. It builds one mutable `ctx` object (Docker client, data
directory, stores, patchers, job runner, shared helpers) and wires the domain factories, each of
which closes over that context:

```
server/src/
  index.js / app.js          entry points, HTTP server
  docker.js                  composition root + public backend namespace
  demo.js                    parallel in-memory backend (demo + tests)
  http/                      routes.js, auth.js (session sign-in, the first-run setup),
                             roles.js (what each role may do, the API tokens),
                             listen.js (HTTP and HTTPS on one port), settings-routes.js
                             (Settings page API)
  core/                      shared stores/helpers: db (SQLite), actions, backup, locks,
                             notify, jobError, policy, system-info (System page),
                             self-update (pure: update plan, helper scripts, pinned edit),
                             settings (saved settings, password, first setup), captain-config
                             (pure: install.sh's .env and compose file), first-run (kept
                             session key, one-time setup code), users (accounts and
                             their roles), actor (who asked, for the action log)
  containers/                containers, cleanup, cleanup-rules, ports, states
  deploy/                    deployment, deploy, deploys, rebuild, jobs,
                             environments, templates, compose-editor
                             (view/save/history/restore, .env), compose-text
                             (pure line edits for fix and image proposals),
                             compose-projects (Compose tab: list, create, delete,
                             adopt), adopt (pure: a compose file from docker inspect),
                             host-files (are compose files Captain can't see on the host?),
                             self-update (release check, helper containers, auto update),
                             captain-config (Captain's own container settings: apply
                             through the helper, confirm or go back)
  security/                  scanner, security, security-config, security-read,
                             security-image, review, remedy, targets, updates, score,
                             engines (npm fixes checked against the image's Node)
  patching/                  patching, patch, patch-state, apply, refs
  catalog/                   catalog, audit
```

Rules of thumb:

- Domain modules are `createX(ctx)` factories. Cross-module state (`ctx.patchState`,
  `ctx.scanner`, `ctx.patches`, `ctx.jobs`, `ctx.targets`, `ctx.apply`, …) is reached through `ctx`
  at call time; modules do not import each other's private state.
- Pure helpers (`cleanup-rules.js`, `refs.js`, `ports.js`, `remedy.js`, `score.js`, `patch.js`)
  have no Docker access and are shared with `demo.js` and the tests.
- Cross-cutting lifecycle jobs (health gate, rescan, re-patch, rollback) live in `deploy/jobs.js`.
- State lives in `DATA_DIR` (`/data`). `core/db.js` opens SQLite (`captain.db`, via Node's
  built-in `node:sqlite`) with `state_docs` for JSON documents and an `actions` table whose active
  `action_key` is unique. Scan results/history, patch records (`patches.json`,
  `app-patches.json`, `applied-patches.json`) and action history live there; legacy JSON files are
  imported once on startup. `core/actions.js` skips corrupt rows on load, falls back to memory if
  a write fails, and dedupes active repeatable actions by `key`. Deploy records, schedules and
  review notes are still JSON files, and backups keep the same JSON export/import format.
- New persisted state should use `createStateDoc(dataDir, name)` (it handles legacy import and
  database failures). New repeatable actions should pass a stable `key` to `actionLog.add` or
  `trackedJob({ actionKey })`; `trackedJob` rejects a duplicate active key with 409.

## Web (`web/src/`)

The React app is grouped by feature. Shared hooks live in `hooks/`, and the API layer is
`api.js`.

```
web/src/
  main.jsx / App.jsx         entry + shell
  app.css                    the stylesheet: Tailwind CSS + daisyUI, theme.css (colours, shared
                             with the website), base.css (elements, text), controls.css (buttons,
                             fields, pills, rows, windows), shell.css (menu, top bar, containers),
                             security.css (Security and Patch), compose.css (Compose, Ports,
                             Cleanup), system.css (System, Settings, setup wizard),
                             auth.css (sign-in)
  api.js, router.js, ports.js, patchedRef.js, lineDiff.js, patching.js, system.js,
                             search.js, days.js, selfUpdate.js, dashboard.js, settings.js,
                             containerState.js, updates.js, access.js (what the signed-in role may do)
  hooks/                     usePolling, useSecurity, useSecurityCounts, useFocusTrap,
                             useRowNav, useUpdateStatus, useAccess
  components/
    layout/                  Rail, TopBar, Drawer, RowMenu, FilterChips, SearchPalette, Icons, Login,
                             AccountMenu, Choice, ThemeToggle, TextSize, Dialog,
                             Section, CopyButton
    containers/              ProjectGroup, ContainerRow, PortChip(s), PortsView,
                             RebuildModal, ContainerDrawer, LogView
    security/                SecurityView, SecurityOverview, Score, ConfigChecks,
                             Vulnerabilities, ImageRow, SeverityTally, ImageBits,
                             ImagePage, CveTable, ImageFix, Packages, PatchBox,
                             AppliedNote, Remedy, Changes
    dashboard/               DashboardPage (landing page, two tabs: Overview with
                             figures, needs attention, score trend and recent
                             activity; Resources with busiest and projects)
    patch/                   PatchPage, PatchDrawer
    system/                  SystemPage (tabs: Overview with disk and Docker,
                             Captain with updates and backup, Activity),
                             UpdatePanel (updating Captain itself, automatic switch)
    deploy/                  Updates (advisory update list), UpdateHistory
                             (RecentActions for System → Activity; its Action
                             row is also the Patch page's history)
    cleanup/                 CleanupModal, CleanupRows, CleanupSummary, CleanupBits
    compose/                 ComposeProjects (Compose tab: list, new project, delete),
                             ComposeEditor (view, edit, review diff, history/restore),
                             StarterTemplates
    settings/                SettingsPage (tabs), LiveSettings, UsersPanel, ContainerPanel,
                             ConfirmBanner (keep a new address), Onboarding (first setup)
```

`usePolling` centralises the interval + focus/visibility refresh loop; `useSecurity` owns the
shared images/status polling and progress merge; `useSecurityCounts` feeds the navigation badges and
Security tabs. `patching.js` sorts images into the Patch page's sections (needs attention, patchable,
in progress, patched, can't patch) and gives each image its **Best fix**; it is pure and tested.

## Where to add things

- New API endpoint: add the handler in `http/routes.js`, the backend function in the matching
  domain module (and its `ctx` wiring in `docker.js`), and mirror it in `demo.js` if the demo
  backend should support it.
- New security check or finding rule: extend `security/security.js` / `security/scanner.js` and
  its pure helper; update tests under `server/test/`.
- New UI view or panel: add a component under the matching `components/<feature>/` folder; reuse
  the hooks rather than adding another `setInterval`.
