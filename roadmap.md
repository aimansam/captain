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
- Self-contained deployment that needs no `.env` (a one-time setup code from the log picks the password), login/read-only mode, host/origin checks and debug details.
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

- [ ] Multi-host/multi-agent mode with one dashboard and per-host read/write roles: planned as the paid edition, see [Commercial edition plan](#commercial-edition-plan).
- [x] Granular API roles via bearer tokens (`CAPTAIN_VIEWER_TOKEN`, `CAPTAIN_OPERATOR_TOKEN`, `CAPTAIN_ADMIN_TOKEN`) enforced on API writes/restore.
- [x] SSO via trusted OIDC/reverse-proxy header (`CAPTAIN_SSO_HEADER`, `CAPTAIN_SSO_TRUST_PROXY`, `CAPTAIN_SSO_ROLE`, requires `TRUST_PROXY`; roles enforced); native OIDC authorization-code flow still pending.
- [ ] ~~Maintenance windows and approval queues for scheduled updates~~ — removed in 0.5.0 with automatic updates; Captain no longer schedules updates.
- [x] Audit log export (JSON `/api/security/audit`, CSV `/api/security/audit.csv`, Updates page export links) and policy/report API (`GET /api/security/report`).
- [x] Inbound CI webhook (`POST /api/webhooks/ci`, `CAPTAIN_WEBHOOK_TOKEN`, timing-safe header) to trigger update checks, or a pull-and-recreate of one project, from CI; outbound deploy notifications already supported.
- [x] Host groups/environments (prod/staging): `CAPTAIN_ENVIRONMENTS` labels and staging→other-environment promotion (`POST /api/projects/:name/promote`) through the normal update/health/rollback pipeline. API only since the Deploy catalog panel was removed; a UI is still pending.
- [x] Backup/restore of Captain state (`/data`): versioned JSON export/import (`/api/system/backup`, `/api/system/restore`), atomic restore, host-volume migration guide (`docs/backup.md`).

### Phase 4 — Core, next (free)

**Goal:** keep the free, single-host Captain the best way to run Docker safely on one machine. Everything here stays MIT.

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

## Commercial edition plan

Captain stays free and open source for one host. A paid edition, working name **Captain Teams**, adds what a company with several servers and several people needs. This section is the plan; nothing in it is built yet. Interested? [Join the waitlist](https://github.com/aimansam/captain/issues/52).

### Who it's for

Small and mid-sized teams, agencies and internal platform groups that run Docker Compose in production on a handful to a few dozen servers, without Kubernetes. They are too big for one dashboard per server and too small for the large container-security platforms, which are built for Kubernetes and big budgets.

### What stays free, what is paid

| Free (MIT, every feature that exists today) | Paid (Captain Teams) |
|---|---|
| Everything on one host: dashboard, security score, config checks, scans, updates, Patch, compose editor, Rebuild, cleanup, ports, logs | **Fleet**: many hosts in one dashboard, fleet-wide score, findings and updates |
| One password, API tokens with roles, single sign-on through a proxy | **Users**: named accounts, built-in OIDC/SAML sign-on, roles per host and per project |
| Activity log with JSON/CSV export | **Audit**: a tamper-evident audit log, streaming to a SIEM or syslog, longer retention |
| Webhook notifications, CI webhook | **Reports**: scheduled security and CIS benchmark reports (PDF and JSON), per host or fleet |
| `POLICY_REQUIRE_HEALTH_CHECK` | **Policies**: rules per host group, such as blocking a deploy with fixable critical findings or requiring healthchecks |
| Community support (GitHub issues) | **Support**: email support with response times, help with rollout |

Rules for the split:

- **Nothing that exists today moves behind the paywall.** Free users are how people find Captain.
- Paid features are the ones that only matter with **several hosts or several people**.
- A single-host install never needs a license key and never phones home.

### Phase T0 — Validate (before any paid code)

**Goal:** know that someone will pay, and for what, before building it.

- [ ] Talk to 5–10 teams that run Compose in production on several servers: what they use today, what they would pay to stop doing by hand.
- [ ] Find 3 design partners who will run early fleet builds and give feedback.
- [x] Add a "Captain Teams" waitlist link to the README: the pinned [waitlist issue](https://github.com/aimansam/captain/issues/52) (👍 reactions and comments are the sign-ups).
- [ ] Count sign-ups each month and read the answers.
- [ ] Check the name: "Captain" is common in developer tools. Decide before spending on a brand.
- [ ] Decide the licensing (see [Licensing](#licensing)) and add a contributor license agreement before accepting outside code into paid parts.

**Exit:** at least 3 design partners and a clear first feature. If multi-host isn't what they ask for first, reorder the phases below.

### Phase T1 — Fleet view (read-only)

**Goal:** one dashboard for every host, without changing how each host works.

- [ ] **Agent mode**: the same Captain image runs as an agent on each host. It keeps doing everything a single Captain does today, locally (scans, checks, patches), so a host keeps working if the central server is down.
- [ ] **Agents connect out**: each agent opens an outgoing, authenticated connection (HTTPS/WebSocket) to the central server. No inbound port on the hosts, works behind NAT and firewalls.
- [ ] **Enrolment**: an admin creates a one-time enrolment token on the central server; the agent exchanges it for its own key. Keys can be revoked per host.
- [ ] **Agents send summaries**: containers, findings, score, updates, Activity. Not logs, compose files or `.env` contents unless the user opens them.
- [ ] Fleet dashboard: hosts with their score, worst findings across the fleet, images used on many hosts, hosts offline.
- [ ] Central storage starts on SQLite like the single host; a Postgres option once a fleet needs it.

**Exit:** a design partner sees all their hosts in one place and stops opening each host's Captain to check it.

### Phase T2 — Fleet actions and users

**Goal:** act on any host from the central server, with the right people allowed to.

- [ ] Run existing actions on a host from the central server: rebuild, patch, switch, revert, cleanup, compose edits. **Only Captain's existing actions**, through the same previews, locks, health check and rollback; still no remote shell.
- [ ] Bulk actions with a preview: patch one image on every host that runs it, one host at a time, stopping at the first failure.
- [ ] Named users, invitations, built-in OIDC sign-on (authorization-code flow); SAML later if partners need it.
- [ ] Roles per host group and per project: viewer, operator, admin.
- [ ] Every action in the audit log says who did it, where, and what changed.

### Phase T3 — Compliance and policies

- [ ] Tamper-evident audit log (hash-chained entries), export to SIEM/syslog, retention settings.
- [ ] Scheduled reports: security score, open findings, patch status and CIS benchmark coverage, per host and fleet, as PDF and JSON.
- [ ] Policies per host group: block deploys with fixable critical findings, require healthchecks, require pinned images, maximum patch age.
- [ ] Notifications to email, Slack and Microsoft Teams, routed per host group.

### Phase T4 — Packaging and business

- [ ] **License keys**: a signed file checked offline against a public key in the image. No phone-home. An expired license turns fleet features read-only and never stops anything on a host.
- [ ] Trust package for buyers' security reviews: signed images, SBOMs, a documented threat model (the Docker socket, what agents may do), a third-party penetration test. SOC 2 only once customers ask for it.
- [ ] Pricing, terms, and a support process with response times.
- [ ] Optional hosted central server, for teams that don't want to run one. Agents still connect out; nothing on the hosts changes.

### Licensing

Captain is MIT today, and all code released so far stays MIT. The plan is **open core**:

- The core (everything a single host does) stays MIT in this repository.
- Paid features live in their own folder (for example `ee/`) under a commercial license, so the boundary is clear in the code.
- Outside contributions to the core need a contributor license agreement once paid code exists, so the project can be licensed both ways.

### Design decisions to keep

- **One image, two modes.** Single host, agent and central server are the same product with different settings, so the free and paid editions don't drift apart.
- **Agents are full Captains.** The central server adds a view and coordination; it never becomes a single point of failure for the hosts.
- **The non-goals still apply.** No remote shell, no automatic compose edits, no Kubernetes.

### Open questions

- Per-host or per-user pricing?
- Is the central server self-hosted first, hosted first, or both from the start?
- Which identity providers do design partners use (Entra ID, Okta, Google, Keycloak)?
- Do agents need to work fully offline (air-gapped), with a local Trivy database mirror?

## Non-goals

- Replacing GitHub Actions, GitLab CI or other build systems.
- Editing user compose files or environment secrets automatically (the compose editor only saves changes the person has reviewed).
- General-purpose remote shell/command execution.
- Kubernetes/Argo/Flux cluster orchestration.
- Permanent runtime patching of app libraries outside CI or upstream images.

## Success metrics

Free product:

- **Safety:** zero unplanned container outages during update/patch; 100% of failed deploys auto-roll back when a previous digest exists.
- **Recovery:** every applied patch has a visible revert path and retained backup policy.
- **Clarity:** failed actions include a concrete cause and next step in the UI and logs.
- **Hygiene:** no unbounded growth of dangling images/patch backups; storage alerts before disk saturation.
- **Time saved:** an operator can review and safely update a multi-project host from one screen without touching compose files.
- **Trust:** users can explain exactly which image digest is running and why.

Commercial edition:

- **Demand:** design partners signed up before paid code is written; waitlist sign-ups per month.
- **Fit:** design partners keep using the fleet view weekly after the first month.
- **Trust:** no paid feature ever removes or limits something a free single host could do.
