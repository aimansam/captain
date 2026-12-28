---
title: Self-hosted Docker security dashboard
---

# Captain documentation

Captain is a self-hosted Docker security dashboard: it audits container settings, scans images for vulnerabilities with Trivy, patches images with copa, and manages containers and compose projects on one host. Start with [Install](install.md), or try the demo:

```bash
docker run --rm -p 8787:8787 -e DEMO=true ghcr.io/aimansam/captain:latest   # sign in as admin, password demo
```

| Page | What's in it |
|---|---|
| [Install, update and uninstall](install.md) | The install script and its options, which folders Captain mounts, installing with `docker run` or compose, updating Captain |
| [Feature tour](features.md) | Dashboard, containers, ports, cleanup, the System page, search and themes |
| [Security](security.md) | The security score, config checks, vulnerabilities, updates, how to fix an image, Captain's own security |
| [Patching images](patching.md) | What Patch does, the Patch page, switching and reverting, app libraries, limits |
| [Compose projects](compose.md) | The Compose tab, the editor, Rebuild, adopting projects, deleting |
| [Settings and configuration](settings.md) | The Settings page, every environment variable, API tokens, single sign-on, webhooks |
| [Backup and restore](backup.md) | What Captain keeps, backup and restore, moving hosts |
| [CI/CD](ci-cd.md) | A GitHub Actions template, the CI webhook, private registries, patching vs CI rebuilds |
| [Troubleshooting](troubleshooting.md) | Install and update, sign-in, compose and Rebuild, patching, a debugging checklist |
| [Compared with other tools](comparison.md) | Captain next to Portainer, Dockge, Dozzle, Komodo, Dokploy, Trivy and Docker Bench |
| [Architecture](architecture.md) | How the code is organized, for contributors |

Back to the [project README](https://github.com/aimansam/captain#readme) · [Roadmap](https://github.com/aimansam/captain/blob/main/roadmap.md) · [Questions and ideas](https://github.com/aimansam/captain/discussions)
