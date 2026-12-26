<div align="center">

# ⚓ Captain

**Secure your Docker containers: audit risky settings, scan images for vulnerabilities, and manage everything from one small dashboard.**

Captain scores how secure your setup is, shows which containers are misconfigured or exposed and which images carry known vulnerabilities, and tells you what to fix first. Then it lets you fix things from the same page: copy the compose change (or review and save it in the built-in compose editor), update or patch an image, start, stop and rebuild, and clean up with a preview of exactly what will be removed.

[![CI](https://github.com/aimansam/captain/actions/workflows/ci.yml/badge.svg)](https://github.com/aimansam/captain/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/aimansam/captain)](https://github.com/aimansam/captain/releases)
[![Image](https://img.shields.io/badge/image-ghcr.io%2Faimansam%2Fcaptain-2496ED?logo=docker&logoColor=white)](https://github.com/aimansam/captain/pkgs/container/captain)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Captain demo](docs/demo.gif)

</div>

## What it does

- **Security score**: one number out of 100, graded A to F, from container settings, vulnerabilities, updates and the Docker daemon, with a 60-day trend and a **Fix first** list. [More](docs/security.md#security-score)
- **Config checks**: privileged containers, a mounted Docker socket, host network, database ports open to the network, root users, missing limits... each with the exact compose change to fix it. [More](docs/security.md#config-checks)
- **Vulnerability scan**: the images your containers use, scanned with [Trivy](https://github.com/aquasecurity/trivy), sorted by what to fix first and split into system packages and app libraries. [More](docs/security.md#vulnerabilities)
- **Updates and patches**: newer builds and versions of each image and what they would fix, and when there is none yet, **Patch** builds a fixed copy with [copa](https://github.com/project-copacetic/copacetic) and switches to it, with rollback if it fails. [More](docs/patching.md)
- **Compose projects**: create, edit, deploy, rebuild and delete compose projects, with a reviewed diff, validation, history and undo; adopt projects whose files are gone. [More](docs/compose.md)
- **Day-to-day control**: a dashboard of what needs you, live container list with start, stop and logs, the ports in use and their conflicts, and cleanup with a preview. [More](docs/features.md)
- **Updates itself**: a new Captain version installs from the System page, or automatically, and goes back if it isn't healthy. [More](docs/install.md#updating-captain)
- **Light**: one small container, no external database, no agent. Works on amd64 and arm64 (Raspberry Pi included).

| Dashboard: what needs you, worst first | Containers |
|---|---|
| ![Dashboard](docs/dashboard-dark.png) | ![Containers](docs/containers.png) |
| **Security score** | **Vulnerability scan** |
| ![Security score](docs/security-score.png) | ![Vulnerabilities](docs/vulnerabilities.png) |
| **Patch** | **Compose projects** |
| ![Patch](docs/patch.png) | ![Compose projects](docs/compose.png) |

More screenshots are in the [feature tour](docs/features.md).

## Quick start

Run this on the Linux machine whose containers you want to watch (needs Docker and Compose v2):

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh
```

- It installs Captain in `/opt/captain` (`~/captain` when not root) and starts it.
- It finds your compose projects and mounts their folders, so Rebuild and the compose editor work straight away.
- It prints Captain's address and a one-time **setup code**: open the address, enter the code and pick your password. A short guided setup follows.
- If your user can't use Docker, pipe it to `sudo sh` instead. Options (port, address, folders, read-only...) are in the [install guide](docs/install.md#install-with-the-script).

Want to look around first? Run it with fake data, no Docker access needed:

```bash
docker run --rm -p 8787:8787 -e DEMO=true ghcr.io/aimansam/captain:latest   # password: demo
```

Prefer plain `docker run` or your own compose file? See [Install without the script](docs/install.md#install-without-the-script).

## Updating and uninstalling

Captain checks for new releases and shows a badge on the System icon when one is out. **Update** on the System page installs it, without a shell, and puts the previous version back if the new one isn't healthy; an optional switch does it automatically at an hour you pick. Running the install script again also upgrades it and keeps your settings. See [Updating Captain](docs/install.md#updating-captain).

To remove it:

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/uninstall.sh | sh
```

It removes Captain's container, network, image and the folder the install script made, and asks before deleting its data volume. Your other containers are left alone. See [Uninstall](docs/install.md#uninstall).

## Securing Captain itself

Captain mounts the Docker socket. **Anyone who can sign in can control every container on the host**, which is effectively root. Please:

- Use a long, unique password. Failed logins are rate limited (5 per 15 minutes per address), and a setup code is replaced after 5 wrong tries. Changing the password signs out every session.
- Don't expose it directly to the internet. Keep it on your LAN, behind a VPN, or behind a reverse proxy or tunnel with its own authentication, and turn on the HTTPS cookie (`SECURE_COOKIE=true`) when using HTTPS. Behind a proxy, also set `TRUST_PROXY` so one person's failed logins don't lock everyone out. Both are on the Settings page's **Access** tab.
- Use `READ_ONLY=true` if you only want to look.

Actions are only accepted from Captain's own page: other sites, and other apps on the same host, can't trigger them through your browser, and Captain can't be embedded in another page. Captain has no endpoint for running arbitrary commands or creating containers (the only containers it makes on its own are the update helper and, to see whether a project's compose files are still on the host, a never-started container from its own image with that file mounted read-only, removed at once), and it writes compose files only when `COMPOSE_EDIT=true` and an admin saves a reviewed change (and its own compose file and `.env` only when an admin applies reviewed container settings), and creates or deletes project folders only inside `COMPOSE_ROOT`. What it runs is `docker compose up` for a project's own compose files when you press Rebuild, Trivy to read your images when you press Scan, copa to write a patched copy of an image when you press Patch or Patch selected, and `docker compose up -d --force-recreate` for the services using an image when you switch to a patched copy or revert. Switching retags the patched copy onto the tags those containers already use; the previous image per tag is recorded in `/data/captain.db` and kept under a `<tag>-original` backup tag so it can be restored. It contacts image registries for your images only when you press **Check for updates** or **Scan to compare**. For itself, it asks GitHub's API about twice a day for the newest Captain release and Docker for the newest build of its own tag (`UPDATE_CHECK=false` stops both until you press **Check now**), and an update starts the `captain-self-update` helper container described in [Updating Captain](docs/install.md#updating-captain). See [SECURITY.md](SECURITY.md) to report a vulnerability.

Captain's own image is scanned the same way: CI scans every build with the bundled Trivy and fails on fixable high or critical findings in its Alpine or Node packages. The bundled Trivy and copa are compiled from their release source with the newest Go patch release and `golang.org/x` libraries, and the latest release is rebuilt every day with fresh base packages under the same tags, which **Update** on the System page offers too.

## Documentation

| Page | What's in it |
|---|---|
| [Install, update and uninstall](docs/install.md) | The install script and its options, which folders Captain mounts, installing with `docker run` or compose, moving to the install script, updating Captain |
| [Feature tour](docs/features.md) | Dashboard, containers, ports, cleanup, system page, search and themes |
| [Security](docs/security.md) | The score, config checks, vulnerabilities, updates and how to fix an image |
| [Patching images](docs/patching.md) | What Patch does, the Patch page, switching and reverting, app libraries, limits |
| [Compose projects](docs/compose.md) | The Compose tab, the editor, Rebuild, adopting projects, deleting |
| [Settings and configuration](docs/settings.md) | The Settings page, every environment variable, API tokens, single sign-on, webhooks |
| [Backup and restore](docs/backup.md) | What Captain keeps, backup and restore from the System page or the API, moving hosts |
| [CI/CD](docs/ci-cd.md) | A GitHub Actions template, the CI webhook, private registries, patching vs CI rebuilds |
| [Troubleshooting](docs/troubleshooting.md) | Install and update, sign-in, compose and Rebuild, patching, a debugging checklist |
| [Architecture](docs/architecture.md) | How the code is organized, for contributors |

## Where it fits

Plenty of good Docker tools exist. Captain aims at a specific gap: seeing and fixing container security issues without leaving a small, day-to-day dashboard.

| Tool | Best for |
|---|---|
| **Captain** | Finding risky container settings and vulnerable images, then fixing them and managing containers and compose projects from one small dashboard. |
| Trivy | The scanner Captain uses for image CVEs. Use it directly for CI pipelines and deeper scanning (secrets, IaC). |
| Docker Bench for Security | A full CIS Docker Benchmark audit of the host. Captain's checks are a smaller, practical subset. |
| Portainer | Full container platform: stacks, registries, users, teams, Kubernetes. |
| Dockge | A dedicated compose-stack manager (web terminal, several hosts through agents). Captain's Compose tab covers creating, editing, deploying and deleting stacks on one host. |
| Dozzle | Real-time log viewing. |

## Development

```bash
cd server && npm install && DEMO=true ADMIN_PASSWORD=demo npm start     # http://localhost:8787
cd web && npm install && npm run dev                                    # hot reload, proxies /api to :8787
```

Checks, screenshots and conventions are in [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/architecture.md](docs/architecture.md). What's planned is in the [roadmap](roadmap.md); ideas and pull requests are welcome.

## License

[MIT](LICENSE). The bundled Inter font is under the [SIL Open Font License 1.1](web/src/assets/fonts/Inter-LICENSE.txt).
