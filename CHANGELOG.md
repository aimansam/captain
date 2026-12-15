# Changelog

## Unreleased

- Unknown `/api/...` paths now answer with a JSON 404 instead of the web page
- `COPA_BUILDKIT_ADDR` is passed through by the install script and the example compose file
- Dependencies: dockerode 5 (drops a vulnerable `uuid`), Vite 8, Express 5, React 19; `npm audit` is clean for the server and the web app
- The image build no longer copies local `node_modules` into the build, which could mix host binaries into the image
- Release notes are taken from this changelog automatically; GitHub Actions moved to their Node 24 versions, and Dependabot watches the dependencies
- `/healthz` checks that Docker is reachable (503 when it isn't) and reports whether the scanner is available; login attempts are kept in `/data`, so restarting no longer clears the failed-login lockout
- The dashboard polls a single `/api/overview` request per tick, `docker system df` is cached for a minute, and the security score is recorded in the background so the 60-day trend has no gaps
- **Scan all** skips images already scanned (use **Rescan** on one image to force it), scans run two at a time once the database is ready, newly used images are scanned automatically, and scan/update progress polling reads memory instead of re-listing Docker
- **Fix packages** lists every fixable package even on images with more than 500 findings and picks the fixed version from the installed series; it warns when a newer upstream image exists (with a one-click update check) or the scan is old or running, and the Update tab lists which bind mounts and volumes to back up before updating
- Config fixes that replace or edit lines say which to remove, copy only the added lines, and warn when a key may already exist
- App-library findings show a single terminal command that builds a `<tag>-app-patched` copy with each library at its latest version (pip, Composer, npm/yarn/pnpm, gem), or why it needs a rebuild (Go)
- **Patch** keeps its result across restarts (an interrupted patch shows as failed), scans the patched copy automatically, and suggests a `docker-compose.override.yml` snippet (`pull_policy: never`)
- Patched copies (system and app-patched) can be switched in one click: Captain retags the copy onto the tags the containers use and force-recreates those services, records the previous image per tag in `/data/applied-patches.json`, reverts automatically if recreating fails, and has a **Revert to original image** button
- Modals and the log drawer trap keyboard focus and restore it on close; error banners are announced to screen readers
- CI runs ESLint for the server and web app and the web unit tests (`node --test`)

## 0.4.0

- Security fixes for config findings: **Show fix** gives the exact compose change for that service (lines to remove and add, ready to copy) or the `docker run` flags, with notes on when the setting is really needed. Port ranges stay one line, memory limits are sized from current use, healthchecks fit well-known images, and the Docker socket gets a read-only proxy instead
- **Since your last review**: config findings that appeared or were fixed since you last pressed **Mark as reviewed**
- **Check for updates**: for each image in use, whether its tag has a newer build and which newer patch, minor and major versions exist, read anonymously from Docker Hub, GHCR, lscr.io, Quay and other public registries; local builds are marked *built here*
- **Scan to compare**: scans a newer build or version from its registry, without pulling it, and shows what it fixes, what remains and what it brings
- **Update** a compose project to the newer build through Rebuild; afterwards its new images are scanned (if the old ones were) and the list shows what was fixed and what is new since the previous scan
- **Packages to upgrade** per image, with the version that fixes each package, the base system and an end-of-life warning, plus the Dockerfile upgrade line for images you build
- New sidebar navigation: Containers, Ports and the Security pages (Config checks, Vulnerabilities, Updates, Changes) with counts for open findings, updates and changes. It folds into a menu on phones
- Every page has its own address (`#/security/updates`, an image's page, …), so the browser's back button, bookmarks and shared links work
- Each image opens on its own page with Findings, Packages to upgrade and Update
- **Update all**: pulls newer builds and recreates every compose project that has one, one at a time, with progress and a log per project
- **Automatic updates**, opt-in per project: on a schedule (every 6 or 12 hours, daily or weekly) Captain checks the registries and updates the projects you switched on to newer builds of the same tag. New versions are never applied automatically; nothing runs in read-only mode
- **Security score**: Security → Overview scores the setup out of 100 (grade A to F) from container settings, vulnerabilities, updates and coverage, and the Docker daemon, with the change since last week, a 60-day trend, a **Fix first** list of what costs the most points and a breakdown of every point lost. The grade also shows in the sidebar and on the dashboard
- Images on the Vulnerabilities page show how reachable their containers are (open to the network, host network, this host only) and are sorted **Fix first** by default: fixable critical and high findings, weighed by that reachability. Sorting by findings or name is still there
- Findings are marked **System** (base image packages) or **App** (libraries inside a program) with a Kind filter; the image's **Packages to upgrade** tab is now **Fix packages**, with system packages and app libraries apart and the file each library was found in
- **Patch**: upgrades an image's outdated system packages with copa (bundled, about 30 MB) into a `<tag>-patched` copy, then scans it and shows what was fixed. Needs Docker's containerd image store or a BuildKit address in `COPA_BUILDKIT_ADDR`; disabled in read-only mode
- Rebuild's pull step skips images that exist only on this host (`--ignore-pull-failures`), such as a patched copy
- Fix: outgoing connections to far-away registries no longer time out where the container has no IPv6 route

## 0.3.0

- One-line install: `curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh` checks Docker and Compose, writes a compose file and `.env` with a generated password, starts Captain, waits until it answers and prints the address and password. Run it again to upgrade or to change `--port`, `--bind`, `--version`, `--read-only` or `--stacks`; the password and other settings are kept
- Uninstall script: removes Captain's container, network, image and install folder, and asks before deleting its data volume (`--yes`, `--purge` for no questions). It never deletes a folder the install script didn't create and refuses a `captain` container that isn't Captain
- CI lints both scripts with shellcheck

## 0.2.0

- Cleanup: stopped containers are only pre-selected when they're 7+ days old, part of a compose project and hold less than 50 MB of their own data; ones started by hand or holding data are shown but left unticked, with a "212 MB not in a volume" warning, and the confirmation names them
- Cleanup: new **Unused images** section for tagged images no container uses (previously only dangling images were offered, often a small part of the reclaimable space); never pre-selected, removed tag by tag and never forced
- Cleanup: containers and volumes are grouped by compose project with a tick box per group; anonymous volumes have their own group and a "Select all anonymous" shortcut; volumes are sorted biggest first with their age
- Cleanup: the result shows the space freed per type and lists anything that couldn't be removed
- The cleanup API accepts `unusedImages` (image IDs) and the preview returns `unusedImages`, per-container `preselect`, `hasData`, `recreatable` and `volumes`, and each volume's `project` and `createdAt`
- Ports: each container shows **Open** ports (published on the host, clickable, a lock when open only to the Docker host) and **Internal** ports (what it listens on inside Docker, including ones that aren't published) as two labelled groups; ranges are collapsed (`25500–25600`) and UDP is marked. Previously ports were appended to the image line, often cut off, and unpublished ports weren't shown at all
- Ports tab: every open port in one table, sorted by port, with its internal port, the protocol and where it's reachable from, plus an **Internal only** section; flags a port wanted by two containers, says when a searched port is free, and lists host-network containers
- Search on the Containers tab matches open and internal port numbers (`8080`, `53/udp`)
- Stopped containers show the ports they will publish when started
- The API now returns open ports as objects (`host`, `hostEnd`, `container`, `containerEnd`, `proto`, `bind`), internal ports (`port`, `portEnd`, `proto`, `published`) and a `hostNetwork` flag
- Security: actions are refused when they come from another site or another app on the same host (checked with `Sec-Fetch-Site` and `Origin`), and pages can't be framed
- Security: an undecodable cookie set by another app on the same host no longer makes every request fail
- Security: changing `ADMIN_PASSWORD` signs out existing sessions
- Security: new `TRUST_PROXY` setting, so behind a reverse proxy failed logins are counted per client instead of locking everyone out; old failed-login records are pruned
- Security: container, network and volume names are validated before they reach the Docker API
- Captain recognises its own container even with a custom `hostname:` or `network_mode: host`, and stopping it by name is refused too
- Rebuild results are kept in `/data` across restarts; a rebuild cut short by a restart shows as interrupted
- Cleanup preview no longer fails when a container disappears while it loads
- Reproducible builds: the image and CI install from lockfiles with `npm ci`
- Theme toggle (system, light, dark) in the top bar and on the login screen; the choice is remembered
- Reframed as a container-security tool: new tagline, README and social preview now lead with security checks and the vulnerability scan
- Security tab: configuration checks for every container and the Docker daemon, with fix hints and an ignore label for accepted risks
- Image vulnerability scanning with Trivy (results persisted in `/data`), CVE list with severity and fixable-only filters
- Risk badge on dashboard rows for containers with high or medium findings
- Rebuild a compose project from the UI (`docker compose up -d --build`) with live output and an optional "pull newer images first"
- Build-time fix: faster multi-arch image builds

## 0.1.0

First public release.

- Container list grouped by compose project with live CPU, memory and network
- Start, stop and restart, plus project-level Up and Down
- Per-container auto-start (restart policy) switch
- Cleanup with preview and per-item selection: stopped containers, dangling images, build cache, networks, volumes
- Log viewer, search and filter, light and dark themes
- Password login with rate limiting, `READ_ONLY` and `DEMO` modes
- Multi-arch image (amd64, arm64)
