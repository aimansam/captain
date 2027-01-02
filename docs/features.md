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

The page Captain opens on. The host's figures (running containers, CPU and memory with a 10-minute trend, free disk, security score, updates) sit above one **Needs attention** list of everything that needs you, worst first: unhealthy, restarting or crashed containers, low disk, risky settings, fixable critical vulnerabilities, patched images in trouble, port conflicts, failed actions, a new Captain version, images to patch, update, scan or review. Each line links straight to its fix. Under the number of updates is what it covers: images checked against their registry, images built on this host (no registry to ask) and new major versions, which aren't counted as updates. Only images of running containers are checked. Beside it: the score trend and recent activity. The **Resources** tab lists the ten busiest containers by CPU and by memory, and compose projects at a glance.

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

The **Ports** page lists every open port in one table sorted by port number (`53/udp` for UDP), with an **Internal only** section below it. Chips filter it to ports open to all networks, to this machine only, or to **Conflicts** (ports wanted by two containers, also flagged in a banner). Where there is no room for every column, who can reach a port is on the line under the container. It tells you when a port number is free, names containers on the host network (whose ports Docker can't list), and opens a container's drawer when you click its row.

## Cleanup

![Cleanup preview](cleanup.png)

See stopped containers, unused images, dangling images, build cache, unused networks and unused volumes, then tick exactly what to remove. A dangling image that a container still uses, even a stopped one, is listed with that container: Docker can't delete it until the container is gone. Open it from the containers toolbar or the System page.

- Containers and volumes are grouped by compose project, biggest volumes first, with leftover anonymous volumes in a group of their own.
- Only containers that are safe to drop are pre-selected: stopped 7+ days, part of a compose project (so compose can recreate them) and holding no data outside a volume. Ones that do hold data are flagged with how much.
- **Unused images and volumes are never pre-selected**, because deleting a volume destroys its data.
- Running containers, images in use and in-use volumes are refused, and the result shows the space freed per type.
- Patch backups (`<tag>-original`) and the patched copy in use are hidden while a switch is active.

## System

![System](system.png)

Three tabs.

**Overview**

- What Docker's disk use is made of (images, volumes, build cache, containers) and the free space Captain needs to patch or rebuild.
- The Docker host: version, containers, images, hardware, kernel and storage driver, and its protection: seccomp, AppArmor, rootless.

**Captain**

- Captain's own version and those of Trivy and copa, with **Updates**: Captain [updates itself](install.md#updating-captain), on request or automatically at an hour you pick.
- **Download backup** and **Restore** with a preview. See [Backup and restore](backup.md).

**Activity**

- Every update, rebuild, patch, switch, revert, rollback, container start and stop, compose edit, cleanup and settings change, with who did it, status, timing, errors and log links. Chips filter it by kind or to the failed ones, and **Export JSON** / **Export CSV** download the full history. It is kept in `/data/captain.db`, for `ACTION_HISTORY_MAX` actions (default 200) and `ACTION_HISTORY_DAYS` days (default 90).

## Around the app

- **Users and roles**: a username and password for each person, as a viewer, operator or admin; each sees only what their role allows. See [Users and roles](settings.md#users-and-roles).
- **Search** in the header (⌘K, Ctrl+K or `/`) jumps to any container, compose project, image or page from anywhere; a port number (`8080`, `53/udp`) finds the container that publishes it. Lists filter by name, image, project or port.
- **Light, dark or system theme**: pick one in the account menu, at the right of the top bar; your choice is remembered.
- **Text size**: in the same menu, makes text smaller or bigger (Compact, Default, Large, Larger), remembered per browser. The interface uses the bundled Inter font ([SIL OFL 1.1](https://github.com/aimansam/captain/blob/main/web/src/assets/fonts/Inter-LICENSE.txt)).
- **Light on the host**: one small container, no external database (state is in a bundled SQLite file), no agent.

## Where it fits

How Captain compares with Portainer, Dockge, Dozzle, Komodo, Dokploy, Trivy and Docker Bench: [Captain compared with other Docker tools](comparison.md).
