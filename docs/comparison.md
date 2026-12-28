# Captain compared with other Docker tools

Captain is a self-hosted **Docker security dashboard**: it finds risky container settings and vulnerable images, tells you what to fix first, and fixes them on the same page (compose changes, image updates, patched images, rebuilds). It also covers the day-to-day management of one Docker host, so you don't need a second dashboard for that.

Plenty of good tools overlap with parts of it. This page says where each one fits, so you can pick, or combine them.

| Tool | Best for | License (free version) | Compared with Captain |
|---|---|---|---|
| **Captain** | Security of the containers on one Docker host, and fixing what it finds | MIT | |
| [Portainer](https://github.com/portainer/portainer) | A full container platform: many hosts, Kubernetes, registries, users and teams | zlib (Community Edition); the Business Edition is commercial | Portainer manages; Captain audits and fixes. Captain adds a security score, config checks with the compose fix, CVE scanning and image patching, but runs on one host. |
| [Dockge](https://github.com/louislam/dockge) | Managing compose stacks: an editor, a web terminal, several hosts through agents | MIT | Captain's Compose tab also creates, edits (with a reviewed diff, validation and undo), deploys and deletes stacks, and adds the security side. Dockge has a web terminal; Captain deliberately has no shell. |
| [Dozzle](https://github.com/amir20/dozzle) | Real-time logs from many containers | MIT | Captain shows each container's recent logs; for live log search across hosts, run Dozzle next to it. |
| [Komodo](https://github.com/moghtech/komodo) | Building and deploying across many servers | GPL-3.0 | Komodo builds and deploys; Captain keeps what's already running secure and up to date. |
| [Dokploy](https://github.com/Dokploy/dokploy) / [Coolify](https://github.com/coollabsio/coolify) | Self-hosted PaaS: deploy apps and databases from git | Apache 2.0 (Dokploy's paid features have their own license) | They deploy your apps; Captain audits and patches the containers on a host, whoever deployed them. |
| [Trivy](https://github.com/aquasecurity/trivy) | Scanning images, files and IaC from the command line or CI | Apache 2.0 | Captain uses Trivy for its scans and adds the dashboard, the fix-first ordering, updates and patching. Use Trivy directly in CI. |
| [Docker Bench for Security](https://github.com/docker/docker-bench-security) | A full CIS Docker Benchmark audit of a host | Apache 2.0 | Captain's config checks are a smaller, practical subset, with the fix for each finding and a score that tracks progress. |

## When Captain is the right choice

- You run Docker or Docker Compose on a server, a homelab or a Raspberry Pi, and want to know what's insecure about it and fix it without becoming a security expert.
- You want one small container, with no database server and no agent, that you can start with one command.
- A few people share the host: each gets a username, a password and a role (viewer, operator or admin), and Activity shows who did what.
- You want fixes you can review: Captain shows the compose change, the image update or the patch before applying it, and can undo it.

## When something else fits better

- **Many hosts or Kubernetes**: Portainer, or Komodo for deployment. A multi-host Captain is an idea for [later](https://github.com/aimansam/captain/blob/main/roadmap.md).
- **Deploying apps from git**: Dokploy or Coolify.
- **Scanning in CI pipelines**: Trivy on its own.
- **A full CIS audit for compliance**: Docker Bench for Security.

Captain works alongside all of them: it only needs the Docker socket, and it doesn't take over your compose files.
