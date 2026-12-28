# Captain Roadmap

**Positioning:** Captain is the self-hosted **Docker operations and security control plane** for single hosts and small teams. CI builds and publishes images; Captain pulls them safely, verifies health, rolls back on failure, tracks vulnerabilities and patches, and keeps the host clean — without taking over compose files.

## Product principles

- **Existing Docker hosts first.** Work with the compose projects, labels, mounts and registries people already have.
- **Never change compose files without review.** Recommend, retag, recreate and revert. The opt-in compose editor (`COMPOSE_EDIT=true`) writes a file only after the person has seen the diff and pressed Save, keeps the previous version and can undo it; nothing edits compose files automatically.
- **Pull-based CD, not a build farm.** Building source images belongs in CI. Captain deploys immutable results and handles recovery.
- **Prefer upstream fixes over runtime patches.** Copa is a temporary mitigation; upstream updates and CI-built images are the supported path.
- **Safety before automation.** Preflight checks, health gates, rollback, retention and clear failure reasons are product features, not edge cases.
- **Explain everything.** Every action shows what changed, what failed, why, and how to recover.

## Current baseline

- Container, port, config, vulnerability, update and change views with a security score.
- Trivy image scanning, update checks, package fixes and per-image remediation guidance.
- Copa OS package patching with auto-switch, backups, revert and `TMPDIR` prep handling.
- App-patch build commands with labelled images and automatic switch when detected.
- Advisory update checks (newer builds, versions and `latest`) with compare scans and copyable commands; updates themselves go through CI/CD or compose. Manual project rebuild with health gate, rollback and action history.
- Compose tab: every project, create (blank or starter template), deploy, start/stop, delete (stacks folder only, previewed), and an opt-in, reviewed compose and `.env` editor (diff, `docker compose config` check, history/undo, save-and-rebuild with rollback), prefilled from **Show fix** and the Update tab.
- Cleanup preview and removal for containers, images, volumes and build cache.
- Self-contained deployment that needs no `.env` (a one-time setup code from the log makes the first admin), login/read-only mode, host/origin checks and debug details.
- Dashboard landing page, Settings page (live settings, password, Captain's own container settings with a confirm-or-go-back step) and a first-setup wizard.
- Captain updates itself from its System page, with a health check and automatic go-back, and optional daily automatic updates.
- HTTPS by default with install.sh: Captain's own name-constrained certificate authority, a certificate for the host's LAN address and name renewed by itself, the certificate to download and trust from Settings, or a certificate of your own.

## Roadmap

### Phase 0 — Stabilise and polish (Now)

**Goal:** make the current feature set predictable, safe and easy to support.

- [x] Add disk-space and storage preflight before updates, patches and builds; report required vs free space (`MIN_FREE_DISK_MB`, default 2048 MB).
- [x] Standardise actionable error messages across patch, update, apply, recreate and cleanup jobs.
- [x] Add deployment/action history for updates, patches, applies, reverts and rollbacks with job links and retention controls (`ACTION_HISTORY_MAX`, `ACTION_HISTORY_DAYS`).
- [ ] Add retention controls for patched copies, original backups and old rebuild logs.
- [x] Harden image/tag resolution edge cases: digests, missing tags, stale `-patched` tags, long tags, registry ports, malformed refs; shared patched-tag naming across server/web with tests.
- [x] Finish web polish: consistent loading/empty/error states, mobile layout checks, accessibility audit (skip link, focus-visible, icon labels, modal aria-modal, live status/error roles) and troubleshooting docs.
- [x] Add integration/unit coverage for pull-update command shape, patch+apply+revert flow, action history and compose-path validation.
- [x] Document supported registries, private-registry auth, storage requirements and troubleshooting playbook (`docs/troubleshooting.md`).

### Phase 1 — Safe CD engine (Next)

**Goal:** make Captain the safest way to deploy image updates on an existing Docker host.

- [x] Resolve and record image digests for every deploy; Recent actions shows tag/digest and previous digest, persisted in `/data/deploys.json`.
- [x] Pre-pull all images before stopping/recreating containers (update pulls before `up -d`).
- [x] Health-gated deploys: wait for container health/running state with timeout, then mark deploy successful or failed (`DEPLOY_HEALTH_CHECK`, `DEPLOY_HEALTH_TIMEOUT_SEC`).
- [x] Automatic rollback to the previous image tags on failed health check, plus manual **Rollback** on the latest update/rebuild action; previous/current image digests recorded per project (`/data/deploys.json`).
- [x] Per-project deploy locks prevent overlapping update/rebuild/apply/revert/rollback actions.
- [x] Optional one-service-at-a-time rollout (`ROLLOUT_ONE_BY_ONE=true`) using compose `depends_on` order, `--wait --no-deps` between services and `ROLLOUT_WAIT_TIMEOUT_SEC`.
- [x] Deployment history with diffs: digest changes, changed refs/config and scan finding delta per deploy, plus action/job links (`/data/deploys.json`, Recent actions).
- [x] Webhook notifications (`NOTIFY_WEBHOOK_URL`) for failed action jobs, automatic rollbacks and healthy deploys (`deploy_healthy`); email/Discord-specific formatting still pending.

### Phase 2 — CI handoff and remediation workflow (Next)

**Goal:** make CI the builder/security gate and Captain the deploy/remediation layer.

- [x] Ship reusable CI templates (GitHub Actions first) that build, test, scan, generate SBOM, optionally sign and publish immutable tags/digests (`docs/ci-template.yml`, `docs/ci-cd.md`).
- [ ] ~~Deploy-catalog view mapping compose projects/services to image repositories~~ — shipped, then removed in 0.5.0 along with automatic updates; project promote/rollback endpoints remain.
- [x] Support private registry credentials via an opt-in read-only `DOCKER_CONFIG` path (e.g. `/auth/config.json`) passed only to compose/copa child processes without inheriting other secrets; registry update metadata checks remain anonymous/public.
- [x] Guided CI app-patch flow: Image page shows a copyable `Dockerfile.patch` + CI workflow snippet alongside the local one-liner, pointing to the shared CI template for immutable scan/publish.
- [x] Compose tab: project list across label-discovered and `COMPOSE_ROOT` projects, create from a starter template after a `docker compose config` check, first deploy, `.env` editing, and previewed delete with typed confirmation.
- [x] Reviewed compose editor (`COMPOSE_EDIT=true`, writable mount): validated diff before saving, per-project history with restore, save-and-rebuild that restores the file on rollback, and **Edit in compose** proposals from config fixes and image updates.
- [x] Patch-expiry policy: applied patches are flagged when an upstream build/version is newer or older than `PATCH_MAX_AGE_DAYS` (default 30, 0 disables), with image-detail prompt and list badge to update/re-patch or revert.
- [x] Candidate pre-scan/diff: image Updates tab **Scan to compare** scans candidate tags/digests from the registry and shows fixed/remaining/new findings before switching (registry metadata/compare remains best-effort for public registries).
- [x] Policy controls via env: `POLICY_REQUIRE_HEALTH_CHECK` forces the health gate. (Digest-pin, major-version and approval policies were removed with automatic updates in 0.5.0.)

### Phase 3 — Team and multi-host product (Later)

**Goal:** turn Captain into a team-ready product without losing the small-host simplicity.

- [x] Users with a username, password and role of their own (viewer, operator, admin), managed in **Settings → Users**, with who did what in Activity and the audit export.
- [ ] Roles per project: an operator for some projects only.
- [ ] Multi-host/multi-agent mode with one dashboard and per-host roles.
- [x] Granular API roles via bearer tokens (`CAPTAIN_VIEWER_TOKEN`, `CAPTAIN_OPERATOR_TOKEN`, `CAPTAIN_ADMIN_TOKEN`) enforced on API writes/restore.
- [x] SSO via trusted OIDC/reverse-proxy header (`CAPTAIN_SSO_HEADER`, `CAPTAIN_SSO_TRUST_PROXY`, `CAPTAIN_SSO_ROLE`, requires `TRUST_PROXY`; roles enforced); native OIDC authorization-code flow still pending.
- [ ] ~~Maintenance windows and approval queues for scheduled updates~~ — removed in 0.5.0 with automatic updates; Captain no longer schedules updates.
- [x] Audit log export (JSON `/api/security/audit`, CSV `/api/security/audit.csv`, Updates page export links) and policy/report API (`GET /api/security/report`).
- [x] Inbound CI webhook (`POST /api/webhooks/ci`, `CAPTAIN_WEBHOOK_TOKEN`, timing-safe header) to trigger update checks, or a pull-and-recreate of one project, from CI; outbound deploy notifications already supported.
- [x] Host groups/environments (prod/staging): `CAPTAIN_ENVIRONMENTS` labels and staging→other-environment promotion (`POST /api/projects/:name/promote`) through the normal update/health/rollback pipeline. API only since the Deploy catalog panel was removed; a UI is still pending.
- [x] Backup/restore of Captain state (`/data`): versioned JSON export/import (`/api/system/backup`, `/api/system/restore`), atomic restore, host-volume migration guide (`docs/backup.md`).

### Phase 4 — Core, next

**Goal:** keep Captain the best way to run Docker safely on one machine.

- [ ] Crash and unexpected-stop alerts with an event timeline.
- [ ] Locked containers that refuse stop, restart and cleanup.
- [ ] CPU and memory history charts.
- [ ] Healthcheck and restart-loop indicators.
- [ ] Wider coverage of the CIS Docker Benchmark.
- [ ] Retention controls for patched copies, original backups and old rebuild logs (from Phase 0).
- [ ] Email and chat formatting for notifications (from Phase 1).
- [ ] A UI for environments and promotion (from Phase 3).

### Phase 5 — Ecosystem (Later)

- [ ] Public plugin/extension points for custom scanners, notifiers and deploy policies.
- [ ] Community publishing for the starter templates gallery.
- [x] Starter templates gallery for common compose stacks with safe defaults and health checks (`GET /api/templates`, docs under `docs/templates/`).

## Free and open source

Captain is MIT, all of it. No paid edition is planned; the question may come up again after 100,000 downloads. Whatever comes of it, nothing that exists today moves behind a paywall or a license key.

## Non-goals

- Replacing GitHub Actions, GitLab CI or other build systems.
- Editing user compose files or environment secrets automatically (the compose editor only saves changes the person has reviewed).
- General-purpose remote shell/command execution.
- Kubernetes/Argo/Flux cluster orchestration.
- Permanent runtime patching of app libraries outside CI or upstream images.

## Success metrics

- **Safety:** zero unplanned container outages during update/patch; 100% of failed deploys auto-roll back when a previous digest exists.
- **Recovery:** every applied patch has a visible revert path and retained backup policy.
- **Clarity:** failed actions include a concrete cause and next step in the UI and logs.
- **Hygiene:** no unbounded growth of dangling images/patch backups; storage alerts before disk saturation.
- **Time saved:** an operator can review and safely update a multi-project host from one screen without touching compose files.
- **Trust:** users can explain exactly which image digest is running and why.
