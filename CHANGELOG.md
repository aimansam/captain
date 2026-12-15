# Changelog

## Unreleased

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
