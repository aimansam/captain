# Features

A page-by-page tour of Captain. Security, patching, compose projects and settings have pages of their own: [Security](security.md), [Patching images](patching.md), [Compose projects](compose.md), [Settings](settings.md).

- [Dashboard](#dashboard)
- [Containers](#containers)
- [Ports](#ports)
- [Cleanup](#cleanup)
- [System](#system)
- [Around the app](#around-the-app)
- [Where it fits](#where-it-fits)

## Dashboard

![Dashboard](dashboard-dark.png)

The page Captain opens on. The host's figures (running containers, CPU and memory with a 10-minute trend, free disk, security score, updates) sit above one **Needs attention** list of everything that needs you, worst first: unhealthy, restarting or crashed containers, low disk, risky settings, fixable critical vulnerabilities, patched images in trouble, port conflicts, failed actions, a new Captain version, images to patch, update, scan or review. Each line links straight to its fix. Beside it: the busiest containers by CPU and memory, compose projects at a glance, the score trend and recent activity.

## Containers

![Containers](containers.png)

- **Live overview**: one table of every container with its published ports, status, CPU and memory, grouped by compose project and refreshed every 3 seconds. Groups start collapsed; a search opens them. The **Running** filter (the default) also lists containers stuck restarting or paused, as `docker ps` does; **Stopped** and **All** show the rest.
- **One-click control**: start, stop and restart any container from its row (on hover or the **⋯** menu) or its drawer. Stopping Captain itself is blocked.
- **Compose projects**: a **Rebuild** button on each project whose files Captain can reach, and **Start all** and **Stop all** in its **⋯** menu. Stop only stops containers; nothing is removed. See [Compose projects](compose.md).
- **Auto-start switch**: choose per container whether it comes back after a reboot or Docker restart (`unless-stopped` vs `no`).
- **Details drawer**: click a container for its network use, every port, start on boot, security findings and logs.
- **Logs**: the last 200 lines of any container, in its drawer next to the list.

![Container details and logs](logs.png)

## Ports

![Ports](ports.png)

Each row shows the published ports, and the drawer shows two labelled groups. **Open** ports are published on the host, so you can reach them from your network (click one to open it); a lock marks ports open only to the Docker host. **Internal** ports are what the container listens on inside Docker; one that isn't open can only be reached by other containers on the same network. Ranges are collapsed and UDP is marked.

The **Ports** page lists every open port in one table sorted by port number (`53/udp` for UDP), with an **Internal only** section below it. Chips filter it to ports open to all networks, to this machine only, or to **Conflicts** (ports wanted by two containers, also flagged in a banner). It tells you when a port number is free, names containers on the host network (whose ports Docker can't list), and opens a container's drawer when you click its row.

## Cleanup

![Cleanup preview](cleanup.png)

See stopped containers, unused images, dangling images, build cache, unused networks and unused volumes, then tick exactly what to remove. Open it from the containers toolbar or the System page.

- Containers and volumes are grouped by compose project, biggest volumes first, with leftover anonymous volumes in a group of their own.
- Only containers that are safe to drop are pre-selected: stopped 7+ days, part of a compose project (so compose can recreate them) and holding no data outside a volume. Ones that do hold data are flagged with how much.
- **Unused images and volumes are never pre-selected**, because deleting a volume destroys its data.
- Running containers, images in use and in-use volumes are refused, and the result shows the space freed per type.
- Patch backups (`<tag>-original`) and the patched copy in use are hidden while a switch is active.

## System

![System](system.png)

- What Docker's disk use is made of (images, volumes, build cache, containers) and the free space Captain needs to patch or rebuild.
- The Docker host: version, kernel, seccomp, AppArmor, rootless, storage driver.
- Captain's own version and those of Trivy and copa, with **Updates**: Captain [updates itself](install.md#updating-captain), on request or automatically at an hour you pick.
- **Download backup** and **Restore** with a preview. See [Backup and restore](backup.md).
- **Activity**: every update, rebuild, patch, switch, revert, rollback, compose edit and cleanup with status, timing, errors and log links. Chips filter it by kind or to the failed ones, and **Export JSON** / **Export CSV** download the full history. It is kept in `/data/captain.db`, for `ACTION_HISTORY_MAX` actions (default 200) and `ACTION_HISTORY_DAYS` days (default 90).

## Around the app

- **Search** in the header (⌘K, Ctrl+K or `/`) jumps to any container, compose project, image or page from anywhere; a port number (`8080`, `53/udp`) finds the container that publishes it. Lists filter by name, image, project or port.
- **Light, dark or system theme**: switch with the button in the top bar; your choice is remembered.
- **Text size**: the **Aa** button in the top bar makes text smaller or bigger (Compact, Default, Large, Larger), remembered per browser. The interface uses the bundled Inter font ([SIL OFL 1.1](../web/src/assets/fonts/Inter-LICENSE.txt)).
- **Light on the host**: one small container, no external database (state is in a bundled SQLite file), no agent.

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
