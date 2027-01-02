<div align="center">

# ⚓ Captain

**Ship secure Docker containers.**

A lightweight, self-hosted Docker security dashboard and Portainer alternative: vulnerability scanning, configuration audit and image patching for Docker and Docker Compose. Find vulnerable packages and risky settings in the containers you build and run, see what to fix first, and fix it in the same place.

[![CI](https://github.com/aimansam/captain/actions/workflows/ci.yml/badge.svg)](https://github.com/aimansam/captain/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/aimansam/captain)](https://github.com/aimansam/captain/releases)
[![Downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Faimansam%2Fcaptain%2Fbadges%2Fdownloads.json)](https://github.com/aimansam/captain/pkgs/container/captain)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[Website](https://captain.aimansam.my/)** · **[Docs](https://captain.aimansam.my/docs/)** · **[Install](https://captain.aimansam.my/docs/install/)**

![Captain demo](docs/demo.gif)

</div>

## Features

- **[Security score](docs/security.md#security-score)** out of 100, where every problem takes a percentage by severity, fix and reach, with a trend and a **Fix first** list
- **[Config checks](docs/security.md#config-checks)** for privileged containers, the Docker socket, open database ports, root users..., each with the compose change that fixes it
- **[Vulnerability scans](docs/security.md#vulnerabilities)** of the images you run, with [Trivy](https://github.com/aquasecurity/trivy)
- **[Updates and patches](docs/patching.md)**: what a newer image would fix, or a patched copy built with [copa](https://github.com/project-copacetic/copacetic), with rollback
- **[Compose projects](docs/compose.md)**: create, edit with a reviewed diff and undo, deploy, rebuild
- **[Day-to-day control](docs/features.md)**: containers, logs, ports, cleanup with a preview, and Captain [updates itself](docs/install.md#updating-captain)
- **[Users and roles](docs/settings.md#users-and-roles)**: viewer, operator or admin, each with their own username and password, and a record of who did what
- **Light**: one container, no database server, no agent; amd64 and arm64

| Dashboard | Security score | Patch |
|---|---|---|
| ![Dashboard](docs/dashboard-dark.png) | ![Security score](docs/security-score.png) | ![Patch](docs/patch.png) |

[More screenshots](docs/features.md)

## Quick start

On the Linux machine to watch (Docker and Compose v2):

```bash
curl -fsSL https://raw.githubusercontent.com/aimansam/captain/main/scripts/install.sh | sh
```

Open the `https://` address it prints, enter the setup code and make your account. Captain serves HTTPS with its own certificate: the browser warns once until you [trust it](docs/install.md#https). [Options and other ways to install](docs/install.md).

Try it with fake data first:

```bash
docker run --rm -p 8787:8787 -e DEMO=true ghcr.io/aimansam/captain:latest   # sign in as admin, password demo
```

## Keep it safe

Captain mounts the Docker socket: **an admin or operator who signs in controls every container on the host.**

- Use a long, unique password, and give other people [an account of their own](docs/settings.md#users-and-roles) with only the role they need. Set `READ_ONLY=true` if nobody should change anything.
- Don't expose it to the internet: keep it on your LAN, behind a VPN or behind a reverse proxy with its own sign-in. Keep Captain's [HTTPS](docs/install.md#https) on (behind your own HTTPS proxy, turn on the secure cookie instead); behind a proxy, set `TRUST_PROXY` ([Settings](docs/settings.md#access-and-sign-in)).

What Captain runs and contacts: [Captain's own security](docs/security.md#captains-own-security). Report a vulnerability: [SECURITY.md](SECURITY.md).

## Docs

Read them on **[captain.aimansam.my](https://captain.aimansam.my/docs/)**, with search, or here on GitHub:

[Install and update](docs/install.md) · [Features](docs/features.md) · [Security](docs/security.md) · [Patching](docs/patching.md) · [Compose](docs/compose.md) · [Settings](docs/settings.md) · [Backup](docs/backup.md) · [CI/CD](docs/ci-cd.md) · [Troubleshooting](docs/troubleshooting.md) · [Compared with other tools](docs/comparison.md) · [Architecture](docs/architecture.md) · [Roadmap](roadmap.md)

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The bundled Inter font is under the [SIL Open Font License 1.1](web/src/assets/fonts/Inter-LICENSE.txt).
