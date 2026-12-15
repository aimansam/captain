<div align="center">

# ⚓ Captain

**Secure your Docker containers: audit risky settings, scan images for vulnerabilities, and manage everything from one small dashboard.**

Captain shows which of your containers are misconfigured or exposed and which images carry known vulnerabilities, then lets you fix things from the same page: start, stop, rebuild, switch auto-start, and clean up with a preview of exactly what will be removed.

[![CI](https://github.com/aimansam/captain/actions/workflows/ci.yml/badge.svg)](https://github.com/aimansam/captain/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/aimansam/captain)](https://github.com/aimansam/captain/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Captain demo](docs/demo.gif)

</div>

## Quick start

Run this on the Linux machine whose containers you want to watch (needs Docker and Compose v2):

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh
```

It writes `docker-compose.yml` and `.env` to `/opt/captain` (`~/captain` when not root), generates a password, starts Captain and prints the address and password. If your user can't use Docker, pipe it to `sudo sh` instead. Run it again to upgrade; your password and settings are kept. Options go after `sh -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh -s -- --port 9000 --bind 127.0.0.1
```

| Option | What it does |
| --- | --- |
| `--dir DIR` | Where to keep the compose file and `.env` |
| `--port PORT` | Port to serve on (default `8787`) |
| `--bind ADDRESS` | Only listen on this address, e.g. `127.0.0.1` (default: all; `--bind all` resets it) |
| `--password PASS` | Use this password instead of a generated one |
| `--version TAG` | Run a specific release, e.g. `0.2.0` (default `latest`) |
| `--read-only` | View-only dashboard |
| `--stacks DIR` | Mount a folder of compose projects read-only to enable [Rebuild](#enabling-rebuild); repeatable |

To remove it, run the uninstall script. It removes Captain's container, network, image and the folder the install script made, and asks before deleting its data volume. A folder the install script didn't create, such as a git clone, is left alone, and so are your other containers.

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/uninstall.sh | sh
# no questions: add  -s -- --yes   (and --purge to delete the data volume too)
```

Prefer to read a script before running it? Download it first (`curl -fsSLO …/install.sh`), then run `sh install.sh --help`.

Or run it with plain Docker:

```bash
docker run -d --name captain --restart unless-stopped \
  -p 8787:8787 \
  -e ADMIN_PASSWORD='pick-a-long-password' \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v captain-data:/data \
  ghcr.io/aimansam/captain:latest
```

Open <http://localhost:8787> and sign in. Works on amd64 and arm64 (Raspberry Pi included).

Want to look around first? Run it with fake data, no Docker access needed:

```bash
docker run --rm -p 8787:8787 -e DEMO=true ghcr.io/aimansam/captain:latest   # password: demo
```

<details>
<summary>Docker Compose</summary>

```yaml
services:
  captain:
    image: ghcr.io/aimansam/captain:latest
    container_name: captain
    restart: unless-stopped
    ports:
      - "8787:8787"
    environment:
      ADMIN_PASSWORD: ${ADMIN_PASSWORD:?set a password}
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - captain-data:/data          # vulnerability database and scan results (optional)

volumes:
  captain-data:
```
</details>

## Features

- **Security checks**: reviews every container's configuration (privileged, Docker socket mounted, host network, database ports open to the network, root user, no limits...) and the Docker daemon, with a fix hint for each finding. Containers with a high or medium finding get a badge right on the dashboard. See [Security checks](#security-checks).
- **Vulnerability scan**: scans the images your containers actually use for known CVEs with [Trivy](https://github.com/aquasecurity/trivy), filter by severity or "fixable only", and link out to each CVE.
- **Fix guidance**: each config finding comes with the exact compose change for that service (or the `docker run` flags), ready to copy. Each image shows whether a newer build or version exists, what it would fix before you pull it, a one-click update for compose projects, and which packages to upgrade. Captain also tracks what was fixed and what is new since your last review or scan.
- **Live overview**: running count, CPU, memory and disk usage, plus per-container CPU, RAM and network, refreshed every 3 seconds.
- **One-click control**: start, stop and restart any container. Stopping Captain itself is blocked.
- **Compose projects**: containers are grouped by project, with a single **Up** and **Down** button per project. Down only stops containers; nothing is removed.
- **Rebuild a project**: one click runs `docker compose up -d --build` with live output, optionally pulling newer images first. Containers whose image or settings changed are recreated; volumes are kept. See [Enabling Rebuild](#enabling-rebuild).
- **Auto-start switch**: choose per container whether it comes back after a reboot or Docker restart (`unless-stopped` vs `no`).
- **Cleanup with a preview**: see stopped containers, unused images, dangling images, build cache, unused networks and unused volumes, then tick exactly what to remove. Containers and volumes are grouped by compose project, biggest volumes first, with leftover anonymous volumes in a group of their own. Only containers that are safe to drop are pre-selected: stopped 7+ days, part of a compose project (so compose can recreate them) and holding no data outside a volume. Ones that do hold data are flagged with how much. **Unused images and volumes are never pre-selected**, because deleting a volume destroys its data. Running containers, images in use and in-use volumes are refused, and the result shows the space freed per type.
- **Open vs internal ports**: each container shows two labelled groups. **Open** ports are published on the host, so you can reach them from your network (click one to open it); a lock marks ports open only to the Docker host. **Internal** ports are what the container listens on inside Docker; one that isn't open can only be reached by other containers on the same network. Ranges are collapsed and UDP is marked. The **Ports** page lists every open port in one table sorted by port number, with an **Internal only** section below it; it flags ports wanted by two containers, tells you when a port number is free, and names containers on the host network (whose ports Docker can't list).
- **Logs**: tail the last 200 lines of any container.
- **Search and filter** by name, image, project or port number (`8080`, `53/udp`).
- **Light, dark or system theme**: switch with the button in the top bar; your choice is remembered.
- **Light**: one small container, no database, no agent.

| Security checks | Vulnerability scan |
|---|---|
| ![Security checks](docs/security.png) | ![Vulnerabilities](docs/vulnerabilities.png) |
| **Dashboard** | **Ports** |
| ![Dashboard](docs/dashboard-dark.png) | ![Ports](docs/ports.png) |
| **Cleanup preview** | **Rebuild with live output** |
| ![Cleanup](docs/cleanup.png) | ![Rebuild](docs/rebuild.png) |
| **Logs** | |
| ![Logs](docs/logs.png) | |

## Where it fits

Plenty of good Docker tools exist. Captain aims at a specific gap: seeing and fixing container security issues without leaving a small, day-to-day dashboard.

| Tool | Best for |
|---|---|
| **Captain** | Finding risky container settings and vulnerable images, then fixing and managing containers from one small dashboard. |
| Trivy | The scanner Captain uses for image CVEs. Use it directly for CI pipelines and deeper scanning (secrets, IaC). |
| Docker Bench for Security | A full CIS Docker Benchmark audit of the host. Captain's checks are a smaller, practical subset. |
| Portainer | Full container platform: stacks, registries, users, teams, Kubernetes. |
| Dockge | Editing and managing compose stacks and their files. |
| Dozzle | Real-time log viewing. |

## Security checks

The **Security** section has two parts. They help you find and fix problems; they don't guarantee a setup is secure, and the config checks are a practical set rather than the full CIS Docker Benchmark.

**Config checks** read each container's settings (nothing is scanned or installed) and group findings by severity:

| Severity | Checks |
|---|---|
| High | privileged; host PID/IPC namespace; Docker socket mounted; writable mount of a system path (`/etc`, `/root`...); dangerous capabilities (`SYS_ADMIN`, `NET_ADMIN`...); a database port published on all interfaces |
| Medium | host network; seccomp/AppArmor disabled; any other port published on all interfaces |
| Low | runs as root; no memory limit; no healthcheck; image not pinned (`latest` or untagged) |

It also checks the Docker daemon (for example, whether seccomp is active). If a finding is intentional, mark it as accepted with a label. It stays visible but stops counting:

```yaml
services:
  traefik:
    labels:
      captain.security.ignore: "docker-sock,root-user"
```

Captain's own Docker socket mount is accepted automatically. Containers with a high or medium finding get a small badge on the main dashboard.

Press **Show fix** next to a container for the exact change: the lines to remove and add in that service's compose file (or the `docker run` flags for containers started by hand), with notes on when the setting is legitimately needed. Examples: binding a database port to `127.0.0.1`, a `mem_limit` sized from what the container uses now, a healthcheck for well-known images, or a read-only socket proxy instead of the Docker socket. Captain doesn't edit your files: copy the change, then apply it with `docker compose up -d` or **Rebuild**. The **Changes** page lists the findings that appeared or disappeared since you last pressed **Mark as reviewed**.

**Vulnerabilities** scans the images in use with Trivy. Press **Scan all** or scan one image, then expand it to see each CVE, its package, the fixed version and a link to details. Things to know:

- Mount a volume at `/data` (as in the examples above) so the vulnerability database and results survive restarts. Without it everything still works, but the database is downloaded again after each restart.
- The first scan downloads Trivy's database: about 80 MB to download, **about 1.6 GB on disk**. Nothing is downloaded until you scan.
- Trivy adds about 50 MB to the image download (about 170 MB on disk).
- Scans only read your images; they never change anything, so they still work in `READ_ONLY` mode.
- Behind a firewall or offline, point `TRIVY_DB_REPOSITORY` at a mirror. Set `SCAN_INTERVAL_HOURS` to rescan automatically.

Security has four pages in the sidebar: **Config checks**, **Vulnerabilities** (open an image for its findings, packages to upgrade and updates), **Updates** (every image's newer builds and versions, grouped) and **Changes** (what was fixed or is new). To fix an image:

- **Check for updates** asks each image's registry whether its tag has a newer build, and lists newer patch, minor and major versions of the same tag line (`1.27-alpine` → `1.29-alpine`). Only public registry metadata is read, anonymously; nothing is pulled. Images that aren't in a public registry are marked *built here*.
- **Scan to compare** scans a newer build or version straight from its registry and says how many findings it fixes, how many remain and how many it brings. Newer software sometimes has new findings of its own, so compare before you switch.
- **Update** pulls the newer build and recreates the compose project through Rebuild. A new version is a one-line change to the `image:` line, which Captain shows for you to copy.
- **Update all** does that for every compose project with a newer build, one project at a time, after showing you which ones. Projects whose compose files Captain can't reach, containers started without compose, and Captain itself are left out.
- **Automatic updates** are off until you switch on individual projects (Security → Updates → Automatic updates → Settings). Then, every 6 or 12 hours, daily or weekly, Captain checks the registries and updates those projects to newer builds of the tags they already use. New versions are never applied automatically, and switching a project on doesn't update it right away. Recent runs and their logs are listed there. Settings are kept in `/data`; in read-only mode nothing is updated.
- **Packages to upgrade** lists each package with fixes, the version that fixes it, and the base system (flagged when it's end of life). For images you build, it gives the upgrade line for your Dockerfile.
- After an update, the new image is scanned automatically if the old one had been, and **Changes** shows what was fixed and what is new since the previous scan.

## Enabling Rebuild

Rebuild needs the compose files, which live on your host, not in Docker. Mount the folders that hold your compose projects **read-only, at the same path as on the host**:

```yaml
services:
  captain:
    image: ghcr.io/aimansam/captain:latest
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /srv/stacks:/srv/stacks:ro        # same path inside and outside
```

Captain reads each project's location from its compose labels and shows a **Rebuild** button only when the files are reachable. Notes:

- It runs `docker compose -p <project> up -d --build` (plus `pull` if you tick the box), with Captain's own secrets kept out of the process environment.
- Captain can't rebuild its own project (it would stop itself). Run `docker compose up -d --build` on the host for that.
- Rebuild runs the build steps in your compose files, so only mount folders you trust. It's disabled in `READ_ONLY` mode.
- The image includes the Docker CLI, Compose and Buildx for this feature, which makes it larger than a bare Node image.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `ADMIN_PASSWORD` | required | Login password, at least 8 characters. |
| `SESSION_SECRET` | random | Keeps sessions valid across restarts. Generate with `openssl rand -hex 32`. |
| `PORT` | `8787` | Port inside the container. |
| `SECURE_COOKIE` | `false` | Set `true` when served over HTTPS. |
| `TRUST_PROXY` | `false` | Set when Captain is behind a reverse proxy, so login rate limiting sees each client's address: `1` (one proxy in front), `loopback`, or the proxy's address or subnet. Leave it unset if Captain is reached directly, or the client address could be faked. |
| `READ_ONLY` | `false` | View-only mode: every action and cleanup is disabled. |
| `SCAN_INTERVAL_HOURS` | `0` | Rescan images automatically every N hours (`0` = only when you press Scan). |
| `TRIVY_DB_REPOSITORY` | Trivy default | Mirror for the vulnerability database, e.g. `public.ecr.aws/aquasecurity/trivy-db`. |
| `DEMO` | `false` | Serve fake data instead of talking to Docker. |

## Securing Captain itself

Captain mounts the Docker socket. **Anyone who can sign in can control every container on the host**, which is effectively root. Please:

- Use a long, unique password. Failed logins are rate limited (5 per 15 minutes per address). Changing the password signs out every session.
- Don't expose it directly to the internet. Keep it on your LAN, behind a VPN, or behind a reverse proxy or tunnel with its own authentication, and set `SECURE_COOKIE=true` when using HTTPS. Behind a proxy, also set `TRUST_PROXY` so one person's failed logins don't lock everyone out.
- Use `READ_ONLY=true` if you only want to look.

Actions are only accepted from Captain's own page: other sites, and other apps on the same host, can't trigger them through your browser, and Captain can't be embedded in another page. Captain has no endpoint for running arbitrary commands or creating containers. What it runs is `docker compose up` for a project's own compose files when you press Rebuild, and Trivy to read your images when you press Scan. It contacts image registries only when you press **Check for updates** or **Scan to compare**, or on the schedule of automatic updates if you switch them on for a project; those then run `docker compose pull` and `up` for that project. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Development

```bash
# backend
cd server && npm install && DEMO=true ADMIN_PASSWORD=demo npm start     # http://localhost:8787
# frontend (hot reload, proxies /api to :8787)
cd web && npm install && npm run dev
# tests
cd server && npm test
```

Regenerate the screenshots and demo GIF with `scripts/screenshots.py` (see the file header).

## Roadmap

- Crash and unexpected-stop alerts with an event timeline
- Locked containers that refuse stop, restart and cleanup
- CPU and memory history charts
- Healthcheck and restart-loop indicators
- Per-container image update checks
- Wider coverage of the CIS Docker Benchmark

Ideas and pull requests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
